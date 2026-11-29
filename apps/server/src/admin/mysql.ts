import type { Connection } from '@jsmydata/sql';
import { HttpError } from '../errors.js';
import {
  account,
  COLUMN_PRIVILEGES,
  dbPatternMatches,
  grantTarget,
  MYSQL_PRIVILEGES,
  parseGrants,
  quoteId,
  quoteStr,
  type GrantLevel,
  type ParsedGrant,
} from './mysql-grants.js';

/** Administration MySQL / MariaDB (lot 4). */

type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));

export async function flavor(conn: Connection) {
  const v = await conn.serverVersion();
  const [maj = 0, min = 0, patch = 0] = v.version.split('.').map((x) => Number(x) || 0);
  const num = maj * 10000 + min * 100 + patch;
  const maria = v.product === 'MariaDB';
  return { ...v, maria, num };
}

/** Première requête qui aboutit (syntaxes différentes selon la version). */
async function first(conn: Connection, sqls: string[]): Promise<Row[]> {
  let last: unknown = null;
  for (const sql of sqls) {
    try {
      return (await conn.query(sql)).rows;
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

async function map(conn: Connection, sql: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const r of (await conn.query(sql)).rows)
    out[s(r.Variable_name ?? r.VARIABLE_NAME)] = s(r.Value ?? r.VARIABLE_VALUE);
  return out;
}

export const globalStatus = (conn: Connection) => map(conn, 'SHOW GLOBAL STATUS');
export const globalVariables = (conn: Connection) => map(conn, 'SHOW GLOBAL VARIABLES');

// ------------------------------------------------------------------ État

export async function status(conn: Connection) {
  const [f, st, vars] = await Promise.all([flavor(conn), globalStatus(conn), globalVariables(conn)]);
  const uptime = Number(st.Uptime ?? 0);
  const replica = await replicaStatus(conn).catch(() => []);
  const primary = await primaryStatus(conn).catch(() => []);
  return {
    engine: 'mysql' as const,
    product: f.product,
    version: f.version,
    uptime,
    startedAt: Date.now() - uptime * 1000,
    status: st,
    variables: pick(vars, [
      'max_connections',
      'log_bin',
      'server_id',
      'hostname',
      'port',
      'datadir',
      'version_comment',
      'character_set_server',
      'collation_server',
    ]),
    replication: { primary: primary.length > 0 && vars.log_bin === 'ON', replica: replica.length > 0 },
  };
}

const pick = (o: Record<string, string>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]!]));

/** Échantillon pour la surveillance en temps réel (compteurs cumulés ; le client calcule les débits). */
export async function sample(conn: Connection) {
  const names = [
    'Questions',
    'Connections',
    'Bytes_received',
    'Bytes_sent',
    'Threads_connected',
    'Threads_running',
    'Slow_queries',
    'Com_select',
    'Com_insert',
    'Com_update',
    'Com_delete',
    'Innodb_buffer_pool_read_requests',
    'Innodb_buffer_pool_reads',
    'Created_tmp_disk_tables',
  ];
  const st = await map(conn, `SHOW GLOBAL STATUS WHERE Variable_name IN (${names.map(quoteStr).join(', ')})`);
  return { t: Date.now(), values: Object.fromEntries(names.map((n) => [n, Number(st[n] ?? 0)])) };
}

export async function processes(conn: Connection) {
  const { rows } = await conn.query('SHOW FULL PROCESSLIST');
  return {
    columns: ['Id', 'User', 'Host', 'db', 'Command', 'Time', 'State', 'Info', 'Progress'].filter(
      (c) => !rows.length || c in rows[0]!,
    ),
    rows: rows.map((r) => r),
    idColumn: 'Id',
    queryColumn: 'Info',
  };
}

export async function kill(conn: Connection, id: number, mode: 'query' | 'connection') {
  await conn.execute(`KILL ${mode === 'query' ? 'QUERY ' : ''}${Math.floor(id)}`);
}

/** Statistiques des requêtes : compteurs Com_*. */
export async function queryStats(conn: Connection) {
  const st = await globalStatus(conn);
  const uptime = Number(st.Uptime ?? 1);
  const commands = Object.entries(st)
    .filter(([k, v]) => k.startsWith('Com_') && Number(v) > 0)
    .map(([k, v]) => ({ name: k.slice(4), count: Number(v) }))
    .sort((a, b) => b.count - a.count);
  return { total: Number(st.Questions ?? 0), uptime, commands };
}

// ------------------------------------------------------------------ Conseiller

export interface AdvisorResult {
  id: string;
  triggered: boolean;
  value: string;
}

