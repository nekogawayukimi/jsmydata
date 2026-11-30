import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Stockage de configuration (équivalent de la « pmadb » de phpMyAdmin) : signets, favoris,
 * tables récentes, préférences, double authentification, coordonnées du concepteur,
 * colonnes centrales, suivi, recherches enregistrées et transformations.
 *
 * phpMyAdmin range ces données dans des tables du serveur ; JsMyData les garde dans un fichier
 * JSON local (droits 600), ce qui fonctionne aussi pour PostgreSQL et SQLite et ne demande
 * ni droits ni « utilisateur de contrôle » sur le SGBD.
 */

export interface Bookmark {
  id: string;
  label: string;
  db?: string;
  sql: string;
  /** Visible par tous les utilisateurs du serveur. */
  shared: boolean;
  owner: string;
  createdAt: string;
}

export interface TableRef {
  db: string;
  schema?: string;
  table: string;
}

export interface TwoFactor {
  secret: string;
  enabled: boolean;
  createdAt: string;
}

export interface TrackingEntry {
  at: string;
  user: string;
  kind: 'ddl' | 'dml';
  sql: string;
}

export interface TrackingVersion {
  version: number;
  createdAt: string;
  updatedAt: string;
  active: boolean;
  /** Instructions suivies : DDL, DML ou les deux. */
  ddl: boolean;
  dml: boolean;
  /** Structure de la table au moment de la création de la version. */
  createSql: string;
  log: TrackingEntry[];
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

export interface ColumnTransform {
  /** Transformation d'affichage (navigateur) : link, image, dateformat, substring, sql, json… */
  transformation: string;
  options: string;
  /** Transformation de saisie (formulaire Insérer) : textarea, json, date… */
  input?: string;
  comment?: string;
}

export interface SavedSearch {
  name: string;
  spec: unknown;
  owner: string;
  updatedAt: string;
}

export interface DesignerPage {
  tables: Record<string, { x: number; y: number; collapsed?: boolean }>;
  updatedAt: string;
}

interface UserData {
  prefs: Record<string, unknown>;
  favorites: TableRef[];
  recent: (TableRef & { at: string })[];
  twofactor?: TwoFactor;
}

interface DbData {
  designer?: DesignerPage;
  central?: CentralColumn[];
  tracking?: Record<string, TrackingVersion[]>;
  searches?: SavedSearch[];
  columns?: Record<string, Record<string, ColumnTransform>>;
}

interface StorageFile {
  version: 1;
  users: Record<string, UserData>;
  /** Signets par serveur. */
  bookmarks: Record<string, Bookmark[]>;
  dbs: Record<string, DbData>;
}

const empty = (): StorageFile => ({ version: 1, users: {}, bookmarks: {}, dbs: {} });

/** Taille maximale du journal d'une version de suivi (les entrées les plus anciennes sont retirées). */
const MAX_TRACKING_LOG = 5000;
const MAX_RECENT = 10;
const MAX_FAVORITES = 50;

export function defaultStorageFile(): string {
  return join(homedir(), '.jsmydata', 'storage.json');
}

export class ConfigStorage {
  private data: StorageFile;
  private timer: NodeJS.Timeout | null = null;

  /** file = null : stockage en mémoire seulement (tests). */
  constructor(readonly file: string | null = defaultStorageFile()) {
    this.data = empty();
    if (file && existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<StorageFile>;
        this.data = { ...empty(), ...parsed, version: 1 };
      } catch {
        // Fichier illisible : on le conserve de côté plutôt que de l'écraser.
        renameSync(file, `${file}.corrompu-${Date.now()}`);
      }
    }
  }

  // ---------------------------------------------------------------- persistance

