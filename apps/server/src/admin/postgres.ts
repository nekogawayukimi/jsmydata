import { quoteAnsiIdent as qi, quoteAnsiLiteral as ql, type Connection } from '@jsmydata/sql';
import { HttpError } from '../errors.js';

/** Administration PostgreSQL (lot 4) : activité, réglages, rôles, droits, RLS, extensions, réplication logique. */

type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const n = (v: unknown) => Number(v ?? 0);

// ------------------------------------------------------------------ État

export async function status(conn: Connection) {
  const v = await conn.serverVersion();
  const base = (
    await conn.query(
      `SELECT pg_postmaster_start_time() AS started, extract(epoch FROM now() - pg_postmaster_start_time())::bigint AS uptime,
              current_setting('max_connections')::int AS max_conn,
              (SELECT count(*) FROM pg_stat_activity) AS conns,
              (SELECT count(*) FROM pg_stat_activity WHERE state = 'active') AS active,
              pg_is_in_recovery() AS recovery,
              current_setting('data_directory', true) AS datadir,
              current_setting('port') AS port`,
    )
  ).rows[0]!;
  const dbs = (
    await conn.query(
      `SELECT datname, numbackends, xact_commit, xact_rollback, blks_read, blks_hit, tup_returned, tup_fetched,
              tup_inserted, tup_updated, tup_deleted, conflicts, temp_files, temp_bytes, deadlocks,
              pg_database_size(datname) AS size
         FROM pg_stat_database WHERE datname IS NOT NULL AND datname NOT IN ('template0', 'template1') ORDER BY datname`,
    )
  ).rows;
  const replicas = await conn
    .query('SELECT count(*) AS n FROM pg_stat_replication')
    .catch(() => ({ rows: [{ n: 0 }] as Row[] }));
  return {
    engine: 'postgres' as const,
    product: v.product,
    version: v.version,
    uptime: n(base.uptime),
    startedAt: new Date(s(base.started)).getTime(),
    connections: { current: n(base.conns), active: n(base.active), max: n(base.max_conn) },
    recovery: Boolean(base.recovery),
    dataDirectory: s(base.datadir),
    port: s(base.port),
    databases: dbs.map((r) => ({
      name: s(r.datname),
      backends: n(r.numbackends),
      commits: n(r.xact_commit),
      rollbacks: n(r.xact_rollback),
      blocksRead: n(r.blks_read),
      blocksHit: n(r.blks_hit),
      returned: n(r.tup_returned),
      fetched: n(r.tup_fetched),
      inserted: n(r.tup_inserted),
      updated: n(r.tup_updated),
      deleted: n(r.tup_deleted),
      tempFiles: n(r.temp_files),
      tempBytes: n(r.temp_bytes),
      deadlocks: n(r.deadlocks),
      size: n(r.size),
    })),
    replication: { primary: n(replicas.rows[0]?.n) > 0, replica: Boolean(base.recovery) },
  };
}

/** Compteurs cumulés pour la surveillance. */
export async function sample(conn: Connection) {
  const r = (
    await conn.query(
      `SELECT sum(xact_commit + xact_rollback) AS xact, sum(tup_returned + tup_fetched) AS reads,
              sum(tup_inserted + tup_updated + tup_deleted) AS writes, sum(blks_read) AS blks_read, sum(blks_hit) AS blks_hit,
              sum(temp_bytes) AS temp_bytes, sum(deadlocks) AS deadlocks,
              (SELECT count(*) FROM pg_stat_activity) AS backends,
              (SELECT count(*) FROM pg_stat_activity WHERE state = 'active') AS active
         FROM pg_stat_database`,
    )
  ).rows[0]!;
  return { t: Date.now(), values: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, n(v)])) };
}

/** Variables d'état : statistiques serveur aplaties (pg_stat_database, pg_stat_bgwriter, pg_stat_wal…). */
export async function statusVariables(conn: Connection) {
  const out: Record<string, string> = {};
  const add = (prefix: string, row: Row | undefined) => {
    for (const [k, v] of Object.entries(row ?? {}))
      if (v !== null && typeof v !== 'object') out[`${prefix}.${k}`] = s(v);
  };
  add(
    'database',
    (
      await conn.query(
        `SELECT sum(numbackends) AS numbackends, sum(xact_commit) AS xact_commit, sum(xact_rollback) AS xact_rollback, sum(blks_read) AS blks_read,
                sum(blks_hit) AS blks_hit, sum(tup_returned) AS tup_returned, sum(tup_fetched) AS tup_fetched, sum(tup_inserted) AS tup_inserted,
                sum(tup_updated) AS tup_updated, sum(tup_deleted) AS tup_deleted, sum(conflicts) AS conflicts, sum(temp_files) AS temp_files,
                sum(temp_bytes) AS temp_bytes, sum(deadlocks) AS deadlocks FROM pg_stat_database`,
      )
    ).rows[0],
  );
  for (const view of ['pg_stat_bgwriter', 'pg_stat_checkpointer', 'pg_stat_wal', 'pg_stat_archiver']) {
    const r = await conn.query(`SELECT * FROM ${view}`).catch(() => null);
    if (r) add(view.replace('pg_stat_', ''), r.rows[0]);
  }
  return out;
}