/** Règles reprises du conseiller de phpMyAdmin (sélection), évaluées sur l'état et les variables. */
export async function advisor(conn: Connection): Promise<AdvisorResult[]> {
  const [st, v] = await Promise.all([globalStatus(conn), globalVariables(conn)]);
  const n = (o: Record<string, string>, k: string) => Number(o[k] ?? 0);
  const uptime = Math.max(1, n(st, 'Uptime'));
  const questions = Math.max(1, n(st, 'Questions'));
  const pct = (x: number) => `${(Math.round(x * 100) / 100).toLocaleString('fr-FR')} %`;
  const rules: [string, boolean, string][] = [];
  const add = (id: string, cond: boolean, value: string) => rules.push([id, cond, value]);

  add('uptime', uptime < 86400, `${Math.round(uptime / 3600)} h`);
  add(
    'slowQueries',
    n(st, 'Slow_queries') / questions > 0.05,
    pct((n(st, 'Slow_queries') / questions) * 100),
  );
  add('longQueryTime', n(v, 'long_query_time') > 10, `${v.long_query_time ?? ''} s`);
  add('slowLog', (v.slow_query_log ?? 'OFF') === 'OFF', v.slow_query_log ?? '');
  const reads = n(st, 'Innodb_buffer_pool_reads');
  const req = Math.max(1, n(st, 'Innodb_buffer_pool_read_requests'));
  add('innodbHitRate', req > 10000 && (1 - reads / req) * 100 < 95, pct((1 - reads / req) * 100));
  add(
    'innodbBufferPool',
    n(v, 'innodb_buffer_pool_size') < 128 * 1048576,
    `${Math.round(n(v, 'innodb_buffer_pool_size') / 1048576)} Mio`,
  );
  add(
    'maxConnections',
    n(st, 'Max_used_connections') / Math.max(1, n(v, 'max_connections')) > 0.8,
    pct((n(st, 'Max_used_connections') / Math.max(1, n(v, 'max_connections'))) * 100),
  );
  add(
    'abortedConnects',
    n(st, 'Aborted_connects') / Math.max(1, n(st, 'Connections')) > 0.01,
    pct((n(st, 'Aborted_connects') / Math.max(1, n(st, 'Connections'))) * 100),
  );
  add(
    'abortedClients',
    n(st, 'Aborted_clients') / Math.max(1, n(st, 'Connections')) > 0.02,
    pct((n(st, 'Aborted_clients') / Math.max(1, n(st, 'Connections'))) * 100),
  );
  const tmp = n(st, 'Created_tmp_disk_tables') / Math.max(1, n(st, 'Created_tmp_tables'));
  add('tmpDisk', n(st, 'Created_tmp_tables') > 100 && tmp > 0.25, pct(tmp * 100));
  const fullJoins = n(st, 'Select_full_join') / uptime;
  add('fullJoins', fullJoins * 3600 > 1, `${(fullJoins * 3600).toFixed(2)} / h`);
  const sortMerge = n(st, 'Sort_merge_passes') / Math.max(1, n(st, 'Sort_scan') + n(st, 'Sort_range'));
  add('sortMerge', sortMerge > 0.1, pct(sortMerge * 100));
  const tableOpen = n(st, 'Opened_tables') / uptime;
  add('tableCache', tableOpen * 3600 > 100, `${(tableOpen * 3600).toFixed(1)} / h`);
  const threadsCreated = n(st, 'Threads_created') / Math.max(1, n(st, 'Connections'));
  add('threadCache', n(st, 'Connections') > 100 && threadsCreated > 0.1, pct(threadsCreated * 100));
  add(
    'lockWaits',
    n(st, 'Table_locks_waited') / Math.max(1, n(st, 'Table_locks_immediate')) > 0.01,
    pct((n(st, 'Table_locks_waited') / Math.max(1, n(st, 'Table_locks_immediate'))) * 100),
  );
  add('binlogOff', (v.log_bin ?? 'OFF') === 'OFF', v.log_bin ?? '');
  add('flushLog', (v.innodb_flush_log_at_trx_commit ?? '1') !== '1', v.innodb_flush_log_at_trx_commit ?? '');
  add(
    'maxAllowedPacket',
    n(v, 'max_allowed_packet') < 16 * 1048576,
    `${Math.round(n(v, 'max_allowed_packet') / 1048576)} Mio`,
  );
  add(
    'queryCache',
    (v.query_cache_type ?? 'OFF') !== 'OFF' && n(v, 'query_cache_size') > 0,
    v.query_cache_type ?? '',
  );
  add('skipNameResolve', (v.skip_name_resolve ?? 'OFF') === 'OFF', v.skip_name_resolve ?? '');
  return rules.map(([id, triggered, value]) => ({ id, triggered, value }));
}

// ------------------------------------------------------------------ Variables

export async function variables(conn: Connection) {
  const [g, sess] = await Promise.all([globalVariables(conn), map(conn, 'SHOW SESSION VARIABLES')]);
  return Object.keys({ ...g, ...sess })
    .sort()
    .map((name) => ({
      name,
      value: g[name] ?? null,
      session: sess[name] !== undefined && sess[name] !== g[name] ? sess[name]! : null,
      editable: true,
    }));
}