  private touch() {
    if (!this.file) return;
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 200);
    this.timer.unref();
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.file);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      /* Windows */
    }
  }

  private user(owner: string): UserData {
    return (this.data.users[owner] ??= { prefs: {}, favorites: [], recent: [] });
  }

  private db(key: string): DbData {
    return (this.data.dbs[key] ??= {});
  }

  /** Clé d'une base : serveur, base et schéma PostgreSQL. */
  static dbKey(server: string, db: string, schema?: string) {
    return [server, db, schema ?? ''].join('\u0000');
  }

  // ---------------------------------------------------------------- préférences

  getPrefs(owner: string): Record<string, unknown> {
    return { ...this.user(owner).prefs };
  }

  setPrefs(owner: string, prefs: Record<string, unknown>) {
    this.user(owner).prefs = prefs;
    this.touch();
  }

  // ---------------------------------------------------------------- double authentification

  getTwoFactor(owner: string): TwoFactor | undefined {
    return this.data.users[owner]?.twofactor;
  }

  setTwoFactor(owner: string, tf: TwoFactor | undefined) {
    const u = this.user(owner);
    if (tf) u.twofactor = tf;
    else delete u.twofactor;
    this.touch();
  }

  // ---------------------------------------------------------------- favoris et récents

  favorites(owner: string): TableRef[] {
    return [...this.user(owner).favorites];
  }

  toggleFavorite(owner: string, ref: TableRef, on: boolean): TableRef[] {
    const u = this.user(owner);
    const same = (x: TableRef) =>
      x.db === ref.db && (x.schema ?? '') === (ref.schema ?? '') && x.table === ref.table;
    u.favorites = u.favorites.filter((x) => !same(x));
    if (on) u.favorites = [...u.favorites, ref].slice(-MAX_FAVORITES);
    this.touch();
    return [...u.favorites];
  }

  recent(owner: string): (TableRef & { at: string })[] {
    return [...this.user(owner).recent];
  }

  addRecent(owner: string, ref: TableRef) {
    const u = this.user(owner);
    const same = (x: TableRef) =>
      x.db === ref.db && (x.schema ?? '') === (ref.schema ?? '') && x.table === ref.table;
    u.recent = [{ ...ref, at: new Date().toISOString() }, ...u.recent.filter((x) => !same(x))].slice(
      0,
      MAX_RECENT,
    );
    this.touch();
  }

  // ---------------------------------------------------------------- signets

  bookmarks(server: string, owner: string, db?: string): Bookmark[] {
    return (this.data.bookmarks[server] ?? []).filter(
      (b) => (b.shared || b.owner === owner) && (db === undefined || !b.db || b.db === db),
    );
  }

  saveBookmark(
    server: string,
    owner: string,
    b: Omit<Bookmark, 'id' | 'owner' | 'createdAt'> & { id?: string },
  ): Bookmark {
    const list = (this.data.bookmarks[server] ??= []);
    const existing = b.id ? list.find((x) => x.id === b.id) : undefined;
    if (existing) {
      if (existing.owner !== owner) throw new Error('Ce signet appartient à un autre utilisateur.');
      Object.assign(existing, { label: b.label, sql: b.sql, db: b.db, shared: b.shared });
      this.touch();
      return existing;
    }
    const created: Bookmark = {
      id: randomUUID(),
      label: b.label,
      db: b.db,
      sql: b.sql,
      shared: b.shared,
      owner,
      createdAt: new Date().toISOString(),
    };
    list.push(created);
    this.touch();
    return created;
  }

  deleteBookmark(server: string, owner: string, id: string): boolean {
    const list = this.data.bookmarks[server] ?? [];
    const i = list.findIndex((x) => x.id === id && x.owner === owner);
    if (i < 0) return false;
    list.splice(i, 1);
    this.touch();
    return true;
  }

  // ---------------------------------------------------------------- concepteur

  designer(key: string): DesignerPage | undefined {
    return this.data.dbs[key]?.designer;
  }

  setDesigner(key: string, page: DesignerPage['tables']) {
    this.db(key).designer = { tables: page, updatedAt: new Date().toISOString() };
    this.touch();
  }

  // ---------------------------------------------------------------- colonnes centrales

  central(key: string): CentralColumn[] {
    return [...(this.data.dbs[key]?.central ?? [])];
  }

  setCentral(key: string, cols: CentralColumn[]) {
    this.db(key).central = cols;
    this.touch();
  }

  // ---------------------------------------------------------------- recherches enregistrées (QBE)

  searches(key: string): SavedSearch[] {
    return [...(this.data.dbs[key]?.searches ?? [])];
  }

  saveSearch(key: string, owner: string, name: string, spec: unknown) {
    const d = this.db(key);
    d.searches = [
      ...(d.searches ?? []).filter((s) => s.name !== name),
      { name, spec, owner, updatedAt: new Date().toISOString() },
    ];
    this.touch();
  }

  deleteSearch(key: string, name: string) {
    const d = this.db(key);
    d.searches = (d.searches ?? []).filter((s) => s.name !== name);
    this.touch();
  }

  // ---------------------------------------------------------------- transformations

  columnInfo(key: string, table: string): Record<string, ColumnTransform> {
    return { ...(this.data.dbs[key]?.columns?.[table] ?? {}) };
  }

  setColumnInfo(key: string, table: string, info: Record<string, ColumnTransform>) {
    const d = this.db(key);
    d.columns ??= {};
    if (Object.keys(info).length) d.columns[table] = info;
    else delete d.columns[table];
    this.touch();
  }

  /** Suit le renommage ou la suppression d'une table (transformations, suivi, concepteur). */
  renameTable(key: string, from: string, to: string | null) {
    const d = this.data.dbs[key];
    if (!d) return;
    for (const map of [d.columns, d.tracking] as (Record<string, unknown> | undefined)[]) {
      if (!map || !(from in map)) continue;
      if (to) map[to] = map[from];
      delete map[from];
    }
    if (d.designer?.tables[from]) {
      if (to) d.designer.tables[to] = d.designer.tables[from]!;
      delete d.designer.tables[from];
    }
    this.touch();
  }

  // ---------------------------------------------------------------- suivi

  tracking(key: string): Record<string, TrackingVersion[]> {
    return { ...(this.data.dbs[key]?.tracking ?? {}) };
  }

  versions(key: string, table: string): TrackingVersion[] {
    return [...(this.data.dbs[key]?.tracking?.[table] ?? [])];
  }

  createVersion(
    key: string,
    table: string,
    createSql: string,
    opts: { ddl: boolean; dml: boolean },
  ): TrackingVersion {
    const d = this.db(key);
    d.tracking ??= {};
    const list = (d.tracking[table] ??= []);
    for (const v of list) v.active = false;
    const now = new Date().toISOString();
    const v: TrackingVersion = {
      version: (list.at(-1)?.version ?? 0) + 1,
      createdAt: now,
      updatedAt: now,
      active: true,
      ddl: opts.ddl,
      dml: opts.dml,
      createSql,
      log: [],
    };
    list.push(v);
    this.touch();
    return v;
  }

  setTrackingActive(key: string, table: string, version: number, active: boolean) {
    const list = this.data.dbs[key]?.tracking?.[table] ?? [];
    for (const v of list) {
      if (v.version === version) v.active = active;
      else if (active) v.active = false;
    }
    this.touch();
  }

  deleteTracking(key: string, table: string, version?: number) {
    const map = this.data.dbs[key]?.tracking;
    if (!map?.[table]) return;
    if (version === undefined) delete map[table];
    else {
      map[table] = map[table].filter((v) => v.version !== version);
      if (!map[table].length) delete map[table];
    }
    this.touch();
  }

  /** Version active d'une table, si elle suit ce type d'instruction. */
  activeVersion(key: string, table: string, kind: 'ddl' | 'dml'): TrackingVersion | undefined {
    const v = this.data.dbs[key]?.tracking?.[table]?.find((x) => x.active);
    return v && v[kind] ? v : undefined;
  }

  logTracking(key: string, table: string, entry: TrackingEntry) {
    const v = this.activeVersion(key, table, entry.kind);
    if (!v) return false;
    v.log.push(entry);
    if (v.log.length > MAX_TRACKING_LOG) v.log.splice(0, v.log.length - MAX_TRACKING_LOG);
    v.updatedAt = entry.at;
    this.touch();
    return true;
  }

  /** Bases suivies d'un serveur (pour éviter d'analyser chaque requête quand rien n'est suivi). */
  hasTracking(server: string): boolean {
    const prefix = server + '\u0000';
    return Object.entries(this.data.dbs).some(
      ([k, d]) =>
        k.startsWith(prefix) && d.tracking && Object.values(d.tracking).some((l) => l.some((v) => v.active)),
    );
  }

  // ---------------------------------------------------------------- export / import des préférences

  exportUser(owner: string) {
    const u = this.user(owner);
    return { prefs: u.prefs, favorites: u.favorites };
  }
}
