import type { Capabilities, Engine } from '@jsmydata/shared';
import type { Messages } from './i18n/fr';

/** Construction des URL : /server/:srv/db/:db/table/:table/:tab, schéma PostgreSQL en paramètre ?schema=. */
const e = encodeURIComponent;
const withSchema = (path: string, schema?: string) => (schema ? `${path}?schema=${e(schema)}` : path);

export const paths = {
  login: (server?: string, expired = false) => {
    const q = new URLSearchParams();
    if (server) q.set('server', server);
    if (expired) q.set('expired', '1');
    const s = q.toString();
    return s ? `/login?${s}` : '/login';
  },
  server: (srv: string, tab?: ServerTab) => (tab ? `/server/${e(srv)}/${tab}` : `/server/${e(srv)}`),
  database: (srv: string, db: string, tab: DatabaseTab = 'structure', schema?: string) =>
    withSchema(`/server/${e(srv)}/db/${e(db)}/${tab}`, schema),
  table: (srv: string, db: string, table: string, tab: TableTab = 'structure', schema?: string) =>
    withSchema(`/server/${e(srv)}/db/${e(db)}/table/${e(table)}/${tab}`, schema),
};

type TabKey = keyof Messages['tabs'];

export interface TabDef<K extends string> {
  key: K;
  label: TabKey;
  /** Lot de livraison ; 0 = disponible dès maintenant. */
  lot: number;
  /** Onglet masqué si le moteur ne le supporte pas. */
  requires?: keyof Capabilities;
  /** Libellé propre à un moteur (Rôles pour PostgreSQL, PRAGMA pour SQLite). */
  engineLabels?: Partial<Record<Engine, TabKey>>;
}

export const tabLabel = <K extends string>(tab: TabDef<K>, engine: Engine | undefined): TabKey =>
  (engine && tab.engineLabels?.[engine]) || tab.label;

export type ServerTab =
  | 'databases'
  | 'sql'
  | 'status'
  | 'users'
  | 'export'
  | 'import'
  | 'settings'
  | 'replication'
  | 'variables'
  | 'charsets'
  | 'engines'
  | 'plugins'
  | 'binlog';

export type DatabaseTab =
  | 'structure'
  | 'sql'
  | 'search'
  | 'query'
  | 'export'
  | 'import'
  | 'operations'
  | 'privileges'
  | 'routines'
  | 'events'
  | 'triggers'
  | 'tracking'
  | 'designer'
  | 'central';

export type TableTab =
  | 'browse'
  | 'structure'
  | 'sql'
  | 'search'
  | 'insert'
  | 'export'
  | 'import'
  | 'privileges'
  | 'operations'
  | 'tracking'
  | 'triggers';

/** Mêmes onglets, dans le même ordre, que phpMyAdmin 5.2. */
export const SERVER_TABS: TabDef<ServerTab>[] = [
  { key: 'databases', label: 'databases', lot: 0 },
  { key: 'sql', label: 'sql', lot: 0 },
  { key: 'status', label: 'status', lot: 0 },
  { key: 'users', label: 'users', lot: 0, requires: 'users', engineLabels: { postgres: 'roles' } },
  { key: 'export', label: 'export', lot: 0 },
  { key: 'import', label: 'import', lot: 0 },
  { key: 'settings', label: 'settings', lot: 0 },
  { key: 'replication', label: 'replication', lot: 0, requires: 'replication' },
  {
    key: 'variables',
    label: 'variables',
    lot: 0,
    requires: 'serverVariables',
    engineLabels: { sqlite: 'pragma' },
  },
  { key: 'charsets', label: 'charsets', lot: 0 },
  { key: 'engines', label: 'engines', lot: 0, requires: 'storageEngines' },
  { key: 'plugins', label: 'plugins', lot: 0 },
  { key: 'binlog', label: 'binlog', lot: 0, requires: 'binaryLog' },
];

export const DATABASE_TABS: TabDef<DatabaseTab>[] = [
  { key: 'structure', label: 'structure', lot: 0 },
  { key: 'sql', label: 'sql', lot: 0 },
  { key: 'search', label: 'search', lot: 0 },
  { key: 'query', label: 'query', lot: 0 },
  { key: 'export', label: 'export', lot: 0 },
  { key: 'import', label: 'import', lot: 0 },
  { key: 'operations', label: 'operations', lot: 0 },
  { key: 'privileges', label: 'privileges', lot: 0, requires: 'users' },
  { key: 'routines', label: 'routines', lot: 0, requires: 'routines' },
  { key: 'events', label: 'events', lot: 0, requires: 'events' },
  { key: 'triggers', label: 'triggers', lot: 0, requires: 'triggers' },
  { key: 'tracking', label: 'tracking', lot: 0 },
  { key: 'designer', label: 'designer', lot: 0 },
  { key: 'central', label: 'central', lot: 0 },
];

export const TABLE_TABS: TabDef<TableTab>[] = [
  { key: 'browse', label: 'browse', lot: 0 },
  { key: 'structure', label: 'structure', lot: 0 },
  { key: 'sql', label: 'sql', lot: 0 },
  { key: 'search', label: 'search', lot: 0 },
  { key: 'insert', label: 'insert', lot: 0 },
  { key: 'export', label: 'export', lot: 0 },
  { key: 'import', label: 'import', lot: 0 },
  { key: 'privileges', label: 'privileges', lot: 0, requires: 'users' },
  { key: 'operations', label: 'operations', lot: 0 },
  { key: 'tracking', label: 'tracking', lot: 0 },
  { key: 'triggers', label: 'triggers', lot: 0, requires: 'triggers' },
];

export function visibleTabs<K extends string>(
  tabs: TabDef<K>[],
  caps: Capabilities | undefined,
): TabDef<K>[] {
  return tabs.filter((t) => !t.requires || !caps || caps[t.requires]);
}
