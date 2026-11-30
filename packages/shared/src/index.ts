/**
 * Types partagés entre le client React et l'API Express.
 * Toute réponse de l'API v1 est décrite ici.
 */

export type Engine = 'mysql' | 'postgres' | 'sqlite';

export type AuthType = 'cookie' | 'config' | 'http' | 'signon';

export const ENGINE_LABELS: Record<Engine, string> = {
  mysql: 'MySQL / MariaDB',
  postgres: 'PostgreSQL',
  sqlite: 'SQLite',
};

/** Ce que sait faire un moteur : le client masque les onglets et options non supportés. */
export interface Capabilities {
  /** Plusieurs bases sur un même serveur. */
  databases: boolean;
  /** Niveau « schéma » entre base et table (PostgreSQL). */
  schemas: boolean;
  users: boolean;
  routines: boolean;
  events: boolean;
  triggers: boolean;
  views: boolean;
  materializedViews: boolean;
  sequences: boolean;
  storageEngines: boolean;
  replication: boolean;
  processList: boolean;
  serverVariables: boolean;
  /** Journaux binaires (MySQL / MariaDB). */
  binaryLog: boolean;
}

/** Serveur tel que présenté sur la page de connexion (aucun secret). */
export interface PublicServer {
  id: string;
  verbose: string;
  engine: Engine;
  authType: AuthType;
  /** Serveur ajouté automatiquement par la détection locale (configuration prête à l'emploi). */
  autoDetected: boolean;
  /** Pour SQLite : le client doit fournir un nom de fichier. */
  needsFile: boolean;
  /** Pour SQLite : fichiers disponibles dans le dossier autorisé. */
  files?: string[];
  /** auth_type signon : page de connexion de l'application tierce. */
  signonUrl?: string;
}

export interface ServersResponse {
  servers: PublicServer[];
  defaultLang: string;
  defaultColorMode: ColorMode;
  allowColorModeChange: boolean;
  /** Vrai quand aucun fichier de configuration n'a été trouvé. */
  defaultConfig: boolean;
  /** Saisie libre d'un serveur autorisée sur la page de connexion. */
  allowArbitrary: boolean;
  /** Nombre de lignes par page par défaut (MaxRows). */
  maxRows: number;
  /** Thème par défaut (ThemeDefault). */
  defaultTheme: string;
  /** Assistant de configuration accessible (/setup). */
  setup: boolean;
}

/** Thèmes livrés (équivalents de pmahomme, original, metro et bootstrap de phpMyAdmin). */
export const THEMES = ['jmd-default', 'jmd-original', 'jmd-metro', 'jmd-bootstrap'] as const;
export type ThemeName = (typeof THEMES)[number];

export type ColorMode = 'auto' | 'light' | 'dark';

export interface LoginRequest {
  server: string;
  user?: string;
  password?: string;
  /** SQLite : fichier à ouvrir, relatif au dossier autorisé. */
  file?: string;
  /** Serveur saisi librement (server = ARBITRARY_SERVER). */
  host?: string;
  port?: number;
  engine?: Engine;
  /** Code de double authentification (application TOTP), si activée pour ce compte. */
  otp?: string;
}

export const ARBITRARY_SERVER = '__arbitrary__';

export interface SessionServer {
  id: string;
  verbose: string;
  engine: Engine;
  user: string;
  capabilities: Capabilities;
}

export interface MeResponse {
  authenticated: boolean;
  csrfToken: string;
  servers: SessionServer[];
}

export interface ServerInfo {
  engine: Engine;
  product: string;
  version: string;
  user: string;
  host: string;
  charset?: string;
  ssl?: boolean;
  driver: string;
  nodeVersion: string;
  appVersion: string;
}

export interface DatabaseInfo {
  name: string;
  collation?: string;
  system?: boolean;
}

export interface SchemaInfo {
  name: string;
  owner?: string;
  system?: boolean;
}

export type TableKind = 'table' | 'view' | 'materialized_view';

export interface TableInfo {
  name: string;
  kind: TableKind;
  /** Estimation (InnoDB, PostgreSQL) ou valeur exacte (SQLite, MyISAM). */
  rows?: number | null;
  rowsEstimated?: boolean;
  engine?: string | null;
  collation?: string | null;
  dataLength?: number | null;
  indexLength?: number | null;
  comment?: string | null;
}

