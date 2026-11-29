import {
  parseDefaultSql,
  type CollationInfo,
  type ColumnInfo,
  type DatabaseInfo,
  type FkAction,
  type ForeignKeyInfo,
  type IndexInfo,
  type IndexKind,
  type SchemaInfo,
  type TableDetail,
  type TableInfo,
} from '@jsmydata/shared';
import { quoteMysqlIdent, quoteMysqlLiteral } from '../quote.js';
import {
  DialectError,
  type Connection,
  type ConnectionParams,
  type Dialect,
  type ExecOptions,
  type ExecResult,
  type IterateOptions,
  type QueryResult,
  type RowBatch,
} from '../types.js';

const SYSTEM_DATABASES = new Set(['information_schema', 'mysql', 'performance_schema', 'sys']);

type Mysql2 = typeof import('mysql2/promise');

interface MysqlField {
  name: string;
  orgTable?: string;
  orgName?: string;
  db?: string;
  columnType?: number;
  type?: number;
}

/** Noms des types du protocole MySQL (mysql2 donne un numéro). */
const MYSQL_TYPES: Record<number, string> = {
  0: 'DECIMAL',
  1: 'TINY',
  2: 'SHORT',
  3: 'LONG',
  4: 'FLOAT',
  5: 'DOUBLE',
  6: 'NULL',
  7: 'TIMESTAMP',
  8: 'LONGLONG',
  9: 'INT24',
  10: 'DATE',
  11: 'TIME',
  12: 'DATETIME',
  13: 'YEAR',
  15: 'VARCHAR',
  16: 'BIT',
  245: 'JSON',
  246: 'NEWDECIMAL',
  247: 'ENUM',
  248: 'SET',
  249: 'TINY_BLOB',
  250: 'MEDIUM_BLOB',
  251: 'LONG_BLOB',
  252: 'BLOB',
  253: 'VAR_STRING',
  254: 'STRING',
  255: 'GEOMETRY',
};

function typeName(t: number | undefined): string | null {
  return t === undefined ? null : (MYSQL_TYPES[t] ?? String(t));
}

/** Regroupe les colonnes par index ; écarte les clés contenant une colonne NULL (non fiables pour localiser une ligne). */
export function groupKeys(rows: { idx: string; col: string; nullable: boolean }[]): string[][] {
  const keys = new Map<string, { cols: string[]; nullable: boolean }>();
  for (const r of rows) {
    const k = keys.get(r.idx) ?? { cols: [], nullable: false };
    k.cols.push(r.col);
    k.nullable ||= r.nullable;
    keys.set(r.idx, k);
  }
  return [...keys.values()].filter((k) => !k.nullable).map((k) => k.cols);
}
type MysqlConn = Awaited<ReturnType<Mysql2['createConnection']>>;

/** Connexion « callback » sous-jacente de mysql2/promise (requêtes en flux). */
interface CoreConnection {
  query(opts: { sql: string; values?: unknown[]; rowsAsArray: boolean }): {
    on(event: 'fields', cb: (fields: MysqlField[]) => void): unknown;
    stream(opts: { highWaterMark: number }): AsyncIterable<unknown>;
  };
}

