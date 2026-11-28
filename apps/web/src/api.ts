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

async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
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
  logout: (server?: string) =>
    call<MeResponse>('/auth/logout', { method: 'POST', body: server ? { server } : {} }),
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