export interface ColumnInfo {
  position: number;
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
  collation?: string | null;
  primaryKey: boolean;
  extra?: string | null;
  comment?: string | null;
  /** Valeur par défaut sous forme d'expression SQL ('abc', 0, CURRENT_TIMESTAMP…), null si aucune. */
  defaultSql?: string | null;
  autoIncrement?: boolean;
  /** PostgreSQL : colonne d'identité. */
  identity?: 'always' | 'by default' | null;
  /** Colonne générée (virtuelle ou stockée). */
  generated?: { expression: string | null; stored: boolean } | null;
  /** MySQL : ON UPDATE CURRENT_TIMESTAMP. */
  onUpdateCurrentTimestamp?: boolean;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  sql?: string;
  sqlState?: string;
  errno?: number;
}

export const API_PREFIX = '/api/v1';
export const CSRF_HEADER = 'x-csrf-token';

/* ------------------------------------------------------------------ */
/* Lot 1 : exécution SQL, parcours, édition, recherche                 */
/* ------------------------------------------------------------------ */

/** Origine d'une colonne de résultat (pour l'édition en ligne). */
export interface FieldMeta {
  name: string;
  /** Table d'origine, si la colonne vient directement d'une table. */
  table?: string | null;
  /** Colonne d'origine dans cette table. */
  column?: string | null;
  /** Base (MySQL, SQLite) ou schéma (PostgreSQL) de la table d'origine. */
  schema?: string | null;
  /** Type tel que rapporté par le pilote (indicatif). */
  type?: string | null;
}

/** Valeur binaire, transmise sous forme résumée (taille + début en hexadécimal). */
export interface BinaryValue {
  $binary: number;
  hex: string;
}

export type CellValue = string | number | boolean | null | BinaryValue;

export function isBinary(v: unknown): v is BinaryValue {
  return typeof v === 'object' && v !== null && '$binary' in v;
}

/** Résultat éditable : la table d'origine et la façon de localiser une ligne. */
export interface EditInfo {
  db: string;
  schema?: string;
  table: string;
  /** Colonnes de la clé unique présente dans le résultat, qui localise chaque ligne. */
  key: string[];
  /** Pour chaque colonne du résultat, la colonne de la table (null si expression non éditable). */
  columns: (string | null)[];
}

export interface StatementResult {
  /** Requête exécutée (avec LIMIT ajouté le cas échéant). */
  sql: string;
  durationMs: number;
  /** true si la requête renvoie des lignes (SELECT, SHOW, PRAGMA…). */
  returnsRows: boolean;
  fields?: FieldMeta[];
  rows?: CellValue[][];
  /** Nombre total de lignes (null si inconnu). */
  total?: number | null;
  totalEstimated?: boolean;
  offset?: number;
  /** LIMIT ajouté automatiquement par JsMyData. */
  limited?: boolean;
  affectedRows?: number;
  insertId?: string | number | null;
  editable?: EditInfo | null;
}

export interface SqlRequest {
  sql: string;
  db?: string;
  schema?: string;
  offset?: number;
  count?: number;
  /** Ne pas ajouter de LIMIT automatique (« Tout afficher », plafonné par MaxShowAllRows). */
  showAll?: boolean;
}

export interface SqlResponse {
  results: StatementResult[];
  /** Erreur de l'instruction qui a interrompu l'exécution (les précédentes ont réussi). */
  error?: ApiErrorBody & { statement: string; index: number };
}

export type SortDir = 'asc' | 'desc';
export interface SortSpec {
  column: string;
  dir: SortDir;
}

/** Valeur saisie dans un formulaire : null = NULL, fn = fonction SQL de la liste autorisée. */
export interface CellInput {
  value: string | null;
  fn?: string;
}

/** Valeurs permettant de retrouver une ligne (clé unique, ou toutes les colonnes). */
export type RowLocator = Record<string, CellValue>;

export interface UpdateRowRequest {
  locator: RowLocator;
  set: Record<string, CellInput>;
}

export interface InsertRowsRequest {
  rows: Record<string, CellInput>[];
  mode?: 'insert' | 'ignore' | 'replace';
}

export interface DeleteRowsRequest {
  locators: RowLocator[];
}

export interface MutationResponse {
  sql: string[];
  affectedRows: number;
  insertId?: string | number | null;
}

export type SearchOperator =
  | '='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | 'LIKE'
  | 'LIKE %...%'
  | 'NOT LIKE'
  | 'REGEXP'
  | 'NOT REGEXP'
  | 'IN (...)'
  | 'NOT IN (...)'
  | 'BETWEEN'
  | 'NOT BETWEEN'
  | 'IS NULL'
  | 'IS NOT NULL'
  | "= ''"
  | "!= ''";