/** Valeur par défaut MariaDB ('abc', NULL, current_timestamp()) → affichage façon phpMyAdmin. */
function displayDefault(sql: string): string | null {
  const d = parseDefaultSql(sql);
  if (d.kind === 'null') return 'NULL';
  if (d.kind === 'current_timestamp') return 'current_timestamp()';
  return d.value ?? sql;
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function wrap(err: unknown): DialectError {
  const e = err as { message?: string; code?: string; sqlState?: string; errno?: number };
  return new DialectError(e.message ?? String(err), e.code ?? 'SQL_ERROR', e.sqlState, e.errno);
}

class MysqlConnection implements Connection {
  readonly engine = 'mysql' as const;
  private currentDb: string | undefined;

  constructor(
    private readonly conn: MysqlConn,
    private readonly timeoutMs = 0,
  ) {}

  async query(sql: string, params: unknown[] = [], database?: string): Promise<QueryResult> {
    try {
      if (database) await this.use(database);
      const [result, fields] = await this.conn.query({ sql, values: params, rowsAsArray: false });
      if (Array.isArray(result)) {
        return {
          columns: (fields ?? []).map((f) => f.name),
          rows: result as Record<string, unknown>[],
        };
      }
      const header = result as { affectedRows?: number; insertId?: number };
      return {
        columns: [],
        rows: [],
        affectedRows: header.affectedRows ?? 0,
        insertId: header.insertId ?? null,
      };
    } catch (err) {
      throw wrap(err);
    }
  }

  async serverVersion() {
    const { rows } = await this.query('SELECT VERSION() AS v, @@version_comment AS c');
    const version = String(rows[0]?.v ?? '');
    const comment = String(rows[0]?.c ?? '');
    const product = /mariadb/i.test(version + comment)
      ? 'MariaDB'
      : /percona/i.test(comment)
        ? 'Percona Server'
        : 'MySQL';
    return { product, version: version.split('-')[0] ?? version };
  }

  async currentUser() {
    const { rows } = await this.query('SELECT CURRENT_USER() AS u');
    return String(rows[0]?.u ?? '');
  }

  async listDatabases(): Promise<DatabaseInfo[]> {
    const { rows } = await this.query(
      'SELECT SCHEMA_NAME AS name, DEFAULT_COLLATION_NAME AS collation FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME',
    );
    return rows.map((r) => ({
      name: String(r.name),
      collation: r.collation ? String(r.collation) : undefined,
      system: SYSTEM_DATABASES.has(String(r.name).toLowerCase()),
    }));
  }

  async listSchemas(): Promise<SchemaInfo[]> {
    return [];
  }

  async listTables(database: string): Promise<TableInfo[]> {
    const { rows } = await this.query(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine, TABLE_ROWS AS rows_, TABLE_COLLATION AS collation,
              DATA_LENGTH AS dataLength, INDEX_LENGTH AS indexLength, TABLE_COMMENT AS comment
         FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
      [database],
    );
    return rows.map((r) => {
      const isView = String(r.type) === 'VIEW';
      const engine = r.engine ? String(r.engine) : null;
      return {
        name: String(r.name),
        kind: isView ? 'view' : 'table',
        rows: isView ? null : toNumber(r.rows_),
        rowsEstimated: !isView && engine?.toLowerCase() !== 'myisam',
        engine,
        collation: r.collation ? String(r.collation) : null,
        dataLength: toNumber(r.dataLength),
        indexLength: toNumber(r.indexLength),
        comment: r.comment ? String(r.comment) : null,
      } satisfies TableInfo;
    });
  }

  private maria: boolean | undefined;

  /** MariaDB renvoie COLUMN_DEFAULT sous forme d'expression SQL ; MySQL, sous forme de valeur brute. */
  private async isMaria(): Promise<boolean> {
    if (this.maria === undefined) this.maria = (await this.serverVersion()).product === 'MariaDB';
    return this.maria;
  }

  async listColumns(database: string, table: string): Promise<ColumnInfo[]> {
    const { rows } = await this.query(
      `SELECT ORDINAL_POSITION AS position, COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable,
              COLUMN_DEFAULT AS def, COLLATION_NAME AS collation, COLUMN_KEY AS ckey, EXTRA AS extra, COLUMN_COMMENT AS comment,
              GENERATION_EXPRESSION AS gen
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
      [database, table],
    );
    const maria = await this.isMaria();
    return rows.map((r) => {
      const extra = r.extra ? String(r.extra) : '';
      const raw = r.def === null || r.def === undefined ? null : String(r.def);
      const gen = r.gen ? String(r.gen) : '';
      const generated = gen ? { expression: gen, stored: /stored/i.test(extra) } : null;
      // MySQL : valeur brute (ou expression si DEFAULT_GENERATED) ; MariaDB : déjà une expression SQL.
      let defaultSql: string | null = null;
      if (raw !== null && !generated) {
        if (maria) defaultSql = raw;
        else if (/DEFAULT_GENERATED/i.test(extra) || /^current_timestamp/i.test(raw)) defaultSql = raw;
        else defaultSql = quoteMysqlLiteral(raw);
      }
      const shown = maria && raw !== null ? displayDefault(raw) : raw;
      return {
        position: Number(r.position),
        name: String(r.name),
        type: String(r.type),
        nullable: String(r.nullable) === 'YES',
        default: shown,
        collation: r.collation ? String(r.collation) : null,
        primaryKey: String(r.ckey) === 'PRI',
        extra: extra || null,
        comment: r.comment ? String(r.comment) : null,
        defaultSql,
        autoIncrement: /auto_increment/i.test(extra),
        generated,
        onUpdateCurrentTimestamp: /on update current_timestamp/i.test(extra),
      } satisfies ColumnInfo;
    });
  }

  async listIndexes(database: string, table: string): Promise<IndexInfo[]> {
    const { rows } = await this.query(
      `SELECT INDEX_NAME AS idx, NON_UNIQUE AS nu, COLUMN_NAME AS col, SUB_PART AS sub, INDEX_TYPE AS type,
              CARDINALITY AS card, INDEX_COMMENT AS comment
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY INDEX_NAME = 'PRIMARY' DESC, INDEX_NAME, SEQ_IN_INDEX`,
      [database, table],
    );
    const map = new Map<string, IndexInfo>();
    for (const r of rows) {
      const name = String(r.idx);
      let idx = map.get(name);
      if (!idx) {
        const type = String(r.type ?? '').toUpperCase();
        const kind: IndexKind =
          name === 'PRIMARY'
            ? 'PRIMARY'
            : type === 'FULLTEXT'
              ? 'FULLTEXT'
              : type === 'SPATIAL'
                ? 'SPATIAL'
                : Number(r.nu) === 0
                  ? 'UNIQUE'
                  : 'INDEX';
        idx = {
          name,
          kind,
          columns: [],
          method: ['BTREE', 'HASH'].includes(type) ? type : null,
          cardinality: null,
          comment: r.comment ? String(r.comment) : null,
        };
        map.set(name, idx);
      }
      idx.columns.push({
        name: String(r.col ?? ''),
        length: r.sub === null || r.sub === undefined ? null : Number(r.sub),
      });
      if (r.card !== null && r.card !== undefined) idx.cardinality = Number(r.card);
    }
    return [...map.values()];
  }

  async listForeignKeys(database: string, table: string): Promise<ForeignKeyInfo[]> {
    const { rows } = await this.query(
      `SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS col, k.REFERENCED_TABLE_SCHEMA AS rdb, k.REFERENCED_TABLE_NAME AS rtable,
              k.REFERENCED_COLUMN_NAME AS rcol, c.UPDATE_RULE AS upd, c.DELETE_RULE AS del
         FROM information_schema.KEY_COLUMN_USAGE k
         JOIN information_schema.REFERENTIAL_CONSTRAINTS c
           ON c.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND c.TABLE_NAME = k.TABLE_NAME
        WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
        ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
      [database, table],
    );
    const map = new Map<string, ForeignKeyInfo>();
    for (const r of rows) {
      const name = String(r.name);
      let fk = map.get(name);
      if (!fk) {
        fk = {
          name,
          columns: [],
          refDb: String(r.rdb),
          refTable: String(r.rtable),
          refColumns: [],
          onDelete: String(r.del) as FkAction,
          onUpdate: String(r.upd) as FkAction,
        };
        map.set(name, fk);
      }
      fk.columns.push(String(r.col));
      fk.refColumns.push(String(r.rcol));
    }
    return [...map.values()];
  }

  async tableDetail(database: string, table: string): Promise<TableDetail | null> {
    const { rows } = await this.query(
      `SELECT t.TABLE_NAME AS name, t.TABLE_TYPE AS type, t.ENGINE AS engine, t.TABLE_COLLATION AS collation,
              t.TABLE_COMMENT AS comment, t.TABLE_ROWS AS rows_, t.AUTO_INCREMENT AS ai, t.ROW_FORMAT AS rf,
              t.DATA_LENGTH AS dl, t.INDEX_LENGTH AS il, t.DATA_FREE AS df, t.CREATE_TIME AS ct, t.UPDATE_TIME AS ut,
              v.VIEW_DEFINITION AS vd
         FROM information_schema.TABLES t
         LEFT JOIN information_schema.VIEWS v ON v.TABLE_SCHEMA = t.TABLE_SCHEMA AND v.TABLE_NAME = t.TABLE_NAME
        WHERE t.TABLE_SCHEMA = ? AND t.TABLE_NAME = ?`,
      [database, table],
    );
    const r = rows[0];
    if (!r) return null;
    const isView = String(r.type) === 'VIEW';
    const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return {
      name: String(r.name),
      kind: isView ? 'view' : 'table',
      engine: r.engine ? String(r.engine) : null,
      collation: r.collation ? String(r.collation) : null,
      comment: r.comment && !isView ? String(r.comment) : null,
      rows: isView ? null : n(r.rows_),
      autoIncrement: n(r.ai),
      rowFormat: r.rf ? String(r.rf) : null,
      dataLength: n(r.dl),
      indexLength: n(r.il),
      dataFree: n(r.df),
      createTime: r.ct ? String(r.ct) : null,
      updateTime: r.ut ? String(r.ut) : null,
      viewDefinition: r.vd ? String(r.vd) : null,
    };
  }

  async showCreate(database: string, table: string): Promise<string> {
    const { rows } = await this.query(
      `SHOW CREATE TABLE ${quoteMysqlIdent(database)}.${quoteMysqlIdent(table)}`,
    );
    const r = rows[0] ?? {};
    return String(r['Create Table'] ?? r['Create View'] ?? '');
  }

  async listCollations(): Promise<CollationInfo[]> {
    const { rows } = await this.query(
      `SELECT COLLATION_NAME AS c, CHARACTER_SET_NAME AS cs, IS_DEFAULT AS d FROM information_schema.COLLATIONS
        WHERE CHARACTER_SET_NAME IS NOT NULL ORDER BY CHARACTER_SET_NAME, COLLATION_NAME`,
    );
    return rows.map((r) => ({
      collation: String(r.c),
      charset: String(r.cs),
      isDefault: String(r.d) === 'Yes',
    }));
  }

  async forget(): Promise<void> {
    this.currentDb = undefined;
  }

  private async use(database: string) {
    if (database === this.currentDb) return;
    await this.conn.query(`USE ${quoteMysqlIdent(database)}`);
    this.currentDb = database;
  }

  async execute(sql: string, opts: ExecOptions = {}): Promise<ExecResult> {
    try {
      if (opts.database) await this.use(opts.database);
      const [result, fields] = await this.conn.query({
        sql,
        values: opts.params,
        rowsAsArray: true,
        ...(this.timeoutMs > 0 ? { timeout: this.timeoutMs } : {}),
      });
      // CALL renvoie plusieurs jeux de résultats : on garde le premier, comme phpMyAdmin.
      let rows = result as unknown;
      let meta = fields as unknown;
      if (Array.isArray(rows) && Array.isArray(meta) && Array.isArray(meta[0])) {
        rows = (rows as unknown[])[0];
        meta = (meta as unknown[])[0];
      }
      // « USE autre_base » saisi par l'utilisateur : la base courante n'est plus connue.
      if (/^\s*use\s/i.test(sql)) this.currentDb = undefined;
      if (Array.isArray(rows)) {
        const list = rows as unknown[][];
        const max = opts.maxRows ?? Infinity;
        return {
          returnsRows: true,
          fields: ((meta as MysqlField[]) ?? []).map((f) => ({
            name: f.name,
            table: f.orgTable || null,
            column: f.orgName || null,
            schema: f.db || null,
            type: typeName(f.columnType ?? f.type),
          })),
          rows: list.length > max ? list.slice(0, max) : list,
          truncated: list.length > max,
        };
      }
      const header = rows as { affectedRows?: number; insertId?: number };
      return {
        returnsRows: false,
        fields: [],
        rows: [],
        affectedRows: header.affectedRows ?? 0,
        insertId: header.insertId ? header.insertId : null,
      };
    } catch (err) {
      throw wrap(err);
    }
  }

  async *iterate(sql: string, opts: IterateOptions = {}): AsyncGenerator<RowBatch> {
    const size = opts.batchSize ?? 1000;
    try {
      if (opts.database) await this.use(opts.database);
    } catch (err) {
      throw wrap(err);
    }
    // API événementielle de mysql2 : le flux de lignes respecte la contre-pression.
    const core = (this.conn as unknown as { connection: CoreConnection }).connection;
    const query = core.query({ sql, values: opts.params, rowsAsArray: true });
    let fields: RowBatch['fields'] = [];
    query.on('fields', (meta: MysqlField[]) => {
      fields = meta.map((f) => ({
        name: f.name,
        table: f.orgTable || null,
        column: f.orgName || null,
        schema: f.db || null,
        type: typeName(f.columnType ?? f.type),
      }));
    });
    let rows: unknown[][] = [];
    try {
      for await (const row of query.stream({ highWaterMark: size })) {
        rows.push(row as unknown[]);
        if (rows.length >= size) {
          yield { fields, rows };
          rows = [];
        }
      }
    } catch (err) {
      throw wrap(err);
    }
    yield { fields, rows };
  }

  async uniqueKeys(database: string, table: string): Promise<string[][]> {
    const { rows } = await this.query(
      `SELECT s.INDEX_NAME AS idx, s.COLUMN_NAME AS col, c.IS_NULLABLE AS nullable
         FROM information_schema.STATISTICS s
         JOIN information_schema.COLUMNS c
           ON c.TABLE_SCHEMA = s.TABLE_SCHEMA AND c.TABLE_NAME = s.TABLE_NAME AND c.COLUMN_NAME = s.COLUMN_NAME
        WHERE s.TABLE_SCHEMA = ? AND s.TABLE_NAME = ? AND s.NON_UNIQUE = 0
        ORDER BY s.INDEX_NAME = 'PRIMARY' DESC, s.INDEX_NAME, s.SEQ_IN_INDEX`,
      [database, table],
    );
    return groupKeys(
      rows.map((r) => ({ idx: String(r.idx), col: String(r.col), nullable: String(r.nullable) === 'YES' })),
    );
  }

  backendId(): number | null {
    return this.conn.threadId ?? null;
  }

  async close() {
    await this.conn.end().catch(() => this.conn.destroy());
  }
}

export const mysqlDialect: Dialect = {
  engine: 'mysql',
  driver: 'mysql2',
  capabilities: {
    databases: true,
    schemas: false,
    users: true,
    routines: true,
    events: true,
    triggers: true,
    views: true,
    materializedViews: false,
    sequences: false,
    storageEngines: true,
    replication: true,
    processList: true,
    serverVariables: true,
    binaryLog: true,
  },
  quoteIdent: quoteMysqlIdent,
  quoteLiteral: quoteMysqlLiteral,
  qualify: (database, table) => `${quoteMysqlIdent(database)}.${quoteMysqlIdent(table)}`,
  placeholder: () => '?',
  async cancel(params: ConnectionParams, backendId: number) {
    const c = await mysqlDialect.connect({ ...params, database: undefined });
    try {
      await c.query(`KILL QUERY ${Math.floor(backendId)}`);
    } finally {
      await c.close();
    }
  },
  async connect(params: ConnectionParams): Promise<Connection> {
    const mysql: Mysql2 = await import('mysql2/promise');
    try {
      const conn = await mysql.createConnection({
        host: params.socket ? undefined : (params.host ?? '127.0.0.1'),
        port: params.socket ? undefined : (params.port ?? 3306),
        socketPath: params.socket,
        user: params.user,
        password: params.password,
        database: params.database,
        connectTimeout: params.connectTimeoutMs ?? 10_000,
        ssl: params.ssl === true ? {} : params.ssl ? params.ssl : undefined,
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true,
        multipleStatements: false,
        charset: 'utf8mb4',
      });
      return new MysqlConnection(conn, params.queryTimeoutMs ?? 0);
    } catch (err) {
      throw wrap(err);
    }
  },
};