export async function processes(conn: Connection) {
  const { rows } = await conn.query(
    `SELECT pid, usename, datname, application_name, client_addr::text AS client_addr, backend_start, state, wait_event_type, wait_event,
            query_start, extract(epoch FROM now() - query_start)::int AS seconds, backend_type, query
       FROM pg_stat_activity ORDER BY backend_type <> 'client backend', pid`,
  );
  return {
    columns: [
      'pid',
      'usename',
      'datname',
      'application_name',
      'client_addr',
      'backend_type',
      'state',
      'wait_event',
      'seconds',
      'query',
    ],
    rows,
    idColumn: 'pid',
    queryColumn: 'query',
  };
}

export async function kill(conn: Connection, pid: number, mode: 'query' | 'connection') {
  await conn.query(`SELECT ${mode === 'query' ? 'pg_cancel_backend' : 'pg_terminate_backend'}($1)`, [
    Math.floor(pid),
  ]);
}

/** Statistiques des requêtes : opérations par type (et pg_stat_statements s'il est installé). */
export async function queryStats(conn: Connection) {
  const r = (
    await conn.query(
      `SELECT sum(tup_returned) AS returned, sum(tup_fetched) AS fetched, sum(tup_inserted) AS inserted, sum(tup_updated) AS updated,
              sum(tup_deleted) AS deleted, sum(xact_commit) AS commits, sum(xact_rollback) AS rollbacks,
              extract(epoch FROM now() - pg_postmaster_start_time())::bigint AS uptime FROM pg_stat_database`,
    )
  ).rows[0]!;
  const commands = ['commits', 'rollbacks', 'returned', 'fetched', 'inserted', 'updated', 'deleted'].map(
    (k) => ({ name: k, count: n(r[k]) }),
  );
  let top: Row[] = [];
  const ext = await conn
    .query("SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'")
    .catch(() => ({ rows: [] as Row[] }));
  if (ext.rows.length) {
    top = (
      await conn
        .query(
          'SELECT calls, round(total_exec_time::numeric, 1) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms, rows, query FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 25',
        )
        .catch(() => ({ rows: [] as Row[] }))
    ).rows;
  }
  return { total: n(r.commits) + n(r.rollbacks), uptime: n(r.uptime), commands, top };
}

export async function advisor(conn: Connection) {
  const r = (
    await conn.query(
      `SELECT sum(blks_hit) AS hit, sum(blks_read) AS rd, sum(xact_commit) AS c, sum(xact_rollback) AS rb, sum(deadlocks) AS dl,
              sum(temp_files) AS tf, (SELECT count(*) FROM pg_stat_activity) AS conns,
              current_setting('max_connections')::int AS maxc, current_setting('autovacuum') AS av,
              pg_size_bytes(current_setting('shared_buffers')) AS sb,
              current_setting('log_min_duration_statement') AS slow,
              extract(epoch FROM now() - pg_postmaster_start_time())::bigint AS uptime FROM pg_stat_database`,
    )
  ).rows[0]!;
  const pct = (x: number) => `${(Math.round(x * 100) / 100).toLocaleString('fr-FR')} %`;
  const hit = n(r.hit) / Math.max(1, n(r.hit) + n(r.rd));
  const rb = n(r.rb) / Math.max(1, n(r.c) + n(r.rb));
  const dead = (
    await conn
      .query(
        'SELECT coalesce(sum(n_dead_tup), 0) AS d, coalesce(sum(n_live_tup), 0) AS l FROM pg_stat_user_tables',
      )
      .catch(() => ({ rows: [{ d: 0, l: 0 }] as Row[] }))
  ).rows[0]!;
  const deadRatio = n(dead.d) / Math.max(1, n(dead.l) + n(dead.d));
  return [
    { id: 'uptime', triggered: n(r.uptime) < 86400, value: `${Math.round(n(r.uptime) / 3600)} h` },
    { id: 'pgCacheHit', triggered: n(r.hit) + n(r.rd) > 10000 && hit < 0.95, value: pct(hit * 100) },
    { id: 'pgRollbacks', triggered: n(r.c) > 1000 && rb > 0.05, value: pct(rb * 100) },
    { id: 'pgDeadlocks', triggered: n(r.dl) > 0, value: s(r.dl) },
    { id: 'pgTempFiles', triggered: n(r.tf) > 100, value: s(r.tf) },
    {
      id: 'pgConnections',
      triggered: n(r.conns) / Math.max(1, n(r.maxc)) > 0.8,
      value: pct((n(r.conns) / Math.max(1, n(r.maxc))) * 100),
    },
    { id: 'pgAutovacuum', triggered: s(r.av) !== 'on', value: s(r.av) },
    {
      id: 'pgSharedBuffers',
      triggered: n(r.sb) < 128 * 1048576,
      value: `${Math.round(n(r.sb) / 1048576)} Mio`,
    },
    { id: 'pgDeadTuples', triggered: n(dead.l) > 10000 && deadRatio > 0.2, value: pct(deadRatio * 100) },
    { id: 'pgSlowLog', triggered: s(r.slow) === '-1', value: s(r.slow) },
  ];
}