export interface SearchCriterion {
  column: string;
  operator: SearchOperator;
  value?: string;
}

export interface TableSearchRequest {
  criteria: SearchCriterion[];
  /** Colonnes à afficher (toutes si absent). */
  columns?: string[];
  distinct?: boolean;
  offset?: number;
  count?: number;
  sort?: SortSpec[];
}

export type DbSearchMode = 'any' | 'all' | 'exact' | 'regexp';

export interface DbSearchRequest {
  words: string;
  mode: DbSearchMode;
  tables?: string[];
  column?: string;
}

export interface DbSearchResponse {
  results: { table: string; count: number; sql: string }[];
  total: number;
}

/** Fonctions proposées dans les formulaires Insérer / Modifier. */
export const SQL_FUNCTIONS: Record<Engine, { name: string; arg: boolean }[]> = {
  mysql: [
    { name: 'ABS', arg: true },
    { name: 'BIN', arg: true },
    { name: 'CHAR', arg: true },
    { name: 'CURDATE', arg: false },
    { name: 'CURRENT_TIMESTAMP', arg: false },
    { name: 'CURTIME', arg: false },
    { name: 'DATE', arg: true },
    { name: 'FROM_BASE64', arg: true },
    { name: 'FROM_UNIXTIME', arg: true },
    { name: 'HEX', arg: true },
    { name: 'INET_ATON', arg: true },
    { name: 'INET_NTOA', arg: true },
    { name: 'LCASE', arg: true },
    { name: 'LOWER', arg: true },
    { name: 'LTRIM', arg: true },
    { name: 'MD5', arg: true },
    { name: 'NOW', arg: false },
    { name: 'RAND', arg: false },
    { name: 'RTRIM', arg: true },
    { name: 'SHA1', arg: true },
    { name: 'SOUNDEX', arg: true },
    { name: 'TO_BASE64', arg: true },
    { name: 'TRIM', arg: true },
    { name: 'UCASE', arg: true },
    { name: 'UNHEX', arg: true },
    { name: 'UNIX_TIMESTAMP', arg: false },
    { name: 'UPPER', arg: true },
    { name: 'UTC_DATE', arg: false },
    { name: 'UTC_TIMESTAMP', arg: false },
    { name: 'UUID', arg: false },
    { name: 'YEAR', arg: true },
  ],
  postgres: [
    { name: 'ABS', arg: true },
    { name: 'CURRENT_DATE', arg: false },
    { name: 'CURRENT_TIMESTAMP', arg: false },
    { name: 'GEN_RANDOM_UUID', arg: false },
    { name: 'LOWER', arg: true },
    { name: 'MD5', arg: true },
    { name: 'NOW', arg: false },
    { name: 'TO_TIMESTAMP', arg: true },
    { name: 'TRIM', arg: true },
    { name: 'UPPER', arg: true },
  ],
  sqlite: [
    { name: 'ABS', arg: true },
    { name: 'CURRENT_DATE', arg: false },
    { name: 'CURRENT_TIME', arg: false },
    { name: 'CURRENT_TIMESTAMP', arg: false },
    { name: 'HEX', arg: true },
    { name: 'LOWER', arg: true },
    { name: 'RANDOM', arg: false },
    { name: 'TRIM', arg: true },
    { name: 'UPPER', arg: true },
  ],
};

/* ------------------------------------------------------------------ */
/* Lot 2 : structure                                                   */
/* ------------------------------------------------------------------ */

export type DefaultKind = 'none' | 'null' | 'value' | 'expression' | 'current_timestamp';

/** Définition d'une colonne, telle que saisie dans le formulaire de structure. */
export interface ColumnDef {
  name: string;
  /** Type de base : INT, VARCHAR, text[], numeric… */
  type: string;
  /** Longueur / valeurs : 255, 10,2, 'a','b' (ENUM/SET). */
  length?: string;
  unsigned?: boolean;
  zerofill?: boolean;
  binary?: boolean;
  nullable: boolean;
  default: { kind: DefaultKind; value?: string };
  collation?: string;
  autoIncrement?: boolean;
  /** PostgreSQL : GENERATED ALWAYS / BY DEFAULT AS IDENTITY. */
  identity?: 'always' | 'by default' | null;
  comment?: string;
  onUpdateCurrentTimestamp?: boolean;
  generated?: { expression: string; stored: boolean } | null;
}

/** Position d'une nouvelle colonne (MySQL) : en premier, après une colonne, ou à la fin. */
export type ColumnPosition = { first: true } | { after: string } | null;

