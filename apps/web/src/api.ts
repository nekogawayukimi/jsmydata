import {
  API_PREFIX,
  CSRF_HEADER,
  type ApiErrorBody,
  type CollationInfo,
  type ColumnDef,
  type ColumnInfo,
  type ColumnPosition,
  type CreateTableRequest,
  type DatabaseInfo,
  type ForeignKeyInfo,
  type IndexInfo,
  type IndexKind,
  type StructureResponse,
  type TableDetail,
  type DbSearchRequest,
  type DbSearchResponse,
  type DeleteRowsRequest,
  type InsertRowsRequest,
  type MutationResponse,
  type SortSpec,
  type SqlRequest,
  type SqlResponse,
  type StatementResult,
  type TableSearchRequest,
  type UpdateRowRequest,
  type LoginRequest,
  type MeResponse,
  type SchemaInfo,
  type ServerInfo,
  type ServersResponse,
  type TableInfo,
  type ExportRequest,
  type ExportStart,
  type ImportOptions,
  type JobStatus,
} from '@jsmydata/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
    this.name = 'ApiError';
  }
}

let csrfToken = '';
export function setCsrfToken(token: string) {
  csrfToken = token;
}

export async function call<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
  retried = false,
): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers[CSRF_HEADER] = csrfToken;
  const res = await fetch(API_PREFIX + path, {
    method,
    headers,
    credentials: 'same-origin',
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const body = (data as ApiErrorBody | undefined) ?? {
      code: 'HTTP_' + res.status,
      message: res.statusText,
    };
    // Jeton périmé (session expirée, serveur redémarré, déconnexion dans un autre onglet) :
    // nouveau jeton pour la session courante, puis une seule nouvelle tentative.
    if (res.status === 403 && body.code === 'CSRF' && !retried && method !== 'GET') {
      const me = await call<MeResponse>('/auth/me', {}, true);
      setCsrfToken(me.csrfToken);
      return call<T>(path, init, true);
    }
    throw new ApiError(res.status, body);
  }
  return data as T;
}

const enc = encodeURIComponent;
const schemaQuery = (schema?: string) => (schema ? `?schema=${enc(schema)}` : '');