// ------------------------------------------------------------------ Réglages (pg_settings)

export async function variables(conn: Connection) {
  const { rows } = await conn.query(
    'SELECT name, setting, unit, category, short_desc, context, vartype, enumvals, min_val, max_val, source, boot_val, pending_restart FROM pg_settings ORDER BY name',
  );
  return rows.map((r) => ({
    name: s(r.name),
    value: s(r.setting),
    session: null,
    unit: s(r.unit) || undefined,
    category: s(r.category),
    description: s(r.short_desc),
    context: s(r.context),
    type: s(r.vartype),
    choices: Array.isArray(r.enumvals) ? (r.enumvals as string[]) : undefined,
    min: s(r.min_val) || undefined,
    max: s(r.max_val) || undefined,
    source: s(r.source),
    pendingRestart: Boolean(r.pending_restart),
    editable: !['internal'].includes(s(r.context)),
  }));
}

/** global : ALTER SYSTEM + rechargement ; session : SET. */
export async function setVariable(
  conn: Connection,
  name: string,
  value: string,
  scope: 'global' | 'session' | 'persist' | 'reset',
) {
  if (!/^[A-Za-z0-9_.]+$/.test(name)) throw new HttpError(400, 'BAD_VARIABLE', 'Nom de paramètre invalide.');
  if (scope === 'session') await conn.execute(`SET ${name} = ${ql(value)}`);
  else if (scope === 'reset') {
    await conn.execute(`ALTER SYSTEM RESET ${name}`);
    await conn.query('SELECT pg_reload_conf()');
  } else {
    await conn.execute(`ALTER SYSTEM SET ${name} = ${ql(value)}`);
    await conn.query('SELECT pg_reload_conf()');
  }
}

export async function charsets(conn: Connection) {
  const enc = (
    await conn.query(
      "SELECT pg_encoding_to_char(i) AS name FROM generate_series(0, 50) i WHERE pg_encoding_to_char(i) <> ''",
    )
  ).rows;
  const server = (await conn.query("SELECT current_setting('server_encoding') AS e")).rows[0]!;
  const co = (
    await conn.query(
      `SELECT collname, collprovider::text AS provider, pg_encoding_to_char(collencoding) AS enc, collcollate, collctype
         FROM pg_collation ORDER BY collname`,
    )
  ).rows;
  return {
    charsets: enc.map((r) => ({
      name: s(r.name),
      description: '',
      defaultCollation: '',
      maxlen: 0,
      isDefault: s(r.name) === s(server.e),
    })),
    collations: co.map((r) => ({
      name: s(r.collname),
      charset: s(r.enc) || '*',
      isDefault: s(r.collname) === 'default',
      provider:
        ({ c: 'libc', i: 'icu', d: 'default', b: 'builtin' } as Record<string, string>)[s(r.provider)] ??
        s(r.provider),
      locale: s(r.collcollate),
    })),
  };
}

// ------------------------------------------------------------------ Extensions