export type IndexKind = 'PRIMARY' | 'UNIQUE' | 'INDEX' | 'FULLTEXT' | 'SPATIAL';

export interface IndexColumn {
  name: string;
  /** Longueur de préfixe (MySQL). */
  length?: number | null;
}

export interface IndexInfo {
  name: string;
  kind: IndexKind;
  columns: IndexColumn[];
  /** Méthode : BTREE, HASH, GIN… */
  method?: string | null;
  cardinality?: number | null;
  comment?: string | null;
  /** Index porté par une contrainte (PRIMARY KEY / UNIQUE) : on supprime la contrainte. */
  constraint?: boolean;
}

export type FkAction = 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'NO ACTION' | 'SET DEFAULT';

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  refDb?: string | null;
  refSchema?: string | null;
  refTable: string;
  refColumns: string[];
  onDelete: FkAction;
  onUpdate: FkAction;
}

/** Informations d'une table : options et espace utilisé (onglets Structure et Opérations). */
export interface TableDetail {
  name: string;
  kind: TableKind;
  engine?: string | null;
  collation?: string | null;
  comment?: string | null;
  rows?: number | null;
  autoIncrement?: number | null;
  rowFormat?: string | null;
  dataLength?: number | null;
  indexLength?: number | null;
  dataFree?: number | null;
  createTime?: string | null;
  updateTime?: string | null;
  /** Définition d'une vue (SELECT …). */
  viewDefinition?: string | null;
  /** SQLite : WITHOUT ROWID / STRICT. */
  withoutRowid?: boolean;
  strict?: boolean;
}

export interface CollationInfo {
  collation: string;
  charset?: string | null;
  isDefault?: boolean;
}

export interface CreateTableRequest {
  name: string;
  columns: ColumnDef[];
  /** Index déclarés dans le formulaire (colonne « Index » de phpMyAdmin). */
  indexes?: { kind: IndexKind; columns: string[]; name?: string }[];
  comment?: string;
  engine?: string;
  collation?: string;
  /** SQLite. */
  strict?: boolean;
  withoutRowid?: boolean;
  ifNotExists?: boolean;
}

/** Toute requête de structure accepte preview : renvoie le SQL sans l'exécuter. */
export interface StructureResponse {
  sql: string[];
  executed: boolean;
}

export type TableMaintenance =
  'ANALYZE' | 'CHECK' | 'OPTIMIZE' | 'REPAIR' | 'CHECKSUM' | 'FLUSH' | 'VACUUM' | 'REINDEX' | 'INTEGRITY';

/** Opérations proposées par moteur dans l'onglet Opérations et les actions groupées. */
export const MAINTENANCE: Record<Engine, TableMaintenance[]> = {
  mysql: ['CHECK', 'ANALYZE', 'CHECKSUM', 'OPTIMIZE', 'REPAIR', 'FLUSH'],
  postgres: ['ANALYZE', 'VACUUM', 'REINDEX'],
  sqlite: ['ANALYZE', 'INTEGRITY', 'VACUUM'],
};