export const api = {
  servers: () => call<ServersResponse>('/servers'),
  me: async () => {
    const me = await call<MeResponse>('/auth/me');
    setCsrfToken(me.csrfToken);
    return me;
  },
  login: async (req: LoginRequest) => {
    const me = await call<MeResponse>('/auth/login', { method: 'POST', body: req });
    setCsrfToken(me.csrfToken);
    return me;
  },
  logout: async (server?: string) => {
    const me = await call<MeResponse>('/auth/logout', { method: 'POST', body: server ? { server } : {} });
    // Session détruite : le prochain envoi (connexion) demandera un nouveau jeton.
    if (!server) setCsrfToken(me.csrfToken);
    return me;
  },
  info: (srv: string) => call<ServerInfo>(`/srv/${enc(srv)}/info`),
  databases: (srv: string) =>
    call<{ databases: DatabaseInfo[] }>(`/srv/${enc(srv)}/databases`).then((r) => r.databases),
  schemas: (srv: string, db: string) =>
    call<{ schemas: SchemaInfo[] }>(`/srv/${enc(srv)}/db/${enc(db)}/schemas`).then((r) => r.schemas),
  tables: (srv: string, db: string, schema?: string) =>
    call<{ tables: TableInfo[] }>(`/srv/${enc(srv)}/db/${enc(db)}/tables${schemaQuery(schema)}`).then(
      (r) => r.tables,
    ),
  columns: (srv: string, db: string, table: string, schema?: string) =>
    api.tableMeta(srv, db, table, schema).then((r) => r.columns),
  tableMeta: (srv: string, db: string, table: string, schema?: string) =>
    call<{ columns: ColumnInfo[]; uniqueKeys: string[][] }>(
      `/srv/${enc(srv)}/db/${enc(db)}/tables/${enc(table)}/columns${schemaQuery(schema)}`,
    ),

  sql: (srv: string, req: SqlRequest) =>
    call<SqlResponse>(`/srv/${enc(srv)}/sql`, { method: 'POST', body: req }),
  cancel: (srv: string) =>
    call<{ cancelled: boolean }>(`/srv/${enc(srv)}/sql/cancel`, { method: 'POST', body: {} }),

  browse: (
    srv: string,
    db: string,
    table: string,
    opts: { schema?: string; offset: number; count: number; sort: SortSpec[]; showAll?: boolean },
  ) => {
    const q = new URLSearchParams();
    if (opts.schema) q.set('schema', opts.schema);
    q.set('offset', String(opts.offset));
    q.set('count', String(opts.count));
    if (opts.showAll) q.set('showAll', '1');
    for (const s of opts.sort) q.append('sort', `${s.dir}:${s.column}`);
    return call<StatementResult>(`/srv/${enc(srv)}/db/${enc(db)}/tables/${enc(table)}/rows?${q}`);
  },

  insertRows: (srv: string, db: string, table: string, schema: string | undefined, body: InsertRowsRequest) =>
    call<MutationResponse>(`/srv/${enc(srv)}/db/${enc(db)}/tables/${enc(table)}/rows${schemaQuery(schema)}`, {
      method: 'POST',
      body,
    }),
  updateRow: (srv: string, db: string, table: string, schema: string | undefined, body: UpdateRowRequest) =>
    call<MutationResponse>(`/srv/${enc(srv)}/db/${enc(db)}/tables/${enc(table)}/rows${schemaQuery(schema)}`, {
      method: 'PATCH',
      body,
    }),
  deleteRows: (srv: string, db: string, table: string, schema: string | undefined, body: DeleteRowsRequest) =>
    call<MutationResponse>(`/srv/${enc(srv)}/db/${enc(db)}/tables/${enc(table)}/rows${schemaQuery(schema)}`, {
      method: 'DELETE',
      body,
    }),

  searchTable: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    body: TableSearchRequest,
  ) =>
    call<StatementResult>(
      `/srv/${enc(srv)}/db/${enc(db)}/tables/${enc(table)}/search${schemaQuery(schema)}`,
      {
        method: 'POST',
        body,
      },
    ),
  searchDb: (srv: string, db: string, schema: string | undefined, body: DbSearchRequest) =>
    call<DbSearchResponse>(`/srv/${enc(srv)}/db/${enc(db)}/search${schemaQuery(schema)}`, {
      method: 'POST',
      body,
    }),
};

/** Rapport d'une opération de maintenance (CHECK, ANALYZE, integrity_check…). */
export interface MaintenanceReport {
  sql: string;
  fields: string[];
  rows: unknown[][];
}
export type StructureResult = StructureResponse & { reports?: MaintenanceReport[] };

export interface TableStructure {
  detail: TableDetail;
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
}

const tbl = (srv: string, db: string, table: string, schema?: string, sub = '') =>
  `/srv/${enc(srv)}/db/${enc(db)}/tables/${enc(table)}${sub}${schemaQuery(schema)}`;
const dbPath = (srv: string, db: string, sub: string, schema?: string) =>
  `/srv/${enc(srv)}/db/${enc(db)}${sub}${schemaQuery(schema)}`;