export async function extensions(conn: Connection, db: string) {
  const { rows } = await conn.query(
    `SELECT a.name, a.default_version, a.installed_version, a.comment, n.nspname AS schema
       FROM pg_available_extensions a
       LEFT JOIN pg_extension e ON e.extname = a.name LEFT JOIN pg_namespace n ON n.oid = e.extnamespace
      ORDER BY a.installed_version IS NULL, a.name`,
    [],
    db,
  );
  return rows.map((r) => ({
    name: s(r.name),
    defaultVersion: s(r.default_version),
    installedVersion: s(r.installed_version) || null,
    schema: s(r.schema) || null,
    comment: s(r.comment),
  }));
}

export async function extensionAction(
  conn: Connection,
  db: string,
  name: string,
  action: 'create' | 'drop' | 'update',
  schema?: string,
  cascade = false,
) {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new HttpError(400, 'BAD_NAME', 'Nom d’extension invalide.');
  const sql =
    action === 'create'
      ? `CREATE EXTENSION IF NOT EXISTS ${qi(name)}${schema ? ` SCHEMA ${qi(schema)}` : ''}${cascade ? ' CASCADE' : ''}`
      : action === 'drop'
        ? `DROP EXTENSION IF EXISTS ${qi(name)}${cascade ? ' CASCADE' : ''}`
        : `ALTER EXTENSION ${qi(name)} UPDATE`;
  await conn.execute(sql, { database: db });
  return [sql];
}

// ------------------------------------------------------------------ Réplication

export async function replication(conn: Connection, db: string) {
  const safe = async (sql: string, database?: string) =>
    (await conn.query(sql, [], database).catch(() => ({ rows: [] as Row[] }))).rows;
  const info = (
    await conn.query(
      `SELECT pg_is_in_recovery() AS recovery, current_setting('wal_level') AS wal_level,
              current_setting('max_wal_senders') AS max_wal_senders, current_setting('max_replication_slots') AS max_slots,
              CASE WHEN pg_is_in_recovery() THEN NULL ELSE pg_current_wal_lsn()::text END AS lsn`,
    )
  ).rows[0]!;
  return {
    engine: 'postgres' as const,
    database: db,
    recovery: Boolean(info.recovery),
    walLevel: s(info.wal_level),
    maxWalSenders: s(info.max_wal_senders),
    maxSlots: s(info.max_slots),
    lsn: s(info.lsn) || null,
    senders: await safe(
      'SELECT pid, usename, application_name, client_addr::text AS client_addr, state, sent_lsn::text, write_lsn::text, flush_lsn::text, replay_lsn::text, sync_state, replay_lag::text FROM pg_stat_replication',
    ),
    receiver: await safe(
      'SELECT status, sender_host, sender_port, slot_name, latest_end_lsn::text, last_msg_receipt_time FROM pg_stat_wal_receiver',
    ),
    slots: await safe(
      'SELECT slot_name, plugin, slot_type, database, active, restart_lsn::text, confirmed_flush_lsn::text FROM pg_replication_slots',
    ),
    publications: await safe(
      `SELECT p.pubname, p.puballtables, p.pubinsert, p.pubupdate, p.pubdelete, p.pubtruncate,
              (SELECT string_agg(schemaname || '.' || tablename, ', ' ORDER BY schemaname, tablename) FROM pg_publication_tables t WHERE t.pubname = p.pubname) AS tables
         FROM pg_publication p ORDER BY p.pubname`,
      db,
    ),
    subscriptions: await safe(
      `SELECT s.subname, s.subenabled, array_to_string(s.subpublications, ', ') AS publications,
              st.received_lsn::text, st.latest_end_time FROM pg_subscription s
         LEFT JOIN pg_stat_subscription st ON st.subid = s.oid AND st.relid IS NULL
        WHERE s.subdbid = (SELECT oid FROM pg_database WHERE datname = current_database()) ORDER BY s.subname`,
      db,
    ),
  };
}

export async function publication(
  conn: Connection,
  db: string,
  o: {
    action: 'create' | 'drop';
    name: string;
    allTables?: boolean;
    tables?: string[];
    operations?: string[];
  },
) {
  let sql: string;
  if (o.action === 'drop') sql = `DROP PUBLICATION IF EXISTS ${qi(o.name)}`;
  else {
    const what = o.allTables
      ? 'FOR ALL TABLES'
      : o.tables?.length
        ? `FOR TABLE ${o.tables.map((t) => t.split('.').map(qi).join('.')).join(', ')}`
        : '';
    const ops = o.operations?.length ? ` WITH (publish = ${ql(o.operations.join(', '))})` : '';
    sql = `CREATE PUBLICATION ${qi(o.name)}${what ? ` ${what}` : ''}${ops}`;
  }
  await conn.execute(sql, { database: db });
  return [sql];
}

