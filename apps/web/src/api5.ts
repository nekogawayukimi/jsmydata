import type { FieldMeta, CellValue, StatementResult } from '@jsmydata/shared';
import { call, type ActionResult } from './api';

/** Appels de l'API des fonctions avancées (lot 5). */

const enc = encodeURIComponent;
const S = (srv: string) => `/srv/${enc(srv)}`;
const DB = (srv: string, db: string) => `${S(srv)}/db/${enc(db)}`;
const sq = (schema?: string, extra: Record<string, string | undefined> = {}) => {
  const p = new URLSearchParams();
  if (schema) p.set('schema', schema);
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

// ------------------------------------------------------------------ types

export interface RoutineParam {
  mode: 'IN' | 'OUT' | 'INOUT' | 'VARIADIC';
  name: string;
  type: string;
}
export interface RoutineForm {
  name: string;
  kind: 'PROCEDURE' | 'FUNCTION';
  params: RoutineParam[];
  returns?: string;
  body: string;
  definer?: string;
  deterministic?: boolean;
  security?: 'DEFINER' | 'INVOKER';
  dataAccess?: 'CONTAINS SQL' | 'NO SQL' | 'READS SQL DATA' | 'MODIFIES SQL DATA';
  language?: string;
  volatility?: 'VOLATILE' | 'STABLE' | 'IMMUTABLE';
  comment?: string;
}
export interface RoutineInfo {
  id: string;
  name: string;
  kind: string;
  returns: string;
  args: string;
  definer: string;
  security: string;
  comment: string;
  language?: string;
  created?: string | null;
  altered?: string | null;
}
export interface EventForm {
  name: string;
  status: 'ENABLED' | 'DISABLED' | 'SLAVESIDE_DISABLED';
  type: 'ONE TIME' | 'RECURRING';
  executeAt?: string;
  intervalValue?: string;
  intervalField?: string;
  starts?: string;
  ends?: string;
  body: string;
  preserve: boolean;
  definer?: string;
  comment?: string;
}
export interface EventInfo {
  name: string;
  status: string;
  type: string;
  schedule: string;
  definer: string;
  comment: string;
  lastExecuted: string | null;
}
export interface TriggerForm {
  name: string;
  table: string;
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  events: ('INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE')[];
  columns?: string[];
  forEach?: 'ROW' | 'STATEMENT';
  when?: string;
  body: string;
  definer?: string;
}
export interface TriggerInfo {
  name: string;
  table: string;
  timing: string;
  event: string;
  enabled: boolean;
  definer: string;
}
export interface PartitionInfo {
  name: string;
  subpartition: string | null;
  method: string;
  expression: string;
  description: string;
  rows: number | null;
  dataLength: number | null;
  indexLength: number | null;
  comment: string;
}
export interface PartitionsResult {
  supported: boolean;
  partitioned: boolean;
  key: string;
  parts: PartitionInfo[];
}
export interface PartitioningForm {
  method: 'RANGE' | 'LIST' | 'HASH' | 'KEY' | 'RANGE COLUMNS' | 'LIST COLUMNS' | 'LINEAR HASH' | 'LINEAR KEY';
  expression: string;
  count?: number;
  partitions: { name: string; values: string; comment?: string }[];
}
export interface Bookmark {
  id: string;
  label: string;
  db?: string;
  sql: string;
  shared: boolean;
  owner: string;
  mine: boolean;
  createdAt: string;
}
export interface TableRef {
  db: string;
  schema?: string;
  table: string;
}
export interface PrefsResult {
  storage: boolean;
  prefs: Record<string, string | number | boolean | null>;
  twofactor: { allowed: boolean; enabled: boolean };
}
export interface DesignerTable {
  name: string;
  kind: string;
  columns: { name: string; type: string; primaryKey: boolean; nullable: boolean }[];
}
export interface DesignerRelation {
  name: string;
  table: string;
  columns: string[];
  refTable: string;
  refColumns: string[];
  external: boolean;
  onDelete: string;
  onUpdate: string;
}
export interface DesignerResult {
  tables: DesignerTable[];
  relations: DesignerRelation[];
  positions: Record<string, { x: number; y: number; collapsed?: boolean }>;
}
export interface CentralColumn {
  name: string;
  type: string;
  length?: string;
  default?: string | null;
  collation?: string;
  nullable: boolean;
  extra?: string;
  comment?: string;
}
export interface QbeColumn {
  table: string;
  column: string;
  alias?: string;
  show: boolean;
  sort?: '' | 'ASC' | 'DESC';
  sortOrder?: number;
  aggregate?: '' | 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX' | 'GROUP BY';
  criteria: string[];
}
export interface QbeSpec {
  columns: QbeColumn[];
  tables?: string[];
  distinct?: boolean;
  rowOperator?: 'AND' | 'OR';
  limit?: number;
}
export interface TrackingSummary {
  tracked: {
    table: string;
    version: number;
    active: boolean;
    createdAt: string;
    updatedAt: string;
    entries: number;
    exists: boolean;
  }[];
  untracked: string[];
}
export interface TrackingVersion {
  version: number;
  createdAt: string;
  updatedAt: string;
  active: boolean;
  ddl: boolean;
  dml: boolean;
  createSql: string;
  log: { at: string; user: string; kind: 'ddl' | 'dml'; sql: string }[];
}
export interface ColumnTransform {
  transformation: string;
  options: string;
  input?: string;
  comment?: string;
}
export interface DependencyCheck {
  holds: boolean;
  violations: number;
  rows: number;
  distinct: number;
  sql: string;
}
export interface SetupState {
  allowed: boolean;
  file?: string;
  exists?: boolean;
  writable?: boolean;
  defaultConfig?: boolean;
  config?: Record<string, unknown>;
  detected?: { verbose?: string; engine: string; host?: string; port?: number; socket?: string }[];
}
export interface ExecuteResult {
  results: (Omit<StatementResult, 'fields' | 'rows'> & { fields?: FieldMeta[]; rows?: CellValue[][] })[];
}

// ------------------------------------------------------------------ appels

const post = <T>(path: string, body: unknown) => call<T>(path, { method: 'POST', body });

export const lot5 = {
  // routines
  routines: (srv: string, db: string, schema?: string) =>
    call<RoutineInfo[]>(`${DB(srv, db)}/routines${sq(schema)}`),
  routine: (srv: string, db: string, id: string, kind: string, schema?: string) =>
    call<{ create: string; form: RoutineForm }>(`${DB(srv, db)}/routines/detail${sq(schema, { id, kind })}`),
  saveRoutine: (
    srv: string,
    db: string,
    body: { form: RoutineForm; replace?: { id: string; kind: string }; preview?: boolean },
    schema?: string,
  ) => post<ActionResult>(`${DB(srv, db)}/routines${sq(schema)}`, body),
  dropRoutines: (
    srv: string,
    db: string,
    items: { id: string; kind: string }[],
    schema?: string,
    preview?: boolean,
  ) => post<ActionResult>(`${DB(srv, db)}/routines/drop${sq(schema)}`, { items, preview }),
  executeRoutine: (
    srv: string,
    db: string,
    id: string,
    kind: string,
    values: Record<string, string | null>,
    schema?: string,
  ) => post<ExecuteResult>(`${DB(srv, db)}/routines/execute${sq(schema)}`, { id, kind, values }),

  // événements
  events: (srv: string, db: string) =>
    call<{ scheduler: string; events: EventInfo[] }>(`${DB(srv, db)}/events`),
  event: (srv: string, db: string, name: string) =>
    call<{ create: string; form: EventForm }>(`${DB(srv, db)}/events/detail${sq(undefined, { name })}`),
  saveEvent: (srv: string, db: string, body: { form: EventForm; replace?: string; preview?: boolean }) =>
    post<ActionResult>(`${DB(srv, db)}/events`, body),
  dropEvents: (srv: string, db: string, names: string[]) =>
    post<ActionResult>(`${DB(srv, db)}/events/drop`, { names }),
  scheduler: (srv: string, db: string, on: boolean) =>
    post<ActionResult>(`${DB(srv, db)}/events/scheduler`, { on }),

  // déclencheurs
  triggers: (srv: string, db: string, schema?: string, table?: string) =>
    call<{ triggers: TriggerInfo[]; functions?: string[] }>(
      `${DB(srv, db)}/triggers${sq(schema, { table })}`,
    ),
  trigger: (srv: string, db: string, name: string, schema?: string) =>
    call<{ create: string; form: TriggerForm }>(`${DB(srv, db)}/triggers/detail${sq(schema, { name })}`),
  saveTrigger: (
    srv: string,
    db: string,
    body: { form: TriggerForm; replace?: { name: string; table: string }; preview?: boolean },
    schema?: string,
  ) => post<ActionResult>(`${DB(srv, db)}/triggers${sq(schema)}`, body),
  dropTriggers: (srv: string, db: string, items: { name: string; table: string }[], schema?: string) =>
    post<ActionResult>(`${DB(srv, db)}/triggers/drop${sq(schema)}`, { items }),
  toggleTrigger: (srv: string, db: string, name: string, table: string, enabled: boolean, schema?: string) =>
    post<ActionResult>(`${DB(srv, db)}/triggers/toggle${sq(schema)}`, { name, table, enabled }),

  // partitions
  partitions: (srv: string, db: string, table: string, schema?: string) =>
    call<PartitionsResult>(`${DB(srv, db)}/tables/${enc(table)}/partitions${sq(schema)}`),
  partitionAction: (srv: string, db: string, table: string, body: Record<string, unknown>, schema?: string) =>
    post<ActionResult & { result?: { fields: FieldMeta[]; rows: CellValue[][] } }>(
      `${DB(srv, db)}/tables/${enc(table)}/partitions${sq(schema)}`,
      body,
    ),

  // préférences et double authentification
  prefs: (srv: string) => call<PrefsResult>(`${S(srv)}/prefs`),
  savePrefs: (srv: string, prefs: PrefsResult['prefs']) =>
    call<{ prefs: PrefsResult['prefs'] }>(`${S(srv)}/prefs`, { method: 'PUT', body: { prefs } }),
  twofactorSetup: (srv: string) =>
    post<{ secret: string; uri: string; qr: string }>(`${S(srv)}/twofactor/setup`, {}),
  twofactorEnable: (srv: string, code: string) =>
    post<{ enabled: boolean }>(`${S(srv)}/twofactor/enable`, { code }),
  twofactorDisable: (srv: string, code: string) =>
    post<{ enabled: boolean }>(`${S(srv)}/twofactor/disable`, { code }),

  // signets, favoris, récents
  bookmarks: (srv: string, db?: string) => call<Bookmark[]>(`${S(srv)}/bookmarks${sq(undefined, { db })}`),
  saveBookmark: (srv: string, b: { id?: string; label: string; sql: string; db?: string; shared: boolean }) =>
    post<Bookmark>(`${S(srv)}/bookmarks`, b),
  deleteBookmark: (srv: string, id: string) =>
    call<{ ok: boolean }>(`${S(srv)}/bookmarks/${enc(id)}`, { method: 'DELETE' }),
  favorites: (srv: string) =>
    call<{ favorites: TableRef[]; recent: (TableRef & { at: string })[] }>(`${S(srv)}/favorites`),
  toggleFavorite: (srv: string, ref: TableRef, on: boolean) =>
    post<{ favorites: TableRef[] }>(`${S(srv)}/favorites`, { ...ref, on }),
  addRecent: (srv: string, ref: TableRef) => post<{ ok: boolean }>(`${S(srv)}/recent`, ref),

  // concepteur
  designer: (srv: string, db: string, schema?: string) =>
    call<DesignerResult>(`${DB(srv, db)}/designer${sq(schema)}`),
  saveDesigner: (srv: string, db: string, positions: DesignerResult['positions'], schema?: string) =>
    call<{ ok: boolean }>(`${DB(srv, db)}/designer${sq(schema)}`, { method: 'PUT', body: { positions } }),

  // colonnes centrales
  central: (srv: string, db: string, schema?: string) =>
    call<CentralColumn[]>(`${DB(srv, db)}/central${sq(schema)}`),
  saveCentral: (srv: string, db: string, columns: CentralColumn[], schema?: string) =>
    call<CentralColumn[]>(`${DB(srv, db)}/central${sq(schema)}`, { method: 'PUT', body: { columns } }),
  centralFromTables: (srv: string, db: string, tables: string[], columns?: string[], schema?: string) =>
    post<{ added: number; columns: CentralColumn[] }>(`${DB(srv, db)}/central/from-tables${sq(schema)}`, {
      tables,
      columns,
    }),

  // requête par l'exemple
  qbeSql: (srv: string, db: string, spec: QbeSpec, schema?: string) =>
    post<{ sql: string }>(`${DB(srv, db)}/qbe/sql${sq(schema)}`, { spec }),
  searches: (srv: string, db: string, schema?: string) =>
    call<{ name: string; spec: QbeSpec; updatedAt: string }[]>(`${DB(srv, db)}/qbe/searches${sq(schema)}`),
  saveSearch: (srv: string, db: string, name: string, spec: QbeSpec, schema?: string) =>
    post<{ ok: boolean }>(`${DB(srv, db)}/qbe/searches${sq(schema)}`, { name, spec }),
  deleteSearch: (srv: string, db: string, name: string, schema?: string) =>
    call<{ ok: boolean }>(`${DB(srv, db)}/qbe/searches${sq(schema, { name })}`, { method: 'DELETE' }),

  // suivi
  tracking: (srv: string, db: string, schema?: string) =>
    call<TrackingSummary>(`${DB(srv, db)}/tracking${sq(schema)}`),
  versions: (srv: string, db: string, table: string, schema?: string) =>
    call<TrackingVersion[]>(`${DB(srv, db)}/tracking/${enc(table)}${sq(schema)}`),
  trackingAction: (srv: string, db: string, table: string, body: Record<string, unknown>, schema?: string) =>
    post<unknown>(`${DB(srv, db)}/tracking/${enc(table)}${sq(schema)}`, body),
  deleteTracking: (srv: string, db: string, table: string, version?: number, schema?: string) =>
    call<{ ok: boolean }>(
      `${DB(srv, db)}/tracking/${enc(table)}${sq(schema, { version: version === undefined ? undefined : String(version) })}`,
      { method: 'DELETE' },
    ),

  // transformations
  transformations: (srv: string, db: string, table: string, schema?: string) =>
    call<Record<string, ColumnTransform>>(`${DB(srv, db)}/tables/${enc(table)}/transformations${sq(schema)}`),
  saveTransformations: (
    srv: string,
    db: string,
    table: string,
    columns: Record<string, ColumnTransform>,
    schema?: string,
  ) =>
    call<Record<string, ColumnTransform>>(
      `${DB(srv, db)}/tables/${enc(table)}/transformations${sq(schema)}`,
      {
        method: 'PUT',
        body: { columns },
      },
    ),

  // normalisation
  normalize: <T = ActionResult & { notes?: string[] }>(
    srv: string,
    db: string,
    table: string,
    body: Record<string, unknown>,
    schema?: string,
  ) => post<T>(`${DB(srv, db)}/tables/${enc(table)}/normalize${sq(schema)}`, body),

  // assistant de configuration
  setup: () => call<SetupState>('/setup'),
  setupPreview: (config: Record<string, unknown>, format: 'json' | 'yaml') =>
    post<{ text: string; masked: string }>('/setup/preview', { config, format }),
  setupSave: (config: Record<string, unknown>) =>
    post<{ file: string; saved: boolean }>('/setup/save', { config }),
};