/** Types proposés dans le formulaire de colonne, regroupés comme dans phpMyAdmin. */
export const COLUMN_TYPES: Record<Engine, { group: string; types: string[] }[]> = {
  mysql: [
    {
      group: 'Numeric',
      types: [
        'TINYINT',
        'SMALLINT',
        'MEDIUMINT',
        'INT',
        'BIGINT',
        'DECIMAL',
        'FLOAT',
        'DOUBLE',
        'BIT',
        'BOOLEAN',
        'SERIAL',
      ],
    },
    { group: 'Date and time', types: ['DATE', 'DATETIME', 'TIMESTAMP', 'TIME', 'YEAR'] },
    {
      group: 'String',
      types: [
        'CHAR',
        'VARCHAR',
        'TINYTEXT',
        'TEXT',
        'MEDIUMTEXT',
        'LONGTEXT',
        'BINARY',
        'VARBINARY',
        'TINYBLOB',
        'BLOB',
        'MEDIUMBLOB',
        'LONGBLOB',
        'ENUM',
        'SET',
        'UUID',
        'INET6',
      ],
    },
    {
      group: 'Spatial',
      types: [
        'GEOMETRY',
        'POINT',
        'LINESTRING',
        'POLYGON',
        'MULTIPOINT',
        'MULTILINESTRING',
        'MULTIPOLYGON',
        'GEOMETRYCOLLECTION',
      ],
    },
    { group: 'JSON', types: ['JSON'] },
  ],
  postgres: [
    {
      group: 'Numeric',
      types: [
        'smallint',
        'integer',
        'bigint',
        'numeric',
        'real',
        'double precision',
        'smallserial',
        'serial',
        'bigserial',
        'money',
      ],
    },
    { group: 'Date and time', types: ['date', 'time', 'timetz', 'timestamp', 'timestamptz', 'interval'] },
    { group: 'String', types: ['character', 'character varying', 'text', 'citext', 'bytea', 'uuid'] },
    {
      group: 'Other',
      types: [
        'boolean',
        'json',
        'jsonb',
        'xml',
        'inet',
        'cidr',
        'macaddr',
        'tsvector',
        'point',
        'integer[]',
        'text[]',
      ],
    },
  ],
  sqlite: [{ group: 'Affinity', types: ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB', 'ANY'] }],
};

/* ------------------------- colonnes : lecture ------------------------- */

const CURRENT_TS = /^(current_timestamp|now)\s*(\(\s*\d*\s*\))?$|^localtimestamp$/i;

/** Interprète une valeur par défaut SQL ('abc', 0, NULL, CURRENT_TIMESTAMP, expression). */
export function parseDefaultSql(sql: string | null | undefined): { kind: DefaultKind; value?: string } {
  if (sql === null || sql === undefined) return { kind: 'none' };
  let s = sql.trim();
  // PostgreSQL : 'abc'::text, NULL::character varying
  const cast = /^(.*?)::[\w\s".[\]]+$/s.exec(s);
  if (cast && !/^'.*'$/s.test(s)) s = cast[1]!.trim();
  if (/^null$/i.test(s)) return { kind: 'null' };
  if (CURRENT_TS.test(s)) return { kind: 'current_timestamp' };
  const quoted = /^'((?:[^'\\]|''|\\.)*)'$/s.exec(s);
  if (quoted) return { kind: 'value', value: quoted[1]!.replace(/''/g, "'").replace(/\\(.)/g, '$1') };
  if (/^-?\d+(\.\d+)?$/.test(s)) return { kind: 'value', value: s };
  if (/^(true|false)$/i.test(s)) return { kind: 'value', value: s.toLowerCase() };
  // Expression : parenthèses extérieures retirées (MySQL 8 et SQLite les exigent, on les remet à l'écriture).
  const paren = /^\((.*)\)$/s.exec(s);
  return { kind: 'expression', value: paren ? paren[1]!.trim() : s };
}

/** Sépare « varchar(255) », « int(10) unsigned zerofill », « enum('a','b') », « numeric(10,2)[] ». */
export function splitColumnType(type: string): {
  base: string;
  length?: string;
  unsigned: boolean;
  zerofill: boolean;
} {
  const open = type.indexOf('(');
  const close = type.lastIndexOf(')');
  let base = type;
  let length: string | undefined;
  let rest = '';
  if (open > 0 && close > open) {
    base = type.slice(0, open) + type.slice(close + 1);
    length = type.slice(open + 1, close);
    rest = type.slice(close + 1);
  }
  const unsigned = /\bunsigned\b/i.test(rest || type);
  const zerofill = /\bzerofill\b/i.test(rest || type);
  base = base
    .replace(/\b(unsigned|zerofill)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { base, length, unsigned, zerofill };
}

/** Colonne lue en base → définition éditable dans le formulaire. */
export function columnInfoToDef(engine: Engine, c: ColumnInfo): ColumnDef {
  const t = splitColumnType(c.type);
  let def = parseDefaultSql(c.defaultSql ?? null);
  const serial = engine === 'postgres' && /^nextval\(/i.test(c.defaultSql ?? '');
  if (serial) def = { kind: 'none' };
  // Colonne NULL sans valeur par défaut : DEFAULT NULL implicite (affiché « NULL » comme phpMyAdmin).
  if (def.kind === 'none' && c.nullable && !c.generated && !serial) def = { kind: 'null' };
  return {
    name: c.name,
    type: engine === 'mysql' ? t.base.toUpperCase() : t.base,
    length: t.length,
    unsigned: t.unsigned,
    zerofill: t.zerofill,
    nullable: c.nullable,
    default: c.generated ? { kind: 'none' } : def,
    collation: c.collation ?? undefined,
    autoIncrement: Boolean(c.autoIncrement) || serial,
    identity: c.identity ?? null,
    comment: c.comment ?? undefined,
    onUpdateCurrentTimestamp: Boolean(c.onUpdateCurrentTimestamp),
    generated:
      c.generated && c.generated.expression !== null
        ? { expression: c.generated.expression, stored: c.generated.stored }
        : null,
  };
}
export * from './transfer.js';