export async function subscription(
  conn: Connection,
  db: string,
  o: {
    action: 'create' | 'drop' | 'enable' | 'disable' | 'refresh';
    name: string;
    conninfo?: string;
    publications?: string[];
  },
) {
  const name = qi(o.name);
  const sql =
    o.action === 'create'
      ? `CREATE SUBSCRIPTION ${name} CONNECTION ${ql(o.conninfo ?? '')} PUBLICATION ${(o.publications ?? []).map(qi).join(', ')}`
      : o.action === 'drop'
        ? `DROP SUBSCRIPTION IF EXISTS ${name}`
        : o.action === 'refresh'
          ? `ALTER SUBSCRIPTION ${name} REFRESH PUBLICATION`
          : `ALTER SUBSCRIPTION ${name} ${o.action === 'enable' ? 'ENABLE' : 'DISABLE'}`;
  await conn.execute(sql, { database: db });
  return [sql.replace(/CONNECTION '(?:[^']|'')*'/, (m) => m.replace(/password=\S+/i, 'password=***'))];
}

// ------------------------------------------------------------------ Rôles

export const ROLE_ATTRS = [
  'login',
  'superuser',
  'createdb',
  'createrole',
  'inherit',
  'replication',
  'bypassrls',
] as const;
export type RoleAttr = (typeof ROLE_ATTRS)[number];

export async function roles(conn: Connection) {
  const { rows } = await conn.query(
    `SELECT r.rolname, r.rolsuper, r.rolinherit, r.rolcreaterole, r.rolcreatedb, r.rolcanlogin, r.rolreplication, r.rolbypassrls,
            r.rolconnlimit, r.rolvaliduntil::text AS valid_until, r.oid,
            ARRAY(SELECT b.rolname::text FROM pg_auth_members m JOIN pg_roles b ON m.roleid = b.oid WHERE m.member = r.oid ORDER BY 1) AS member_of,
            ARRAY(SELECT b.rolname::text FROM pg_auth_members m JOIN pg_roles b ON m.member = b.oid WHERE m.roleid = r.oid ORDER BY 1) AS members,
            shobj_description(r.oid, 'pg_authid') AS comment
       FROM pg_roles r ORDER BY r.rolname LIKE 'pg\\_%', r.rolname`,
  );
  return rows.map((r) => ({
    name: s(r.rolname),
    builtin: s(r.rolname).startsWith('pg_'),
    login: Boolean(r.rolcanlogin),
    superuser: Boolean(r.rolsuper),
    createdb: Boolean(r.rolcreatedb),
    createrole: Boolean(r.rolcreaterole),
    inherit: Boolean(r.rolinherit),
    replication: Boolean(r.rolreplication),
    bypassrls: Boolean(r.rolbypassrls),
    connectionLimit: n(r.rolconnlimit),
    validUntil: s(r.valid_until) || null,
    memberOf: (r.member_of as string[]) ?? [],
    members: (r.members as string[]) ?? [],
    comment: s(r.comment),
  }));
}

function roleOptions(
  o: Partial<Record<RoleAttr, boolean>> & {
    password?: string | null;
    connectionLimit?: number;
    validUntil?: string | null;
  },
) {
  const parts: string[] = [];
  for (const a of ROLE_ATTRS) if (o[a] !== undefined) parts.push(`${o[a] ? '' : 'NO'}${a.toUpperCase()}`);
  if (o.password !== undefined)
    parts.push(o.password === null ? 'PASSWORD NULL' : `PASSWORD ${ql(o.password)}`);
  if (o.connectionLimit !== undefined) parts.push(`CONNECTION LIMIT ${Math.floor(o.connectionLimit)}`);
  if (o.validUntil !== undefined) parts.push(`VALID UNTIL ${ql(o.validUntil ?? 'infinity')}`);
  return parts.join(' ');
}

const mask = (q: string) => q.replace(/PASSWORD '(?:[^']|'')*'/, "PASSWORD '***'");