export async function setVariable(
  conn: Connection,
  name: string,
  value: string,
  scope: 'global' | 'session' | 'persist',
) {
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new HttpError(400, 'BAD_VARIABLE', 'Nom de variable invalide.');
  // Valeur numérique, mot-clé (ON, OFF, DEFAULT) ou chaîne.
  const lit =
    /^-?\d+(\.\d+)?$/.test(value) || /^(ON|OFF|DEFAULT|TRUE|FALSE)$/i.test(value) ? value : quoteStr(value);
  await conn.execute(
    `SET ${scope === 'persist' ? 'PERSIST' : scope === 'session' ? 'SESSION' : 'GLOBAL'} ${name} = ${lit}`,
  );
}

// ------------------------------------------------------------------ Jeux de caractères, moteurs, extensions

export async function charsets(conn: Connection) {
  const cs = (await conn.query('SHOW CHARACTER SET')).rows;
  const co = (await conn.query('SHOW COLLATION')).rows;
  return {
    charsets: cs.map((r) => ({
      name: s(r.Charset),
      description: s(r.Description),
      defaultCollation: s(r['Default collation']),
      maxlen: Number(r.Maxlen),
    })),
    collations: co.map((r) => ({
      name: s(r.Collation),
      charset: s(r.Charset),
      isDefault: s(r.Default) === 'Yes',
      id: Number(r.Id),
    })),
  };
}

export async function engines(conn: Connection) {
  return (await conn.query('SHOW ENGINES')).rows.map((r) => ({
    name: s(r.Engine),
    support: s(r.Support),
    comment: s(r.Comment),
    transactions: s(r.Transactions),
    xa: s(r.XA),
    savepoints: s(r.Savepoints),
  }));
}

export async function engineDetail(conn: Connection, name: string) {
  const list = await engines(conn);
  const e = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!e) throw new HttpError(404, 'UNKNOWN_ENGINE', `Moteur inconnu : ${name}`);
  const prefix =
    e.name.toLowerCase() === 'myisam' ? ['myisam', 'key_'] : [e.name.toLowerCase().replace('memory', 'heap')];
  const vars = (await variables(conn)).filter((v) =>
    prefix.some((p) => v.name.toLowerCase().startsWith(p.toLowerCase())),
  );
  let statusText: string | null = null;
  let bufferPool: Record<string, string> | null = null;
  if (e.name === 'InnoDB') {
    statusText =
      s(
        (await conn.query('SHOW ENGINE INNODB STATUS').catch(() => ({ rows: [] as Row[] }))).rows[0]?.Status,
      ) || null;
    const st = await globalStatus(conn);
    bufferPool = Object.fromEntries(Object.entries(st).filter(([k]) => k.startsWith('Innodb_buffer_pool_')));
  }
  return { ...e, variables: vars, statusText, bufferPool };
}

export async function plugins(conn: Connection) {
  const { rows } = await conn.query(
    'SELECT PLUGIN_NAME, PLUGIN_VERSION, PLUGIN_STATUS, PLUGIN_TYPE, PLUGIN_LIBRARY, PLUGIN_AUTHOR, PLUGIN_DESCRIPTION, PLUGIN_LICENSE FROM information_schema.PLUGINS ORDER BY PLUGIN_TYPE, PLUGIN_NAME',
  );
  return rows.map((r) => ({
    name: s(r.PLUGIN_NAME),
    version: s(r.PLUGIN_VERSION),
    status: s(r.PLUGIN_STATUS),
    type: s(r.PLUGIN_TYPE),
    library: s(r.PLUGIN_LIBRARY),
    author: s(r.PLUGIN_AUTHOR),
    description: s(r.PLUGIN_DESCRIPTION),
    license: s(r.PLUGIN_LICENSE),
  }));
}

// ------------------------------------------------------------------ Journaux binaires

export async function binlogs(conn: Connection) {
  const rows = await first(conn, ['SHOW BINARY LOGS']).catch(() => [] as Row[]);
  return rows.map((r) => ({ name: s(r.Log_name), size: Number(r.File_size ?? 0) }));
}

export async function binlogEvents(conn: Connection, log: string, offset: number, limit: number) {
  const { rows } = await conn.query(
    `SHOW BINLOG EVENTS IN ${quoteStr(log)} LIMIT ${Math.max(0, Math.floor(offset))}, ${Math.min(1000, Math.max(1, Math.floor(limit)))}`,
  );
  return rows;
}

// ------------------------------------------------------------------ Réplication

export async function primaryStatus(conn: Connection) {
  return first(conn, ['SHOW BINARY LOG STATUS', 'SHOW MASTER STATUS']);
}

export async function replicaStatus(conn: Connection) {
  const f = await flavor(conn);
  if (f.maria) return first(conn, ['SHOW ALL REPLICAS STATUS', 'SHOW ALL SLAVES STATUS']);
  return first(conn, ['SHOW REPLICA STATUS', 'SHOW SLAVE STATUS']);
}

