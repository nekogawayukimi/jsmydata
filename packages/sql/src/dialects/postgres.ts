import type {
  CollationInfo,
  ColumnInfo,
  DatabaseInfo,
  FkAction,
  ForeignKeyInfo,
  IndexInfo,
  SchemaInfo,
  TableDetail,
  TableInfo,
} from '@jsmydata/shared';
import { quoteAnsiIdent, quoteAnsiLiteral } from '../quote.js';
import {
  DialectError,
  type Connection,
  type ConnectionParams,
  type Dialect,
  type ExecOptions,
  type ExecResult,
  type IterateOptions,
  type RowBatch,
  type QueryResult,
} from '../types.js';

interface PgField {
  name: string;
  tableID: number;
  columnID: number;
  dataTypeID: number;
}

type Pg = typeof import('pg');
type PgClient = InstanceType<Pg['Client']>;

function wrap(err: unknown): DialectError {
  const e = err as { message?: string; code?: string };
  // Les codes PostgreSQL sont des SQLSTATE à 5 caractères.
  const sqlState = e.code && /^[0-9A-Z]{5}$/.test(e.code) ? e.code : undefined;
  return new DialectError(
    e.message ?? String(err),
    sqlState ? 'SQL_ERROR' : (e.code ?? 'SQL_ERROR'),
    sqlState,
  );
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Une connexion PostgreSQL est liée à une base : on garde un client par base consultée,
 * ouvert à la demande avec les mêmes identifiants.
 */
class PostgresConnection implements Connection {
  readonly engine = 'postgres' as const;
  private readonly clients = new Map<string, Promise<PgClient>>();
  /** Clients prêts, pour connaître leur identifiant de processus sans attendre. */
  private readonly ready = new Map<string, PgClient>();
  /** Schéma placé en tête du search_path, par base. */
  private readonly searchPath = new Map<string, string>();
  /** Cache des origines de colonnes (oid de table, numéro de colonne) et des noms de types. */
  private readonly origins = new Map<string, { schema: string; table: string; column: string }>();
  private readonly types = new Map<number, string>();

  constructor(
    private readonly pg: Pg,
    private readonly params: ConnectionParams,
    private readonly defaultDb: string,
    first: PgClient,
  ) {
    this.clients.set(defaultDb, Promise.resolve(first));
    this.ready.set(defaultDb, first);
  }

  private client(database?: string): Promise<PgClient> {
    const db = database ?? this.defaultDb;
    let c = this.clients.get(db);
    if (!c) {
      c = openClient(this.pg, { ...this.params, database: db });
      c.then((client) => this.ready.set(db, client)).catch(() => this.clients.delete(db));
      this.clients.set(db, c);
    }
    return c;
  }

  async query(sql: string, params: unknown[] = [], database?: string): Promise<QueryResult> {
    try {
      const client = await this.client(database);
      const res = await client.query({ text: sql, values: params });
      const r = Array.isArray(res) ? res[res.length - 1] : res;
      return {
        columns: (r.fields ?? []).map((f: { name: string }) => f.name),
        rows: r.rows ?? [],
        affectedRows: r.command === 'SELECT' ? undefined : (r.rowCount ?? 0),
      };
    } catch (err) {
      throw wrap(err);
    }
  }

  async serverVersion() {
    const { rows } = await this.query('SHOW server_version');
    const v = String(rows[0]?.server_version ?? '');
    return { product: 'PostgreSQL', version: v.split(' ')[0] ?? v };
  }

  async currentUser() {
    const { rows } = await this.query('SELECT current_user AS u');
    return String(rows[0]?.u ?? '');
  }

  async listDatabases(): Promise<DatabaseInfo[]> {
    const { rows } = await this.query(
      `SELECT datname AS name, datcollate AS collation, datname IN ('postgres') AS system
         FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname`,
    );
    return rows.map((r) => ({
      name: String(r.name),
      collation: String(r.collation ?? ''),
      system: Boolean(r.system),
    }));
  }

  async listSchemas(database: string): Promise<SchemaInfo[]> {
    const { rows } = await this.query(
      `SELECT n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner,
              (n.nspname IN ('pg_catalog', 'information_schema') OR n.nspname LIKE 'pg\\_toast%' OR n.nspname LIKE 'pg\\_temp%') AS system
         FROM pg_namespace n
        WHERE n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
        ORDER BY system, n.nspname`,
      [],
      database,
    );
    return rows.map((r) => ({
      name: String(r.name),
      owner: String(r.owner ?? ''),
      system: Boolean(r.system),
    }));
  }

  async listTables(database: string, schema = 'public'): Promise<TableInfo[]> {
    const { rows } = await this.query(
      `SELECT c.relname AS name, c.relkind AS kind, c.reltuples::bigint AS rows_,
              pg_table_size(c.oid) AS data_length, pg_indexes_size(c.oid) AS index_length,
              obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        ORDER BY c.relname`,
      [schema],
      database,
    );
    return rows.map((r) => {
      const k = String(r.kind);
      const kind = k === 'v' ? 'view' : k === 'm' ? 'materialized_view' : 'table';
      const rowsN = toNumber(r.rows_);
      return {
        name: String(r.name),
        kind,
        rows: kind === 'view' ? null : rowsN !== null && rowsN < 0 ? null : rowsN,
        rowsEstimated: kind !== 'view',
        engine: k === 'p' ? 'partitioned' : k === 'f' ? 'foreign' : null,
        dataLength: toNumber(r.data_length),
        indexLength: toNumber(r.index_length),
        comment: r.comment ? String(r.comment) : null,
      } satisfies TableInfo;
    });
  }

  async listColumns(database: string, table: string, schema = 'public'): Promise<ColumnInfo[]> {
    const { rows } = await this.query(
      `SELECT a.attnum AS position, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
              NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS def,
              co.collname AS collation, a.attidentity AS identity, a.attgenerated AS generated,
              col_description(c.oid, a.attnum) AS comment,
              EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY(i.indkey)) AS pk
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
         LEFT JOIN pg_collation co ON co.oid = a.attcollation AND a.attcollation <> 0 AND co.collname <> 'default'
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [schema, table],
      database,
    );
    return rows.map((r) => {
      const identity = String(r.identity ?? '');
      const generated = String(r.generated ?? '');
      const extra =
        identity === 'a'
          ? 'GENERATED ALWAYS AS IDENTITY'
          : identity === 'd'
            ? 'GENERATED BY DEFAULT AS IDENTITY'
            : generated === 's'
              ? 'GENERATED ALWAYS AS (…) STORED'
              : null;
      const def = r.def === null || r.def === undefined ? null : String(r.def);
      return {
        position: Number(r.position),
        name: String(r.name),
        type: String(r.type),
        nullable: Boolean(r.nullable),
        default: generated === 's' ? null : def,
        collation: r.collation ? String(r.collation) : null,
        primaryKey: Boolean(r.pk),
        extra,
        comment: r.comment ? String(r.comment) : null,
        // Colonne générée : pg_attrdef contient l'expression de génération, pas une valeur par défaut.
        defaultSql: generated === 's' ? null : def,
        autoIncrement: /^nextval\(/i.test(def ?? ''),
        identity: identity === 'a' ? 'always' : identity === 'd' ? 'by default' : null,
        generated: generated === 's' ? { expression: def, stored: true } : null,
      } satisfies ColumnInfo;
    });
  }

  async execute(sql: string, opts: ExecOptions = {}): Promise<ExecResult> {
    const db = opts.database ?? this.defaultDb;
    try {
      const client = await this.client(db);
      if (opts.schema && this.searchPath.get(db) !== opts.schema) {
        await client.query(`SET search_path TO ${quoteAnsiIdent(opts.schema)}, public`);
        this.searchPath.set(db, opts.schema);
      }
      const res = await client.query({ text: sql, values: opts.params, rowMode: 'array' });
      const r = Array.isArray(res) ? res[res.length - 1] : res;
      const fields = (r.fields ?? []) as PgField[];
      if (fields.length === 0) {
        return { returnsRows: false, fields: [], rows: [], affectedRows: r.rowCount ?? 0, insertId: null };
      }
      await this.resolveFields(db, fields);
      const rows = (r.rows ?? []) as unknown[][];
      const max = opts.maxRows ?? Infinity;
      return {
        returnsRows: true,
        fields: this.mapFields(db, fields),
        rows: rows.length > max ? rows.slice(0, max) : rows,
        truncated: rows.length > max,
        affectedRows: r.command === 'SELECT' ? undefined : (r.rowCount ?? undefined),
      };
    } catch (err) {
      throw wrap(err);
    }
  }

  private mapFields(db: string, fields: PgField[]): RowBatch['fields'] {
    return fields.map((f) => {
      const o = f.tableID ? this.origins.get(`${db}:${f.tableID}:${f.columnID}`) : undefined;
      return {
        name: f.name,
        table: o?.table ?? null,
        column: o?.column ?? null,
        schema: o?.schema ?? null,
        type: this.types.get(f.dataTypeID) ?? null,
      };
    });
  }

  private cursorSeq = 0;

  /** Lecture par curseur (DECLARE / FETCH) dans une transaction : mémoire bornée côté client. */
  async *iterate(sql: string, opts: IterateOptions = {}): AsyncGenerator<RowBatch> {
    const db = opts.database ?? this.defaultDb;
    const size = opts.batchSize ?? 1000;
    const name = `jmd_cursor_${++this.cursorSeq}`;
    let client: Awaited<ReturnType<typeof this.client>>;
    try {
      client = await this.client(db);
      if (opts.schema && this.searchPath.get(db) !== opts.schema) {
        await client.query(`SET search_path TO ${quoteAnsiIdent(opts.schema)}, public`);
        this.searchPath.set(db, opts.schema);
      }
      await client.query('BEGIN');
      await client.query({ text: `DECLARE ${name} NO SCROLL CURSOR FOR ${sql}`, values: opts.params });
    } catch (err) {
      throw wrap(err);
    }
    let ok = false;
    try {
      let fields: RowBatch['fields'] | null = null;
      for (;;) {
        const res = await client.query({ text: `FETCH FORWARD ${size} FROM ${name}`, rowMode: 'array' });
        if (!fields) {
          const meta = (res.fields ?? []) as PgField[];
          await this.resolveFields(db, meta);
          fields = this.mapFields(db, meta);
        }
        const rows = (res.rows ?? []) as unknown[][];
        if (rows.length < size) {
          yield { fields, rows };
          break;
        }
        yield { fields, rows };
      }
      ok = true;
    } catch (err) {
      throw wrap(err);
    } finally {
      await client.query(ok ? `CLOSE ${name}; COMMIT` : 'ROLLBACK').catch(() => undefined);
    }
  }

  /** Résout les oid de tables / colonnes et de types en noms (une requête au plus par appel, avec cache). */
  private async resolveFields(
    db: string,
    fields: { tableID: number; columnID: number; dataTypeID: number }[],
  ) {
    const client = await this.client(db);
    const tables = [
      ...new Set(
        fields
          .filter((f) => f.tableID && !this.origins.has(`${db}:${f.tableID}:${f.columnID}`))
          .map((f) => f.tableID),
      ),
    ];
    if (tables.length) {
      const res = await client.query(
        `SELECT c.oid::int AS oid, n.nspname AS schema, c.relname AS table, a.attnum::int AS attnum, a.attname AS column
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          WHERE c.oid = ANY($1::oid[])`,
        [tables],
      );
      for (const r of res.rows)
        this.origins.set(`${db}:${r.oid}:${r.attnum}`, {
          schema: r.schema,
          table: r.table,
          column: r.column,
        });
    }
    const types = [...new Set(fields.map((f) => f.dataTypeID).filter((t) => !this.types.has(t)))];
    if (types.length) {
      const res = await client.query(
        `SELECT oid::int AS oid, format_type(oid, NULL) AS name FROM pg_type WHERE oid = ANY($1::oid[])`,
        [types],
      );
      for (const r of res.rows) this.types.set(r.oid, r.name);
    }
  }

  async uniqueKeys(database: string, table: string, schema = 'public'): Promise<string[][]> {
    const { rows } = await this.query(
      `SELECT ic.relname AS idx, array_agg(a.attname::text ORDER BY k.ord) AS cols, bool_or(NOT a.attnotnull) AS nullable
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_class ic ON ic.oid = i.indexrelid
         CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
        WHERE n.nspname = $1 AND c.relname = $2 AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
        GROUP BY i.indisprimary, ic.relname
        ORDER BY i.indisprimary DESC, ic.relname`,
      [schema, table],
      database,
    );
    return rows.filter((r) => !r.nullable).map((r) => r.cols as string[]);
  }

  async listIndexes(database: string, table: string, schema = 'public'): Promise<IndexInfo[]> {
    const { rows } = await this.query(
      `SELECT ic.relname AS name, i.indisprimary AS pk, i.indisunique AS uq, am.amname AS method,
              ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, true) FROM generate_series(1, i.indnkeyatts) k) AS cols,
              EXISTS (SELECT 1 FROM pg_constraint co WHERE co.conindid = i.indexrelid AND co.contype IN ('p', 'u')) AS con,
              obj_description(ic.oid, 'pg_class') AS comment
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_class ic ON ic.oid = i.indexrelid
         JOIN pg_am am ON am.oid = ic.relam
        WHERE n.nspname = $1 AND c.relname = $2
        ORDER BY i.indisprimary DESC, ic.relname`,
      [schema, table],
      database,
    );
    return rows.map((r) => ({
      name: String(r.name),
      kind: r.pk ? 'PRIMARY' : r.uq ? 'UNIQUE' : 'INDEX',
      columns: (r.cols as string[]).map((name) => ({ name, length: null })),
      method: String(r.method),
      cardinality: null,
      comment: r.comment ? String(r.comment) : null,
      constraint: Boolean(r.con),
    }));
  }

  async listForeignKeys(database: string, table: string, schema = 'public'): Promise<ForeignKeyInfo[]> {
    const { rows } = await this.query(
      `SELECT co.conname AS name, rn.nspname AS rschema, rc.relname AS rtable, co.confupdtype AS upd, co.confdeltype AS del,
              ARRAY(SELECT a.attname::text FROM unnest(co.conkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = k.n ORDER BY k.o) AS cols,
              ARRAY(SELECT a.attname::text FROM unnest(co.confkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = co.confrelid AND a.attnum = k.n ORDER BY k.o) AS rcols
         FROM pg_constraint co
         JOIN pg_class c ON c.oid = co.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_class rc ON rc.oid = co.confrelid
         JOIN pg_namespace rn ON rn.oid = rc.relnamespace
        WHERE co.contype = 'f' AND n.nspname = $1 AND c.relname = $2
        ORDER BY co.conname`,
      [schema, table],
      database,
    );
    const act = (c: string): FkAction =>
      (({ a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' })[c] as FkAction) ??
      'NO ACTION';
    return rows.map((r) => ({
      name: String(r.name),
      columns: r.cols as string[],
      refSchema: String(r.rschema),
      refTable: String(r.rtable),
      refColumns: r.rcols as string[],
      onDelete: act(String(r.del)),
      onUpdate: act(String(r.upd)),
    }));
  }

  async tableDetail(database: string, table: string, schema = 'public'): Promise<TableDetail | null> {
    const { rows } = await this.query(
      `SELECT c.relname AS name, c.relkind AS kind, obj_description(c.oid, 'pg_class') AS comment, c.reltuples::bigint AS rows_,
              pg_table_size(c.oid) AS dl, pg_indexes_size(c.oid) AS il,
              CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) END AS vd
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`,
      [schema, table],
      database,
    );
    const r = rows[0];
    if (!r) return null;
    const k = String(r.kind);
    const kind = k === 'v' ? 'view' : k === 'm' ? 'materialized_view' : 'table';
    const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return {
      name: String(r.name),
      kind,
      comment: r.comment ? String(r.comment) : null,
      rows: kind === 'view' || n(r.rows_)! < 0 ? null : n(r.rows_),
      dataLength: n(r.dl),
      indexLength: n(r.il),
      viewDefinition: r.vd ? String(r.vd).trim().replace(/;$/, '') : null,
    };
  }

  /** PostgreSQL n'a pas de SHOW CREATE TABLE : la définition est reconstituée depuis le catalogue. */
  async showCreate(database: string, table: string, schema = 'public'): Promise<string> {
    const t = `${quoteAnsiIdent(schema)}.${quoteAnsiIdent(table)}`;
    const detail = await this.tableDetail(database, table, schema);
    if (!detail) throw new DialectError(`Relation introuvable : ${table}`, 'NOT_FOUND');
    if (detail.kind !== 'table') {
      return `CREATE ${detail.kind === 'materialized_view' ? 'MATERIALIZED ' : ''}VIEW ${t} AS\n${detail.viewDefinition ?? ''};`;
    }
    const cols = await this.listColumns(database, table, schema);
    const lines = cols.map((c) => {
      let l = `  ${quoteAnsiIdent(c.name)} ${c.type}`;
      if (c.collation) l += ` COLLATE ${quoteAnsiIdent(c.collation)}`;
      if (c.generated) l += ` GENERATED ALWAYS AS (${c.generated.expression}) STORED`;
      if (c.identity) l += ` GENERATED ${c.identity === 'always' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`;
      if (!c.nullable) l += ' NOT NULL';
      if (c.defaultSql) l += ` DEFAULT ${c.defaultSql}`;
      return l;
    });
    const cons = await this.query(
      `SELECT co.conname AS name, pg_get_constraintdef(co.oid, true) AS def
         FROM pg_constraint co JOIN pg_class c ON c.oid = co.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND co.contype IN ('p', 'u', 'f', 'c', 'x')
        ORDER BY co.contype = 'p' DESC, co.conname`,
      [schema, table],
      database,
    );
    for (const r of cons.rows) lines.push(`  CONSTRAINT ${quoteAnsiIdent(String(r.name))} ${String(r.def)}`);
    const idx = await this.query(
      `SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
         JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2
          AND NOT EXISTS (SELECT 1 FROM pg_constraint co WHERE co.conindid = i.indexrelid)
        ORDER BY 1`,
      [schema, table],
      database,
    );
    let out = `CREATE TABLE ${t} (\n${lines.join(',\n')}\n);`;
    for (const r of idx.rows) out += `\n${String(r.def)};`;
    if (detail.comment) out += `\nCOMMENT ON TABLE ${t} IS ${quoteAnsiLiteral(detail.comment)};`;
    for (const c of cols)
      if (c.comment)
        out += `\nCOMMENT ON COLUMN ${t}.${quoteAnsiIdent(c.name)} IS ${quoteAnsiLiteral(c.comment)};`;
    return out;
  }

  async listCollations(): Promise<CollationInfo[]> {
    const { rows } = await this.query(
      `SELECT collname AS c FROM pg_collation
        WHERE collencoding IN (-1, (SELECT encoding FROM pg_database WHERE datname = current_database()))
        ORDER BY collname = 'default' DESC, collname`,
    );
    return rows.map((r) => ({ collation: String(r.c), isDefault: String(r.c) === 'default' }));
  }

  /** Ferme le client de cette base : PostgreSQL refuse DROP / RENAME / TEMPLATE sur une base en cours d'utilisation. */
  async forget(database: string): Promise<void> {
    if (database === this.defaultDb) return;
    const c = this.clients.get(database);
    this.clients.delete(database);
    this.ready.delete(database);
    this.searchPath.delete(database);
    await c?.then((client) => client.end()).catch(() => undefined);
  }

  backendId(database?: string): number | null {
    return (
      (this.ready.get(database ?? this.defaultDb) as unknown as { processID?: number } | undefined)
        ?.processID ?? null
    );
  }

  async close() {
    const all = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(all.map((p) => p.then((c) => c.end()).catch(() => undefined)));
  }
}

async function openClient(pg: Pg, params: ConnectionParams): Promise<PgClient> {
  const client = new pg.Client({
    host: params.socket ?? params.host ?? '127.0.0.1',
    port: params.port ?? 5432,
    user: params.user,
    password: params.password,
    database: params.database ?? 'postgres',
    connectionTimeoutMillis: params.connectTimeoutMs ?? 10_000,
    ssl: params.ssl === true ? { rejectUnauthorized: false } : params.ssl ? params.ssl : undefined,
    application_name: 'JsMyData',
    ...(params.queryTimeoutMs ? { statement_timeout: params.queryTimeoutMs } : {}),
  });
  // Une erreur réseau après connexion ne doit pas faire tomber le processus.
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

let typesConfigured = false;

export const postgresDialect: Dialect = {
  engine: 'postgres',
  driver: 'pg',
  capabilities: {
    databases: true,
    schemas: true,
    users: true,
    routines: true,
    events: false,
    triggers: true,
    views: true,
    materializedViews: true,
    sequences: true,
    storageEngines: false,
    replication: true,
    processList: true,
    serverVariables: true,
    binaryLog: false,
  },
  quoteIdent: quoteAnsiIdent,
  quoteLiteral: quoteAnsiLiteral,
  qualify: (_database, table, schema) => `${quoteAnsiIdent(schema ?? 'public')}.${quoteAnsiIdent(table)}`,
  placeholder: (i) => `$${i}`,
  async cancel(params: ConnectionParams, backendId: number) {
    const c = await postgresDialect.connect(params);
    try {
      await c.query('SELECT pg_cancel_backend($1)', [backendId]);
    } finally {
      await c.close();
    }
  },
  async connect(params: ConnectionParams): Promise<Connection> {
    const mod = await import('pg');
    const pg = ((mod as unknown as { default?: Pg }).default ?? mod) as Pg;
    if (!typesConfigured) {
      // Affichage fidèle : dates, horodatages et grands entiers restent des chaînes, comme dans phpMyAdmin.
      for (const oid of [1082, 1114, 1184, 20, 1700]) pg.types.setTypeParser(oid, (v: string) => v);
      typesConfigured = true;
    }
    const db = params.database ?? 'postgres';
    try {
      const first = await openClient(pg, { ...params, database: db });
      return new PostgresConnection(pg, params, db, first);
    } catch (err) {
      throw wrap(err);
    }
  },
};