export async function createRole(
  conn: Connection,
  o: { name: string; memberOf?: string[]; comment?: string; createDatabase?: boolean } & Partial<
    Record<RoleAttr, boolean>
  > & {
      password?: string | null;
      connectionLimit?: number;
      validUntil?: string | null;
    },
) {
  const opts = roleOptions(o);
  const sqls = [
    `CREATE ROLE ${qi(o.name)}${opts ? ` WITH ${opts}` : ''}${o.memberOf?.length ? ` IN ROLE ${o.memberOf.map(qi).join(', ')}` : ''}`,
  ];
  if (o.comment) sqls.push(`COMMENT ON ROLE ${qi(o.name)} IS ${ql(o.comment)}`);
  if (o.createDatabase) sqls.push(`CREATE DATABASE ${qi(o.name)} OWNER ${qi(o.name)}`);
  for (const q of sqls) await conn.execute(q);
  return sqls.map(mask);
}

export async function alterRole(
  conn: Connection,
  name: string,
  o: Partial<Record<RoleAttr, boolean>> & {
    password?: string | null;
    connectionLimit?: number;
    validUntil?: string | null;
    rename?: string;
    comment?: string;
    memberOf?: string[];
  },
) {
  const sqls: string[] = [];
  const opts = roleOptions(o);
  if (opts) sqls.push(`ALTER ROLE ${qi(name)} WITH ${opts}`);
  if (o.memberOf) {
    const current = (await roles(conn)).find((r) => r.name === name)?.memberOf ?? [];
    for (const r of current.filter((x) => !o.memberOf!.includes(x)))
      sqls.push(`REVOKE ${qi(r)} FROM ${qi(name)}`);
    for (const r of o.memberOf.filter((x) => !current.includes(x)))
      sqls.push(`GRANT ${qi(r)} TO ${qi(name)}`);
  }
  if (o.comment !== undefined)
    sqls.push(`COMMENT ON ROLE ${qi(name)} IS ${o.comment ? ql(o.comment) : 'NULL'}`);
  if (o.rename && o.rename !== name) sqls.push(`ALTER ROLE ${qi(name)} RENAME TO ${qi(o.rename)}`);
  for (const q of sqls) await conn.execute(q);
  return sqls.map(mask);
}

export async function dropRoles(conn: Connection, names: string[], reassignTo?: string, db?: string) {
  const sqls: string[] = [];
  if (reassignTo) {
    // Objets de la base courante réattribués, puis droits retirés (DROP OWNED).
    sqls.push(
      `REASSIGN OWNED BY ${names.map(qi).join(', ')} TO ${qi(reassignTo)}`,
      `DROP OWNED BY ${names.map(qi).join(', ')}`,
    );
  }
  sqls.push(`DROP ROLE ${names.map(qi).join(', ')}`);
  for (const q of sqls) await conn.execute(q, { database: db });
  return sqls;
}

// ------------------------------------------------------------------ Droits (GRANT / REVOKE)

export const PG_PRIVILEGES = {
  database: ['CONNECT', 'CREATE', 'TEMPORARY'],
  schema: ['USAGE', 'CREATE'],
  table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'],
  column: ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'],
  sequence: ['USAGE', 'SELECT', 'UPDATE'],
  function: ['EXECUTE'],
} as const;

export type PgLevel = 'database' | 'schema' | 'table' | 'sequence' | 'function';

const ACL_NAME: Record<string, string> = { TEMPORARY: 'TEMPORARY' };

/**
 * Droits explicites d'un rôle (ACL), ou de tous les rôles sur un objet : bases, schémas,
 * tables / vues / séquences et colonnes de la base indiquée.
 */