export async function replication(conn: Connection) {
  const v = await globalVariables(conn);
  const [primary, replicas, replica] = await Promise.all([
    primaryStatus(conn).catch(() => [] as Row[]),
    first(conn, ['SHOW REPLICAS', 'SHOW SLAVE HOSTS']).catch(() => [] as Row[]),
    replicaStatus(conn).catch(() => [] as Row[]),
  ]);
  return {
    engine: 'mysql' as const,
    serverId: v.server_id ?? '',
    logBin: v.log_bin ?? 'OFF',
    binlogFormat: v.binlog_format ?? '',
    gtidMode: v.gtid_mode ?? v.gtid_strict_mode ?? '',
    primary,
    replicas,
    replica,
  };
}

export async function replicationAction(
  conn: Connection,
  action: 'start' | 'stop' | 'reset' | 'skip',
  opts: { thread?: 'io' | 'sql' | 'both'; channel?: string; count?: number },
) {
  const f = await flavor(conn);
  const word = f.maria ? (f.num >= 100501 ? 'REPLICA' : 'SLAVE') : f.num >= 80022 ? 'REPLICA' : 'SLAVE';
  const thread = opts.thread === 'io' ? ' IO_THREAD' : opts.thread === 'sql' ? ' SQL_THREAD' : '';
  const channel = opts.channel
    ? f.maria
      ? ` ${quoteStr(opts.channel)}`
      : ` FOR CHANNEL ${quoteStr(opts.channel)}`
    : '';
  const maria = (verb: string) =>
    f.maria && opts.channel
      ? `${verb} ${word} ${quoteStr(opts.channel)}${thread}`
      : `${verb} ${word}${thread}${channel}`;
  if (action === 'start') await conn.execute(maria('START'));
  else if (action === 'stop') await conn.execute(maria('STOP'));
  else if (action === 'reset')
    await conn.execute(
      f.maria && opts.channel ? `RESET ${word} ${quoteStr(opts.channel)}` : `RESET ${word}${channel}`,
    );
  else {
    const n = Math.max(1, Math.floor(opts.count ?? 1));
    await conn
      .execute(
        f.maria ? `SET GLOBAL sql_slave_skip_counter = ${n}` : `SET GLOBAL sql_replica_skip_counter = ${n}`,
      )
      .catch(() => conn.execute(`SET GLOBAL sql_slave_skip_counter = ${n}`));
  }
}

/** Configure ce serveur comme réplica d'une source. */
export async function configureReplica(
  conn: Connection,
  o: {
    host: string;
    port: number;
    user: string;
    password: string;
    channel?: string;
    autoPosition?: boolean;
    logFile?: string;
    logPos?: number;
  },
) {
  const f = await flavor(conn);
  const modern = !f.maria && f.num >= 80023;
  const k = (m: string, s2: string) => (modern ? m : s2);
  const parts = [
    `${k('SOURCE_HOST', 'MASTER_HOST')} = ${quoteStr(o.host)}`,
    `${k('SOURCE_PORT', 'MASTER_PORT')} = ${Math.floor(o.port)}`,
    `${k('SOURCE_USER', 'MASTER_USER')} = ${quoteStr(o.user)}`,
    `${k('SOURCE_PASSWORD', 'MASTER_PASSWORD')} = ${quoteStr(o.password)}`,
  ];
  if (o.autoPosition)
    parts.push(
      f.maria ? 'MASTER_USE_GTID = slave_pos' : `${k('SOURCE_AUTO_POSITION', 'MASTER_AUTO_POSITION')} = 1`,
    );
  else if (o.logFile) {
    parts.push(`${k('SOURCE_LOG_FILE', 'MASTER_LOG_FILE')} = ${quoteStr(o.logFile)}`);
    if (o.logPos) parts.push(`${k('SOURCE_LOG_POS', 'MASTER_LOG_POS')} = ${Math.floor(o.logPos)}`);
  }
  const head = modern ? 'CHANGE REPLICATION SOURCE' : 'CHANGE MASTER';
  const sql =
    f.maria && o.channel
      ? `CHANGE MASTER ${quoteStr(o.channel)} TO ${parts.join(', ')}`
      : `${head} TO ${parts.join(', ')}${o.channel && !f.maria ? ` FOR CHANNEL ${quoteStr(o.channel)}` : ''}`;
  await conn.execute(sql);
  return sql.replace(/(PASSWORD = )'(?:[^']|'')*'/, "$1'***'");
}

/** Lignes my.cnf pour une source (bases répliquées ou ignorées). */
export function primaryConfig(o: { serverId: number; mode: 'all' | 'only' | 'except'; databases: string[] }) {
  const lines = ['[mysqld]', `server-id = ${o.serverId}`, 'log-bin = mysql-bin', 'binlog_format = ROW'];
  if (o.mode === 'only') for (const d of o.databases) lines.push(`binlog-do-db = ${d}`);
  if (o.mode === 'except') for (const d of o.databases) lines.push(`binlog-ignore-db = ${d}`);
  return lines.join('\n');
}

// ------------------------------------------------------------------ Comptes et privilèges