/** Opérations de structure : preview = true renvoie le SQL sans l'exécuter. */
export const ddl = {
  collations: (srv: string) =>
    call<{ collations: CollationInfo[] }>(`/srv/${enc(srv)}/collations`).then((r) => r.collations),
  createDatabase: (
    srv: string,
    body: { name: string; collation?: string; template?: string; preview?: boolean },
  ) => call<StructureResult>(`/srv/${enc(srv)}/databases`, { method: 'POST', body }),
  dropDatabases: (srv: string, names: string[], preview?: boolean) =>
    call<StructureResult>(`/srv/${enc(srv)}/databases`, { method: 'DELETE', body: { names, preview } }),
  databaseOperation: (srv: string, db: string, body: Record<string, unknown>) =>
    call<StructureResult>(dbPath(srv, db, '/operations'), { method: 'POST', body }),
  createSchema: (srv: string, db: string, name: string, preview?: boolean) =>
    call<StructureResult>(dbPath(srv, db, '/schemas'), { method: 'POST', body: { name, preview } }),
  dropSchema: (srv: string, db: string, name: string, cascade: boolean, preview?: boolean) =>
    call<StructureResult>(dbPath(srv, db, '/schemas'), {
      method: 'DELETE',
      body: { name, cascade, preview },
    }),
  createTable: (
    srv: string,
    db: string,
    schema: string | undefined,
    body: CreateTableRequest & { preview?: boolean },
  ) => call<StructureResult>(dbPath(srv, db, '/tables', schema), { method: 'POST', body }),
  bulk: (
    srv: string,
    db: string,
    schema: string | undefined,
    action: string,
    tables: string[],
    preview?: boolean,
  ) =>
    call<StructureResult>(dbPath(srv, db, '/tables/bulk', schema), {
      method: 'POST',
      body: { action, tables, preview },
    }),
  createView: (srv: string, db: string, schema: string | undefined, body: Record<string, unknown>) =>
    call<StructureResult>(dbPath(srv, db, '/views', schema), { method: 'POST', body }),

  structure: (srv: string, db: string, table: string, schema?: string) =>
    call<TableStructure>(tbl(srv, db, table, schema, '/structure')),
  showCreate: (srv: string, db: string, table: string, schema?: string) =>
    call<{ sql: string }>(tbl(srv, db, table, schema, '/create')).then((r) => r.sql),
  addColumns: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    columns: ColumnDef[],
    position: ColumnPosition,
    preview?: boolean,
  ) =>
    call<StructureResult>(tbl(srv, db, table, schema, '/columns'), {
      method: 'POST',
      body: { columns, position, preview },
    }),
  changeColumns: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    changes: { oldName: string; def: ColumnDef }[],
    preview?: boolean,
  ) =>
    call<StructureResult>(tbl(srv, db, table, schema, '/columns'), {
      method: 'PATCH',
      body: { changes, preview },
    }),
  dropColumns: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    names: string[],
    preview?: boolean,
  ) =>
    call<StructureResult>(tbl(srv, db, table, schema, '/columns'), {
      method: 'DELETE',
      body: { names, preview },
    }),
  orderColumns: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    order: string[],
    preview?: boolean,
  ) =>
    call<StructureResult>(tbl(srv, db, table, schema, '/columns/order'), {
      method: 'POST',
      body: { order, preview },
    }),
  createIndex: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    body: {
      kind: IndexKind;
      name?: string;
      columns: { name: string; length?: number | null }[];
      method?: string;
      preview?: boolean;
    },
  ) => call<StructureResult>(tbl(srv, db, table, schema, '/indexes'), { method: 'POST', body }),
  dropIndex: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    name: string,
    preview?: boolean,
  ) =>
    call<StructureResult>(tbl(srv, db, table, schema, '/indexes'), {
      method: 'DELETE',
      body: { name, preview },
    }),
  renameIndex: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    name: string,
    newName: string,
    preview?: boolean,
  ) =>
    call<StructureResult>(tbl(srv, db, table, schema, '/indexes'), {
      method: 'PATCH',
      body: { name, newName, preview },
    }),
  addForeignKey: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    body: Record<string, unknown>,
  ) => call<StructureResult>(tbl(srv, db, table, schema, '/foreign-keys'), { method: 'POST', body }),
  dropForeignKey: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    name: string,
    preview?: boolean,
  ) =>
    call<StructureResult>(tbl(srv, db, table, schema, '/foreign-keys'), {
      method: 'DELETE',
      body: { name, preview },
    }),
  tableOperation: (
    srv: string,
    db: string,
    table: string,
    schema: string | undefined,
    body: Record<string, unknown>,
  ) => call<StructureResult>(tbl(srv, db, table, schema, '/operations'), { method: 'POST', body }),
};

export type { ColumnInfo };

// ------------------------------------------------------------------ Import / export (lot 3)

export interface TransferInfo {
  saveDir: boolean;
  uploadDir: boolean;
  uploadFiles: string[];
  maxUploadMb: number;
}

export type ExportResult =
  | { kind: 'download'; start: ExportStart }
  | { kind: 'text'; text: string; filename: string }
  | { kind: 'server'; path: string; bytes: number };