export async function privileges(
  conn: Connection,
  db: string,
  filter: { role?: string; schema?: string; table?: string },
) {
  const roleCond = (col: string) =>
    filter.role ? `AND ${col} = (SELECT oid FROM pg_roles WHERE rolname = ${ql(filter.role)})` : '';
  const grantee = (col: string) => `CASE WHEN ${col} = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(${col}) END`;
  const databases =
    filter.table || filter.schema
      ? []
      : (
          await conn.query(
            `SELECT d.datname AS object, ${grantee('a.grantee')} AS grantee, a.privilege_type AS privilege, a.is_grantable AS grantable
             FROM pg_database d, aclexplode(d.datacl) a WHERE d.datistemplate = false ${roleCond('a.grantee')} ORDER BY 1, 2`,
          )
        ).rows;
  const schemas = filter.table
    ? []
    : (
        await conn.query(
          `SELECT n.nspname AS object, ${grantee('a.grantee')} AS grantee, a.privilege_type AS privilege, a.is_grantable AS grantable
             FROM pg_namespace n, aclexplode(n.nspacl) a
            WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema' ${filter.schema ? `AND n.nspname = ${ql(filter.schema)}` : ''} ${roleCond('a.grantee')}
            ORDER BY 1, 2`,
          [],
          db,
        )
      ).rows;
  const tables = (
    await conn.query(
      `SELECT n.nspname AS schema, c.relname AS object, c.relkind::text AS kind, ${grantee('a.grantee')} AS grantee,
              a.privilege_type AS privilege, a.is_grantable AS grantable
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
          ${filter.schema ? `AND n.nspname = ${ql(filter.schema)}` : ''} ${filter.table ? `AND c.relname = ${ql(filter.table)}` : ''} ${roleCond('a.grantee')}
        ORDER BY 1, 2, 4`,
      [],
      db,
    )
  ).rows;
  const columns = (
    await conn.query(
      `SELECT n.nspname AS schema, c.relname AS object, att.attname AS column, ${grantee('a.grantee')} AS grantee,
              a.privilege_type AS privilege, a.is_grantable AS grantable
         FROM pg_attribute att JOIN pg_class c ON c.oid = att.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(att.attacl) a
        WHERE att.attacl IS NOT NULL AND NOT att.attisdropped
          ${filter.schema ? `AND n.nspname = ${ql(filter.schema)}` : ''} ${filter.table ? `AND c.relname = ${ql(filter.table)}` : ''} ${roleCond('a.grantee')}
        ORDER BY 1, 2, 3`,
      [],
      db,
    )
  ).rows;
  const owners = filter.table
    ? (
        await conn.query(
          `SELECT pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = $1 AND n.nspname = $2`,
          [filter.table, filter.schema ?? 'public'],
          db,
        )
      ).rows.map((r) => s(r.owner))
    : [];
  const norm = (r: Row) => ({
    ...r,
    privilege: ACL_NAME[s(r.privilege)] ?? s(r.privilege),
    grantable: Boolean(r.grantable),
  });
  return {
    databases: databases.map(norm),
    schemas: schemas.map(norm),
    tables: tables.map(norm),
    columns: columns.map(norm),
    owner: owners[0] ?? null,
  };
}

function target(level: PgLevel, o: { object?: string; schema?: string; table?: string; all?: boolean }) {
  if (level === 'database') return `DATABASE ${qi(o.object!)}`;
  if (level === 'schema') return `SCHEMA ${qi(o.object!)}`;
  if (level === 'sequence')
    return o.all
      ? `ALL SEQUENCES IN SCHEMA ${qi(o.schema!)}`
      : `SEQUENCE ${qi(o.schema ?? 'public')}.${qi(o.table!)}`;
  if (level === 'function')
    return o.all
      ? `ALL FUNCTIONS IN SCHEMA ${qi(o.schema!)}`
      : `FUNCTION ${qi(o.schema ?? 'public')}.${qi(o.table!)}`;
  return o.all
    ? `ALL TABLES IN SCHEMA ${qi(o.schema!)}`
    : `TABLE ${qi(o.schema ?? 'public')}.${qi(o.table!)}`;
}

/** État souhaité des droits d'un rôle sur un objet : REVOKE ALL puis GRANT de la sélection. */
export async function setPrivileges(
  conn: Connection,
  db: string,
  o: {
    role: string;
    level: PgLevel;
    object?: string;
    schema?: string;
    table?: string;
    all?: boolean;
    privileges: string[];
    grantOption?: boolean;
    columns?: Record<string, string[]>;
  },
) {
  const allowed = new Set<string>(
    o.level === 'database' ? PG_PRIVILEGES.database : PG_PRIVILEGES[o.level === 'table' ? 'table' : o.level],
  );
  const privs = o.privileges.map((p) => p.toUpperCase()).filter((p) => allowed.has(p));
  const who = o.role === 'PUBLIC' ? 'PUBLIC' : qi(o.role);
  const t = target(o.level, o);
  const sqls: string[] = [];
  const colGrants: string[] = [];
  if (o.level === 'table' && !o.all && o.columns) {
    const tbl = `${qi(o.schema ?? 'public')}.${qi(o.table!)}`;
    const cols = (
      await conn.query(
        `SELECT attname FROM pg_attribute WHERE attrelid = ${ql(tbl)}::regclass AND attnum > 0 AND NOT attisdropped`,
        [],
        db,
      )
    ).rows.map((r) => s(r.attname));
    // Droits de colonnes retirés en premier : un REVOKE de colonnes retire aussi le droit de table.
    if (cols.length)
      sqls.push(
        `REVOKE ${PG_PRIVILEGES.column.join(', ')} (${cols.map(qi).join(', ')}) ON ${tbl} FROM ${who}`,
      );
    for (const [p, list] of Object.entries(o.columns)) {
      const priv = p.toUpperCase();
      if (!(PG_PRIVILEGES.column as readonly string[]).includes(priv) || privs.includes(priv) || !list.length)
        continue;
      colGrants.push(`GRANT ${priv} (${list.map(qi).join(', ')}) ON ${tbl} TO ${who}`);
    }
  }
  sqls.push(`REVOKE ALL ON ${t} FROM ${who}`);
  if (privs.length)
    sqls.push(
      `GRANT ${privs.join(', ')} ON ${t} TO ${who}${o.grantOption && who !== 'PUBLIC' ? ' WITH GRANT OPTION' : ''}`,
    );
  sqls.push(...colGrants);
  for (const q of sqls) await conn.execute(q, { database: db });
  return sqls;
}