export interface MysqlAccount {
  user: string;
  host: string;
  plugin: string;
  hasPassword: boolean;
  locked: boolean;
  expired: boolean;
  isRole: boolean;
  /** Privilèges globaux (résumé « Privilèges globaux » de phpMyAdmin). */
  global: string[];
  grantOption: boolean;
  grants: ParsedGrant[];
  roles: { name: string; host: string | null; admin: boolean }[];
}

let privCache: Record<GrantLevel, string[]> | null = null;

/** Tous les privilèges de chaque niveau (ALL PRIVILEGES développé), statiques + dynamiques (MySQL 8). */
export async function privilegeCatalog(conn: Connection) {
  const dynamic: string[] = [];
  try {
    for (const r of (await conn.query('SHOW PRIVILEGES')).rows) {
      const name = s(r.Privilege).toUpperCase();
      const known = Object.values(MYSQL_PRIVILEGES.global).flat() as string[];
      if (
        s(r.Context).includes('Server Admin') &&
        !known.includes(name) &&
        !['USAGE', 'PROXY', 'GRANT OPTION'].includes(name) &&
        /^[A-Z_ ]+$/.test(name)
      )
        dynamic.push(name);
    }
  } catch {
    // SHOW PRIVILEGES indisponible : liste statique.
  }
  const flat = (l: GrantLevel) =>
    (Object.values(MYSQL_PRIVILEGES[l]).flat() as string[]).filter((p) => p !== 'GRANT');
  privCache = {
    global: [...flat('global'), ...dynamic],
    database: flat('database'),
    table: flat('table'),
    routine: flat('routine'),
  };
  return { levels: MYSQL_PRIVILEGES, dynamic, columns: COLUMN_PRIVILEGES };
}

async function allPrivs(conn: Connection) {
  if (!privCache) await privilegeCatalog(conn);
  return privCache!;
}

export async function accountGrants(conn: Connection, user: string, host: string) {
  const { rows } = await conn.query(`SHOW GRANTS FOR ${account(user, host)}`);
  const lines = rows.map((r) => s(Object.values(r)[0]));
  return { lines, parsed: parseGrants(lines, await allPrivs(conn)) };
}

export async function accounts(conn: Connection): Promise<MysqlAccount[]> {
  const f = await flavor(conn);
  const sql = f.maria
    ? "SELECT User, Host, plugin, (authentication_string <> '' OR Password <> '') AS has_pw, is_role = 'Y' AS is_role, password_expired = 'Y' AS expired FROM mysql.user ORDER BY User, Host"
    : "SELECT User, Host, plugin, authentication_string <> '' AS has_pw, account_locked = 'Y' AS locked, password_expired = 'Y' AS expired FROM mysql.user ORDER BY User, Host";
  const { rows } = await conn.query(sql);
  const out: MysqlAccount[] = [];
  for (const r of rows) {
    const user = s(r.User);
    const host = s(r.Host);
    let lines: string[] = [];
    let parsed = { grants: [] as ParsedGrant[], roles: [] as MysqlAccount['roles'], proxy: false };
    try {
      ({ lines, parsed } = await accountGrants(conn, user, host));
    } catch {
      // Compte sans droit de lecture : affiché sans privilèges.
    }
    let locked = Boolean(Number(r.locked ?? 0));
    if (f.maria) {
      const c = await conn
        .query(`SHOW CREATE USER ${account(user, host)}`)
        .catch(() => ({ rows: [] as Row[] }));
      locked = /ACCOUNT LOCK\b/.test(s(Object.values(c.rows[0] ?? {})[0]));
    }
    const expired = Boolean(Number(r.expired ?? 0));
    const hasPassword = Boolean(Number(r.has_pw ?? 0));
    const isRole = f.maria
      ? Boolean(Number(r.is_role ?? 0))
      : locked && expired && !hasPassword && host === '%';
    const g = parsed.grants.find((x) => x.level === 'global');
    out.push({
      user,
      host,
      plugin: s(r.plugin),
      hasPassword,
      locked,
      expired,
      isRole,
      global: g?.privileges.filter((p) => p !== 'GRANT') ?? [],
      grantOption: Boolean(g?.grantOption),
      grants: parsed.grants,
      roles: parsed.roles,
    });
    void lines;
  }
  return out;
}