export const transfer = {
  info: (srv: string) => call<TransferInfo>(`/srv/${enc(srv)}/transfer/info`),
  export: async (srv: string, body: ExportRequest & { lang?: string }): Promise<ExportResult> => {
    const r = await call<ExportStart & { text?: string; path?: string; bytes?: number }>(
      `/srv/${enc(srv)}/export`,
      {
        method: 'POST',
        body,
      },
    );
    if (typeof r.text === 'string') return { kind: 'text', text: r.text, filename: r.filename };
    if (typeof r.path === 'string') return { kind: 'server', path: r.path, bytes: r.bytes ?? 0 };
    return { kind: 'download', start: r };
  },
  /** Fichier du dossier serveur (UploadDir). */
  importServerFile: (srv: string, opts: ImportOptions) =>
    call<JobStatus>(`/srv/${enc(srv)}/import`, { method: 'POST', body: opts }),
  /**
   * Téléversement avec progression (XMLHttpRequest : fetch ne donne pas l'avancement de l'envoi).
   * Renvoie la tâche d'import créée.
   */
  upload: (
    srv: string,
    opts: ImportOptions,
    file: File,
    onProgress: (sent: number, total: number) => void,
    signal?: AbortSignal,
  ) =>
    new Promise<JobStatus>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_PREFIX}/srv/${enc(srv)}/import`);
      xhr.setRequestHeader(CSRF_HEADER, csrfToken);
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.upload.onprogress = (e) => onProgress(e.loaded, e.total || file.size);
      xhr.onload = () => {
        let data: unknown;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = { code: `HTTP_${xhr.status}`, message: xhr.statusText };
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data as JobStatus);
        else reject(new ApiError(xhr.status, data as ApiErrorBody));
      };
      xhr.onerror = () =>
        reject(new ApiError(0, { code: 'NETWORK', message: 'Erreur réseau pendant le téléversement.' }));
      xhr.onabort = () => reject(new ApiError(0, { code: 'ABORTED', message: 'Téléversement annulé.' }));
      signal?.addEventListener('abort', () => xhr.abort());
      const form = new FormData();
      form.append('options', JSON.stringify(opts));
      form.append('file', file, file.name);
      xhr.send(form);
    }),
  job: (srv: string, id: string) => call<JobStatus>(`/srv/${enc(srv)}/jobs/${enc(id)}`),
  cancel: (srv: string, id: string) =>
    call<JobStatus>(`/srv/${enc(srv)}/jobs/${enc(id)}`, { method: 'DELETE' }),
  /** Progression en temps réel (SSE) ; renvoie la fonction de fermeture. */
  watch: (srv: string, id: string, onStatus: (s: JobStatus) => void): (() => void) => {
    let closed = false;
    let finished = false;
    const es = new EventSource(`${API_PREFIX}/srv/${enc(srv)}/jobs/${enc(id)}/events`, {
      withCredentials: true,
    });
    es.onmessage = (e) => {
      const s = JSON.parse(e.data as string) as JobStatus;
      onStatus(s);
      if (s.state !== 'running') {
        finished = true;
        es.close();
      }
    };
    es.onerror = () => {
      es.close();
      if (finished) return;
      // Flux coupé (proxy, veille) : on interroge l'état jusqu'à la fin de la tâche.
      const poll = async () => {
        if (closed) return;
        const s = await transfer.job(srv, id).catch(() => null);
        if (!s || closed) return;
        onStatus(s);
        if (s.state === 'running') setTimeout(() => void poll(), 1000);
      };
      void poll();
    };
    return () => {
      closed = true;
      es.close();
    };
  },
};

// ------------------------------------------------------------------ Administration (lot 4)

export interface ActionResult {
  sql: string[];
  executed: boolean;
}

export interface ProcessListResult {
  columns: string[];
  rows: Record<string, unknown>[];
  idColumn: string;
  queryColumn: string;
}

export interface AdminVariable {
  name: string;
  value: string | null;
  session: string | null;
  editable: boolean;
  unit?: string;
  category?: string;
  description?: string;
  context?: string;
  choices?: string[];
  min?: string;
  max?: string;
  source?: string;
  pendingRestart?: boolean;
  persistent?: boolean;
  needsVacuum?: boolean;
}

export interface AdvisorRule {
  id: string;
  triggered: boolean;
  value: string;
}

export interface CharsetsResult {
  charsets: {
    name: string;
    description: string;
    defaultCollation: string;
    maxlen: number;
    isDefault?: boolean;
  }[];
  collations: { name: string; charset: string; isDefault: boolean; provider?: string; locale?: string }[];
}

export interface QueryStats {
  total: number;
  uptime: number;
  commands: { name: string; count: number }[];
  top: Record<string, unknown>[];
}

export interface MysqlGrant {
  level: 'global' | 'database' | 'table' | 'routine';
  db: string;
  table: string;
  routineType?: 'PROCEDURE' | 'FUNCTION';
  privileges: string[];
  columns: Record<string, string[]>;
  grantOption: boolean;
}

export interface MysqlAccount {
  user: string;
  host: string;
  plugin: string;
  hasPassword: boolean;
  locked: boolean;
  expired: boolean;
  isRole: boolean;
  global: string[];
  grantOption: boolean;
  grants: MysqlGrant[];
  roles: { name: string; host: string | null; admin: boolean }[];
}

export interface MysqlCatalog {
  levels: Record<
    'global' | 'database' | 'table' | 'routine',
    { data: string[]; structure: string[]; admin: string[] }
  >;
  dynamic: string[];
  columns: string[];
}

export interface MysqlAccountDetail {
  user: string;
  host: string;
  grants: MysqlGrant[];
  roles: { name: string; host: string | null; admin: boolean }[];
  defaultRoles: string[];
  sql: string[];
  plugin: string;
  locked: boolean;
  expired: boolean;
  limits: { maxQueries: number; maxUpdates: number; maxConnections: number; maxUserConnections: number };
  ssl: { type: 'NONE' | 'SSL' | 'X509' | 'SPECIFIED'; cipher: string; issuer: string; subject: string };
}

export interface PgRole {
  name: string;
  builtin: boolean;
  login: boolean;
  superuser: boolean;
  createdb: boolean;
  createrole: boolean;
  inherit: boolean;
  replication: boolean;
  bypassrls: boolean;
  connectionLimit: number;
  validUntil: string | null;
  memberOf: string[];
  members: string[];
  comment: string;
}

export interface PgAcl {
  object: string;
  schema?: string;
  column?: string;
  kind?: string;
  grantee: string;
  privilege: string;
  grantable: boolean;
}

export interface PgPrivileges {
  databases: PgAcl[];
  schemas: PgAcl[];
  tables: PgAcl[];
  columns: PgAcl[];
  owner: string | null;
}

export interface PgRls {
  enabled: boolean;
  forced: boolean;
  policies: {
    name: string;
    permissive: boolean;
    roles: string[];
    command: string;
    using: string | null;
    check: string | null;
  }[];
}

export type UsersResult =
  | { engine: 'mysql'; accounts: MysqlAccount[]; plugins: string[]; catalog: MysqlCatalog }
  | { engine: 'postgres'; roles: PgRole[]; catalog: Record<string, string[]> };

export type PrivilegesResult =
  | {
      engine: 'mysql';
      holders: {
        user: string;
        host: string;
        isRole: boolean;
        level: MysqlGrant['level'];
        target: string;
        privileges: string[];
        columns: Record<string, string[]>;
        grantOption: boolean;
      }[];
    }
  | { engine: 'postgres'; privileges: PgPrivileges; rls: PgRls | null; roles: string[] };

const A = (srv: string) => `/srv/${enc(srv)}/admin`;
const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const admin = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  status: (srv: string, db?: string) => call<any>(`${A(srv)}/status${qs({ db })}`),
  sample: (srv: string) => call<{ t: number; values: Record<string, number> }>(`${A(srv)}/status/sample`),
  statusVariables: (srv: string) => call<Record<string, string>>(`${A(srv)}/status/variables`),
  queries: (srv: string) => call<QueryStats>(`${A(srv)}/status/queries`),
  advisor: (srv: string) => call<AdvisorRule[]>(`${A(srv)}/advisor`),
  processes: (srv: string) => call<ProcessListResult>(`${A(srv)}/processes`),
  kill: (srv: string, id: number | string, mode: 'query' | 'connection') =>
    call<{ ok: boolean }>(`${A(srv)}/processes/${enc(String(id))}/kill`, { method: 'POST', body: { mode } }),
  variables: (srv: string, db?: string) => call<AdminVariable[]>(`${A(srv)}/variables${qs({ db })}`),
  setVariable: (
    srv: string,
    name: string,
    value: string,
    scope: 'global' | 'session' | 'persist' | 'reset',
    db?: string,
  ) =>
    call<{ ok: boolean }>(`${A(srv)}/variables/${enc(name)}${qs({ db })}`, {
      method: 'PUT',
      body: { value, scope },
    }),
  charsets: (srv: string) => call<CharsetsResult>(`${A(srv)}/charsets`),
  engines: (srv: string) =>
    call<
      {
        name: string;
        support: string;
        comment: string;
        transactions: string;
        xa: string;
        savepoints: string;
      }[]
    >(`${A(srv)}/engines`),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  engine: (srv: string, name: string) => call<any>(`${A(srv)}/engines/${enc(name)}`),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  plugins: (srv: string, db?: string) => call<any>(`${A(srv)}/plugins${qs({ db })}`),
  extension: (
    srv: string,
    body: {
      db: string;
      name: string;
      action: 'create' | 'drop' | 'update';
      schema?: string;
      cascade?: boolean;
    },
  ) => call<ActionResult>(`${A(srv)}/extensions`, { method: 'POST', body }),
  maintenance: (srv: string, body: Record<string, unknown>) =>
    call<{ sql: string; rows: Record<string, unknown>[] }>(`${A(srv)}/maintenance`, { method: 'POST', body }),
  binlog: (srv: string, o: { log?: string; offset?: number; limit?: number }) =>
    call<{
      logs: { name: string; size: number }[];
      log: string | null;
      offset: number;
      limit: number;
      events: Record<string, unknown>[];
    }>(`${A(srv)}/binlog${qs(o)}`),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  replication: (srv: string, db?: string) => call<any>(`${A(srv)}/replication${qs({ db })}`),
  replicationAction: (
    srv: string,
    body: {
      action: 'start' | 'stop' | 'reset' | 'skip';
      thread?: 'io' | 'sql' | 'both';
      channel?: string;
      count?: number;
    },
  ) => call<{ ok: boolean }>(`${A(srv)}/replication/action`, { method: 'POST', body }),
  configureReplica: (srv: string, body: Record<string, unknown>) =>
    call<ActionResult>(`${A(srv)}/replication/replica`, { method: 'POST', body }),
  primaryConfig: (
    srv: string,
    body: { serverId: number; mode: 'all' | 'only' | 'except'; databases: string[] },
  ) => call<{ config: string }>(`${A(srv)}/replication/primary-config`, { method: 'POST', body }),
  publication: (srv: string, body: Record<string, unknown>) =>
    call<ActionResult>(`${A(srv)}/replication/publications`, { method: 'POST', body }),
  subscription: (srv: string, body: Record<string, unknown>) =>
    call<ActionResult>(`${A(srv)}/replication/subscriptions`, { method: 'POST', body }),
  users: (srv: string) => call<UsersResult>(`${A(srv)}/users`),
  mysqlAccount: (srv: string, user: string, host: string) =>
    call<MysqlAccountDetail>(`${A(srv)}/users/detail${qs({ user, host })}`),
  pgRole: (srv: string, role: string, db?: string) =>
    call<{ role: PgRole; database: string; privileges: PgPrivileges }>(
      `${A(srv)}/users/detail${qs({ role, db })}`,
    ),
  createUser: (srv: string, body: Record<string, unknown>) =>
    call<ActionResult>(`${A(srv)}/users`, { method: 'POST', body }),
  alterUser: (srv: string, body: Record<string, unknown>) =>
    call<ActionResult>(`${A(srv)}/users`, { method: 'PATCH', body }),
  dropUsers: (srv: string, body: Record<string, unknown>) =>
    call<ActionResult>(`${A(srv)}/users`, { method: 'DELETE', body }),
  setPrivileges: (srv: string, body: Record<string, unknown>) =>
    call<ActionResult>(`${A(srv)}/users/privileges`, { method: 'POST', body }),
  exportGrants: (srv: string, accounts: { user: string; host: string }[]) =>
    call<{ text: string }>(`${A(srv)}/users/export`, { method: 'POST', body: { accounts } }),
  flush: (srv: string) => call<ActionResult>(`${A(srv)}/users/flush`, { method: 'POST', body: {} }),
  privileges: (srv: string, db: string, o: { table?: string; schema?: string }) =>
    call<PrivilegesResult>(`/srv/${enc(srv)}/db/${enc(db)}/privileges${qs(o)}`),
  rls: (srv: string, db: string, table: string, body: Record<string, unknown>) =>
    call<ActionResult>(`/srv/${enc(srv)}/db/${enc(db)}/table/${enc(table)}/rls`, { method: 'POST', body }),
};