// ------------------------------------------------------------------ Sécurité au niveau des lignes (RLS)

export async function rls(conn: Connection, db: string, schema: string, table: string) {
  const t = (
    await conn.query(
      'SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2',
      [schema, table],
      db,
    )
  ).rows[0];
  if (!t) throw new HttpError(404, 'NOT_FOUND', 'Table introuvable.');
  const policies = (
    await conn.query(
      `SELECT policyname AS name, permissive, roles::text[] AS roles, cmd, qual AS using, with_check AS check FROM pg_policies WHERE schemaname = $1 AND tablename = $2 ORDER BY policyname`,
      [schema, table],
      db,
    )
  ).rows.map((r) => ({
    name: s(r.name),
    permissive: s(r.permissive) === 'PERMISSIVE',
    roles: (r.roles as string[]) ?? [],
    command: s(r.cmd),
    using: s(r.using) || null,
    check: s(r.check) || null,
  }));
  return { enabled: Boolean(t.enabled), forced: Boolean(t.forced), policies };
}

export async function setRls(
  conn: Connection,
  db: string,
  schema: string,
  table: string,
  o: { enabled?: boolean; forced?: boolean },
) {
  const tbl = `${qi(schema)}.${qi(table)}`;
  const sqls: string[] = [];
  if (o.enabled !== undefined)
    sqls.push(`ALTER TABLE ${tbl} ${o.enabled ? 'ENABLE' : 'DISABLE'} ROW LEVEL SECURITY`);
  if (o.forced !== undefined)
    sqls.push(`ALTER TABLE ${tbl} ${o.forced ? 'FORCE' : 'NO FORCE'} ROW LEVEL SECURITY`);
  for (const q of sqls) await conn.execute(q, { database: db });
  return sqls;
}

export async function policy(
  conn: Connection,
  db: string,
  schema: string,
  table: string,
  o: {
    action: 'create' | 'drop';
    name: string;
    permissive?: boolean;
    command?: string;
    roles?: string[];
    using?: string;
    check?: string;
  },
) {
  const tbl = `${qi(schema)}.${qi(table)}`;
  let sql: string;
  if (o.action === 'drop') sql = `DROP POLICY IF EXISTS ${qi(o.name)} ON ${tbl}`;
  else {
    const cmd = ['ALL', 'SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes((o.command ?? 'ALL').toUpperCase())
      ? (o.command ?? 'ALL').toUpperCase()
      : 'ALL';
    const roleList = o.roles?.length
      ? o.roles.map((r) => (r === 'PUBLIC' ? 'PUBLIC' : qi(r))).join(', ')
      : 'PUBLIC';
    sql = `CREATE POLICY ${qi(o.name)} ON ${tbl} AS ${o.permissive === false ? 'RESTRICTIVE' : 'PERMISSIVE'} FOR ${cmd} TO ${roleList}`;
    if (o.using?.trim() && cmd !== 'INSERT') sql += ` USING (${o.using})`;
    if (o.check?.trim() && cmd !== 'SELECT' && cmd !== 'DELETE') sql += ` WITH CHECK (${o.check})`;
  }
  await conn.execute(sql, { database: db });
  return [sql];
}

/** VACUUM d'une base entière (avec ANALYZE / FULL / FREEZE). */
export async function vacuumDatabase(
  conn: Connection,
  db: string,
  o: { full?: boolean; analyze?: boolean; freeze?: boolean },
) {
  const opts = [
    o.full ? 'FULL' : '',
    o.freeze ? 'FREEZE' : '',
    o.analyze !== false ? 'ANALYZE' : '',
    'VERBOSE',
  ].filter(Boolean);
  const sql = `VACUUM (${opts.join(', ')})`;
  await conn.execute(sql, { database: db });
  return [sql];
}