export async function accountDetail(conn: Connection, user: string, host: string) {
  const { lines, parsed } = await accountGrants(conn, user, host);
  const create = await conn
    .query(`SHOW CREATE USER ${account(user, host)}`)
    .catch(() => ({ rows: [] as Row[] }));
  const createSql = s(Object.values(create.rows[0] ?? {})[0]);
  const limit = (k: string) => Number(new RegExp(`${k}\\s+(\\d+)`, 'i').exec(createSql)?.[1] ?? 0);
  const ssl =
    /REQUIRE\s+(SSL|X509|NONE)/i.exec(createSql)?.[1]?.toUpperCase() ??
    (/REQUIRE\s+(CIPHER|ISSUER|SUBJECT)/i.test(createSql) ? 'SPECIFIED' : 'NONE');
  const quoted = (k: string) =>
    /'((?:[^']|'')*)'/
      .exec(new RegExp(`${k}\\s+'(?:[^']|'')*'`, 'i').exec(createSql)?.[0] ?? '')?.[1]
      ?.replace(/''/g, "'") ?? '';
  const f = await flavor(conn);
  let defaultRoles: string[] = [];
  if (!f.maria && f.num >= 80000) {
    const d = await conn
      .query(
        'SELECT DEFAULT_ROLE_USER AS u, DEFAULT_ROLE_HOST AS h FROM mysql.default_roles WHERE USER = ? AND HOST = ?',
        [user, host],
      )
      .catch(() => ({ rows: [] as Row[] }));
    defaultRoles = d.rows.map((r) => `${s(r.u)}@${s(r.h)}`);
  } else if (f.maria) {
    const d = await conn
      .query('SELECT default_role FROM mysql.user WHERE User = ? AND Host = ?', [user, host])
      .catch(() => ({ rows: [] as Row[] }));
    defaultRoles = d.rows.map((r) => s(r.default_role)).filter(Boolean);
  }
  return {
    user,
    host,
    grants: parsed.grants,
    roles: parsed.roles,
    defaultRoles,
    sql: [createSql, ...lines].filter(Boolean),
    plugin: /IDENTIFIED (?:WITH|VIA) '?([a-z0-9_]+)'?/i.exec(createSql)?.[1] ?? '',
    locked: /ACCOUNT LOCK\b/.test(createSql),
    expired: /PASSWORD EXPIRE(?!\s+(NEVER|DEFAULT|INTERVAL))/.test(createSql),
    limits: {
      maxQueries: limit('MAX_QUERIES_PER_HOUR'),
      maxUpdates: limit('MAX_UPDATES_PER_HOUR'),
      maxConnections: limit('MAX_CONNECTIONS_PER_HOUR'),
      maxUserConnections: limit('MAX_USER_CONNECTIONS'),
    },
    ssl: { type: ssl, cipher: quoted('CIPHER'), issuer: quoted('ISSUER'), subject: quoted('SUBJECT') },
  };
}

/** Clause d'identification selon le greffon et le moteur. */
function identified(maria: boolean, plugin: string | undefined, password: string | undefined): string {
  if (password === undefined) return '';
  if (!plugin) return ` IDENTIFIED BY ${quoteStr(password)}`;
  if (maria) {
    if (plugin === 'mysql_native_password') return ` IDENTIFIED BY ${quoteStr(password)}`;
    return ` IDENTIFIED VIA ${plugin} USING PASSWORD(${quoteStr(password)})`;
  }
  return ` IDENTIFIED WITH ${plugin} BY ${quoteStr(password)}`;
}

export async function createAccount(
  conn: Connection,
  o: {
    user: string;
    host: string;
    password?: string;
    plugin?: string;
    database?: 'none' | 'same' | 'wildcard';
    role?: boolean;
  },
) {
  const f = await flavor(conn);
  const acct = account(o.user, o.host);
  const sqls: string[] = [];
  if (o.role) sqls.push(`CREATE ROLE ${f.maria ? quoteId(o.user) : acct}`);
  else sqls.push(`CREATE USER ${acct}${identified(f.maria, o.plugin, o.password ?? '')}`);
  if (o.database === 'same' || o.database === 'wildcard') {
    sqls.push(`CREATE DATABASE IF NOT EXISTS ${quoteId(o.user)}`);
    sqls.push(`GRANT ALL PRIVILEGES ON ${quoteId(o.user)}.* TO ${acct}`);
  }
  if (o.database === 'wildcard')
    sqls.push(`GRANT ALL PRIVILEGES ON ${quoteId(`${o.user.replace(/[_%]/g, '\\$&')}\\_%`)}.* TO ${acct}`);
  for (const q of sqls) await conn.execute(q);
  return sqls.map((q) => q.replace(/(BY|PASSWORD\()\s*'(?:[^']|'')*'/g, "$1 '***'"));
}

export async function alterAccount(
  conn: Connection,
  user: string,
  host: string,
  o: {
    password?: string;
    plugin?: string;
    lock?: boolean;
    expire?: 'now' | 'never' | 'default' | number;
    limits?: { maxQueries: number; maxUpdates: number; maxConnections: number; maxUserConnections: number };
    ssl?: { type: 'NONE' | 'SSL' | 'X509' | 'SPECIFIED'; cipher?: string; issuer?: string; subject?: string };
  },
) {
  const f = await flavor(conn);
  const acct = account(user, host);
  const sqls: string[] = [];
  if (o.password !== undefined) sqls.push(`ALTER USER ${acct}${identified(f.maria, o.plugin, o.password)}`);
  if (o.lock !== undefined) sqls.push(`ALTER USER ${acct} ACCOUNT ${o.lock ? 'LOCK' : 'UNLOCK'}`);
  if (o.expire !== undefined) {
    const e =
      o.expire === 'now'
        ? 'PASSWORD EXPIRE'
        : o.expire === 'never'
          ? 'PASSWORD EXPIRE NEVER'
          : o.expire === 'default'
            ? 'PASSWORD EXPIRE DEFAULT'
            : `PASSWORD EXPIRE INTERVAL ${Math.max(1, Math.floor(o.expire))} DAY`;
    sqls.push(`ALTER USER ${acct} ${e}`);
  }
  if (o.limits) {
    const l = o.limits;
    sqls.push(
      `ALTER USER ${acct} WITH MAX_QUERIES_PER_HOUR ${Math.max(0, l.maxQueries | 0)} MAX_UPDATES_PER_HOUR ${Math.max(0, l.maxUpdates | 0)} MAX_CONNECTIONS_PER_HOUR ${Math.max(0, l.maxConnections | 0)} MAX_USER_CONNECTIONS ${Math.max(0, l.maxUserConnections | 0)}`,
    );
  }
  if (o.ssl) {
    const x = o.ssl;
    const req =
      x.type === 'SPECIFIED'
        ? [
            x.cipher ? `CIPHER ${quoteStr(x.cipher)}` : '',
            x.issuer ? `ISSUER ${quoteStr(x.issuer)}` : '',
            x.subject ? `SUBJECT ${quoteStr(x.subject)}` : '',
          ]
            .filter(Boolean)
            .join(' AND ') || 'NONE'
        : x.type;
    sqls.push(`ALTER USER ${acct} REQUIRE ${req}`);
  }
  for (const q of sqls) await conn.execute(q);
  return sqls.map((q) => q.replace(/(BY|PASSWORD\()\s*'(?:[^']|'')*'/g, "$1 '***'"));
}

/**
 * Privilèges d'un niveau : état souhaité complet (comme le formulaire de phpMyAdmin) ;
 * on retire tout puis on accorde la sélection.
 */
export async function setPrivileges(
  conn: Connection,
  user: string,
  host: string,
  o: {
    level: GrantLevel;
    db?: string;
    table?: string;
    routineType?: 'PROCEDURE' | 'FUNCTION';
    privileges: string[];
    columns?: Record<string, string[]>;
  },
) {
  const acct = account(user, host);
  const target = grantTarget(o.level, o.db, o.table, o.routineType);
  const valid = new Set((await allPrivs(conn))[o.level]);
  const privs = o.privileges.map((p) => p.toUpperCase()).filter((p) => valid.has(p));
  const grantOption = o.privileges.map((p) => p.toUpperCase()).includes('GRANT');
  const cols = Object.entries(o.columns ?? {})
    .filter(
      ([p, c]) => COLUMN_PRIVILEGES.includes(p.toUpperCase()) && c.length && !privs.includes(p.toUpperCase()),
    )
    .map(([p, c]) => `${p.toUpperCase()} (${c.map(quoteId).join(', ')})`);
  const sqls: string[] = [];
  // MySQL 8 : « REVOKE ALL PRIVILEGES ON *.* » retire aussi les droits des autres niveaux ;
  // au niveau global, on retire donc la liste exacte des privilèges détenus.
  let revokes: string[];
  if (o.level === 'global') {
    const current = (await accountGrants(conn, user, host)).parsed.grants.find((g) => g.level === 'global');
    const held = (current?.privileges ?? []).filter((p) => p !== 'GRANT');
    revokes = [
      ...(held.length ? [`REVOKE ${held.join(', ')} ON *.* FROM ${acct}`] : []),
      ...(current?.grantOption ? [`REVOKE GRANT OPTION ON *.* FROM ${acct}`] : []),
    ];
  } else {
    // Deux instructions : MariaDB refuse « ALL PRIVILEGES, GRANT OPTION ON … ».
    revokes = [
      `REVOKE ALL PRIVILEGES ON ${target} FROM ${acct}`,
      `REVOKE GRANT OPTION ON ${target} FROM ${acct}`,
    ];
  }
  for (const revoke of revokes) {
    try {
      await conn.execute(revoke);
      sqls.push(revoke);
    } catch (err) {
      // Aucun privilège à ce niveau : rien à retirer (erreurs 1141, 1147, 1403).
      if (!/no such grant|There is no such grant|1141|1147|1403/i.test((err as Error).message)) throw err;
    }
  }
  const list = [...privs, ...cols];
  if (list.length || grantOption) {
    const g = `GRANT ${list.length ? list.join(', ') : 'USAGE'} ON ${target} TO ${acct}${grantOption ? ' WITH GRANT OPTION' : ''}`;
    await conn.execute(g);
    sqls.push(g);
  }
  return sqls;
}

export async function setRoles(
  conn: Connection,
  user: string,
  host: string,
  roles: string[],
  defaults: string[],
) {
  const f = await flavor(conn);
  const acct = account(user, host);
  const current = (await accountGrants(conn, user, host)).parsed.roles.map((r) =>
    r.host ? `${r.name}@${r.host}` : r.name,
  );
  const fmt = (r: string) => {
    const at = r.lastIndexOf('@');
    if (f.maria || at < 0) return quoteId(at < 0 ? r : r.slice(0, at));
    return account(r.slice(0, at), r.slice(at + 1));
  };
  const sqls: string[] = [];
  for (const r of current.filter((x) => !roles.includes(x))) sqls.push(`REVOKE ${fmt(r)} FROM ${acct}`);
  for (const r of roles.filter((x) => !current.includes(x))) sqls.push(`GRANT ${fmt(r)} TO ${acct}`);
  if (f.maria)
    sqls.push(
      defaults[0] ? `SET DEFAULT ROLE ${fmt(defaults[0])} FOR ${acct}` : `SET DEFAULT ROLE NONE FOR ${acct}`,
    );
  else
    sqls.push(
      defaults.length
        ? `SET DEFAULT ROLE ${defaults.map(fmt).join(', ')} TO ${acct}`
        : `SET DEFAULT ROLE NONE TO ${acct}`,
    );
  for (const q of sqls) await conn.execute(q);
  return sqls;
}

/** Changer les informations de connexion / copier l'utilisateur (quatre modes de phpMyAdmin). */
export async function copyAccount(
  conn: Connection,
  from: { user: string; host: string },
  to: { user: string; host: string },
  mode: 'keep' | 'delete' | 'revoke' | 'rename',
) {
  const src = account(from.user, from.host);
  const dst = account(to.user, to.host);
  const sqls: string[] = [];
  if (mode === 'rename') {
    sqls.push(`RENAME USER ${src} TO ${dst}`);
  } else {
    const detail = await accountDetail(conn, from.user, from.host);
    const swap = (q: string) =>
      q
        .split(
          new RegExp(
            `\`${esc(from.user)}\`@\`${esc(from.host)}\`|'${esc(from.user)}'@'${esc(from.host)}'`,
            'g',
          ),
        )
        .join(dst);
    for (const q of detail.sql) sqls.push(swap(q));
    if (mode === 'revoke') sqls.push(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${src}`);
    if (mode === 'delete' || mode === 'revoke') sqls.push(`DROP USER ${src}`);
  }
  for (const q of sqls) await conn.execute(q);
  return sqls.map((q) => q.replace(/(AS|BY) '(?:[^']|'')*'/g, "$1 '***'"));
}

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function dropAccounts(
  conn: Connection,
  list: { user: string; host: string }[],
  dropDatabases: boolean,
) {
  const sqls: string[] = [];
  if (list.length) sqls.push(`DROP USER ${list.map((a) => account(a.user, a.host)).join(', ')}`);
  if (dropDatabases)
    for (const u of new Set(list.map((a) => a.user))) sqls.push(`DROP DATABASE IF EXISTS ${quoteId(u)}`);
  for (const q of sqls) await conn.execute(q);
  return sqls;
}

export async function exportGrants(conn: Connection, list: { user: string; host: string }[]) {
  const out: string[] = [];
  for (const a of list) {
    const d = await accountDetail(conn, a.user, a.host);
    out.push(`# Privilèges pour ${account(a.user, a.host)}`, ...d.sql.map((q) => `${q};`), '');
  }
  return out.join('\n');
}

/** Comptes ayant des droits sur une base (ou une table) : global, base (motifs compris), table, colonnes. */
export async function holders(conn: Connection, db: string, table?: string) {
  const list = await accounts(conn);
  const out: {
    user: string;
    host: string;
    isRole: boolean;
    level: GrantLevel;
    target: string;
    privileges: string[];
    columns: Record<string, string[]>;
    grantOption: boolean;
  }[] = [];
  for (const a of list) {
    for (const g of a.grants) {
      if (!g.privileges.length && !Object.keys(g.columns).length) continue;
      const match =
        g.level === 'global' ||
        (g.level === 'database' && dbPatternMatches(g.db, db)) ||
        ((g.level === 'table' || g.level === 'routine') &&
          g.db === db &&
          (!table || (g.level === 'table' && g.table === table)));
      if (!match) continue;
      if (table && g.level === 'routine') continue;
      out.push({
        user: a.user,
        host: a.host,
        isRole: a.isRole,
        level: g.level,
        target: g.level === 'global' ? '*.*' : g.level === 'database' ? g.db : `${g.db}.${g.table}`,
        privileges: g.privileges,
        columns: g.columns,
        grantOption: g.grantOption,
      });
    }
  }
  return out;
}

export async function flushPrivileges(conn: Connection) {
  await conn.execute('FLUSH PRIVILEGES');
}

/** Greffons d'authentification proposés à la création. */
export async function authPlugins(conn: Connection) {
  const { rows } = await conn
    .query(
      "SELECT PLUGIN_NAME AS n FROM information_schema.PLUGINS WHERE PLUGIN_TYPE = 'AUTHENTICATION' AND PLUGIN_STATUS = 'ACTIVE' ORDER BY PLUGIN_NAME",
    )
    .catch(() => ({ rows: [] as Row[] }));
  const names = rows.map((r) => s(r.n));
  return names.length ? names : ['mysql_native_password'];
}
