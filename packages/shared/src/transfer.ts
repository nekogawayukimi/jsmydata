import type { Engine } from './index.js';

/**
 * Import / export (lot 3) : description des formats et de leurs options, partagée par le serveur
 * (validation, valeurs par défaut) et le client (formulaires générés). Les libellés sont dans
 * l'i18n du client sous `xopt.<clé>`.
 */

export type OptionType = 'bool' | 'text' | 'number' | 'select';

export interface OptionDef {
  key: string;
  type: OptionType;
  default: string | number | boolean;
  choices?: readonly string[];
  /** Option réservée à ces moteurs. */
  engines?: readonly Engine[];
  /** Option affichée uniquement si une autre option a la valeur indiquée. */
  when?: { key: string; value: string | boolean };
}

export type ExportFormat =
  | 'sql'
  | 'csv'
  | 'excel'
  | 'json'
  | 'xml'
  | 'yaml'
  | 'latex'
  | 'ods'
  | 'odt'
  | 'word'
  | 'pdf'
  | 'texy'
  | 'mediawiki'
  | 'php'
  | 'js'
  | 'codegen';

export interface ExportFormatDef {
  ext: string;
  mime: string;
  /** Exporte la structure, les données, ou les deux (choix par table). */
  structure: boolean;
  data: boolean;
  options: readonly OptionDef[];
}

const b = (key: string, def: boolean, extra: Partial<OptionDef> = {}): OptionDef => ({
  key,
  type: 'bool',
  default: def,
  ...extra,
});
const tx = (key: string, def: string, extra: Partial<OptionDef> = {}): OptionDef => ({
  key,
  type: 'text',
  default: def,
  ...extra,
});
const sel = (
  key: string,
  choices: readonly string[],
  def?: string,
  extra: Partial<OptionDef> = {},
): OptionDef => ({
  key,
  type: 'select',
  choices,
  default: def ?? choices[0]!,
  ...extra,
});

const nullOpt = tx('nullAs', 'NULL');

export const EXPORT_FORMATS: Record<ExportFormat, ExportFormatDef> = {
  sql: {
    ext: 'sql',
    mime: 'application/sql',
    structure: true,
    data: true,
    options: [
      b('comments', true),
      b('transaction', true),
      b('disableForeignKeys', true),
      sel(
        'compatibility',
        ['NONE', 'ANSI', 'DB2', 'MAXDB', 'MSSQL', 'ORACLE', 'POSTGRESQL', 'TRADITIONAL'],
        'NONE',
        {
          engines: ['mysql'],
        },
      ),
      b('utcTime', true, { engines: ['mysql'] }),
      b('createDatabase', true),
      b('dropTable', false),
      b('ifNotExists', true),
      b('autoIncrement', true, { engines: ['mysql'] }),
      b('views', true),
      b('triggers', true),
      b('routines', false, { engines: ['mysql'] }),
      b('events', false, { engines: ['mysql'] }),
      b('backquotes', true, { engines: ['mysql'] }),
      sel('insertType', ['insert', 'ignore', 'replace', 'update']),
      sel('syntax', ['both', 'complete', 'extended', 'none']),
      { key: 'maxQuerySize', type: 'number', default: 50000 },
      b('hexBlob', true),
    ],
  },
  csv: {
    ext: 'csv',
    mime: 'text/csv',
    structure: false,
    data: true,
    options: [
      tx('separator', ','),
      tx('enclosure', '"'),
      tx('escape', '"'),
      tx('terminator', 'AUTO'),
      nullOpt,
      b('removeCrlf', false),
      b('header', false),
    ],
  },
  excel: {
    ext: 'csv',
    mime: 'text/csv',
    structure: false,
    data: true,
    options: [sel('edition', ['win', 'mac']), nullOpt, b('removeCrlf', false), b('header', false)],
  },
  json: {
    ext: 'json',
    mime: 'application/json',
    structure: false,
    data: true,
    options: [b('pretty', true), b('unescapedUnicode', true)],
  },
  xml: {
    ext: 'xml',
    mime: 'text/xml',
    structure: true,
    data: true,
    options: [b('xmlStructure', true), b('xmlContents', true)],
  },
  yaml: { ext: 'yml', mime: 'text/yaml', structure: false, data: true, options: [] },
  latex: {
    ext: 'tex',
    mime: 'application/x-tex',
    structure: true,
    data: true,
    options: [b('caption', true), b('header', true), b('comments', true), nullOpt],
  },
  ods: {
    ext: 'ods',
    mime: 'application/vnd.oasis.opendocument.spreadsheet',
    structure: false,
    data: true,
    options: [nullOpt, b('header', true)],
  },
  odt: {
    ext: 'odt',
    mime: 'application/vnd.oasis.opendocument.text',
    structure: true,
    data: true,
    options: [b('header', true), b('comments', true), nullOpt],
  },
  word: {
    ext: 'doc',
    mime: 'application/msword',
    structure: true,
    data: true,
    options: [b('header', true), nullOpt],
  },
  pdf: {
    ext: 'pdf',
    mime: 'application/pdf',
    structure: true,
    data: true,
    options: [tx('reportTitle', '')],
  },
  texy: {
    ext: 'txt',
    mime: 'text/plain',
    structure: true,
    data: true,
    options: [b('header', true), nullOpt],
  },
  mediawiki: {
    ext: 'mediawiki',
    mime: 'text/plain',
    structure: true,
    data: true,
    options: [b('caption', true), b('header', true)],
  },
  php: { ext: 'php', mime: 'text/plain', structure: false, data: true, options: [] },
  js: {
    ext: 'js',
    mime: 'text/javascript',
    structure: false,
    data: true,
    options: [sel('moduleStyle', ['esm', 'cjs', 'json'])],
  },
  codegen: {
    ext: 'ts',
    mime: 'text/plain',
    structure: true,
    data: false,
    options: [sel('target', ['typescript', 'prisma', 'sequelize'])],
  },
};

export const EXPORT_FORMAT_ORDER: readonly ExportFormat[] = [
  'sql',
  'csv',
  'excel',
  'json',
  'xml',
  'yaml',
  'latex',
  'ods',
  'odt',
  'word',
  'pdf',
  'texy',
  'mediawiki',
  'php',
  'js',
  'codegen',
];

export const EXPORT_CHARSETS = [
  'utf-8',
  'utf-16le',
  'iso-8859-1',
  'iso-8859-15',
  'windows-1252',
  'shift_jis',
  'euc-jp',
  'gb2312',
  'big5',
  'koi8-r',
] as const;
export const IMPORT_CHARSETS = EXPORT_CHARSETS;

export type ExportScope = 'server' | 'database' | 'table';
export type StructureOrData = 'structure' | 'data' | 'both';

export interface ExportTableChoice {
  name: string;
  structure: boolean;
  data: boolean;
}

export interface ExportRequest {
  scope: ExportScope;
  /** Niveau serveur : bases à exporter. */
  databases?: string[];
  db?: string;
  schema?: string;
  /** Niveau base : tables (toutes si absent) ; niveau table : la table. */
  tables?: ExportTableChoice[];
  /** Export du résultat d'une requête (niveau table / SQL). */
  sql?: string;
  format: ExportFormat;
  /** Méthode rapide : options par défaut du format. */
  quick?: boolean;
  what?: StructureOrData;
  options?: Record<string, string | number | boolean>;
  rows?: { start: number; count: number };
  output?: {
    mode?: 'download' | 'text' | 'server';
    filenameTemplate?: string;
    charset?: string;
    compression?: 'none' | 'zip' | 'gzip';
    /** Un fichier par table dans une archive zip. */
    perTable?: boolean;
    /** Ignorer les tables plus grandes que N Mo (0 = aucune limite). */
    skipLargerThanMb?: number;
  };
}

export interface ExportStart {
  id: string;
  filename: string;
  /** URL de téléchargement (GET), à usage unique. */
  url: string;
}

export type ImportFormat = 'sql' | 'csv' | 'ods' | 'xml' | 'mediawiki' | 'shp';

export interface ImportFormatDef {
  exts: readonly string[];
  /** Niveaux où le format est proposé. */
  scopes: readonly ExportScope[];
  options: readonly OptionDef[];
}

export const IMPORT_FORMATS: Record<ImportFormat, ImportFormatDef> = {
  sql: {
    exts: ['sql'],
    scopes: ['server', 'database', 'table'],
    options: [
      sel(
        'compatibility',
        ['NONE', 'ANSI', 'DB2', 'MAXDB', 'MSSQL', 'ORACLE', 'POSTGRESQL', 'TRADITIONAL'],
        'NONE',
        {
          engines: ['mysql'],
        },
      ),
      b('noAutoValueOnZero', true, { engines: ['mysql'] }),
    ],
  },
  csv: {
    exts: ['csv', 'txt', 'tsv'],
    scopes: ['database', 'table'],
    options: [
      b('replace', false),
      b('ignoreDuplicates', false),
      tx('separator', ','),
      tx('enclosure', '"'),
      tx('escape', '"'),
      tx('terminator', 'auto'),
      tx('columns', ''),
      b('firstRowHeaders', false),
      tx('nullAs', ''),
    ],
  },
  ods: {
    exts: ['ods'],
    scopes: ['database', 'table'],
    options: [
      b('firstRowHeaders', true),
      b('emptyRows', true),
      b('percentAsText', false),
      b('currencyAsText', false),
    ],
  },
  xml: { exts: ['xml'], scopes: ['server', 'database'], options: [] },
  mediawiki: { exts: ['mediawiki', 'txt'], scopes: ['database', 'table'], options: [] },
  shp: { exts: ['shp', 'zip'], scopes: ['database', 'table'], options: [] },
};

export const IMPORT_FORMAT_ORDER: readonly ImportFormat[] = ['sql', 'csv', 'ods', 'xml', 'mediawiki', 'shp'];

export interface ImportOptions {
  scope: ExportScope;
  db?: string;
  schema?: string;
  table?: string;
  format: ImportFormat;
  charset?: string;
  /** Import partiel : ignorer les N premières requêtes (SQL) ou lignes (autres formats). */
  skip?: number;
  disableForeignKeys?: boolean;
  /** Fichier déjà présent dans UploadDir. */
  serverFile?: string;
  options?: Record<string, string | number | boolean>;
}

export type JobState = 'running' | 'done' | 'error' | 'cancelled';

export interface JobStatus {
  id: string;
  kind: 'import';
  state: JobState;
  /** Octets lus du fichier (compressé) et taille totale. */
  bytesRead: number;
  bytesTotal: number;
  /** Requêtes exécutées (SQL) ou lignes importées. */
  statements: number;
  rows: number;
  /** Position de reprise : nombre de requêtes / lignes déjà traitées (import partiel). */
  position: number;
  startedAt: number;
  finishedAt?: number;
  error?: { message: string; sql?: string; position: number };
  /** Tables créées automatiquement (CSV, ODS, XML…). */
  created: string[];
  warnings: string[];
}

/** Valeurs d'options complètes : défauts du format, puis valeurs fournies (types vérifiés). */
export function resolveOptions(
  defs: readonly OptionDef[],
  given: Record<string, unknown> | undefined,
  engine: Engine,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const d of defs) {
    if (d.engines && !d.engines.includes(engine)) continue;
    const v = given?.[d.key];
    if (d.type === 'bool') out[d.key] = typeof v === 'boolean' ? v : (d.default as boolean);
    else if (d.type === 'number')
      out[d.key] = typeof v === 'number' && Number.isFinite(v) ? v : (d.default as number);
    else if (d.type === 'select')
      out[d.key] = typeof v === 'string' && d.choices!.includes(v) ? v : (d.default as string);
    else out[d.key] = typeof v === 'string' ? v : (d.default as string);
  }
  return out;
}

/**
 * Nom de fichier d'export : @SERVER@, @DATABASE@, @TABLE@ et codes strftime (%Y, %m, %d, %H, %M, %S).
 * Les caractères interdits dans un nom de fichier sont remplacés.
 */
export function expandFilename(
  template: string,
  vars: { server?: string; database?: string; table?: string },
  date = new Date(),
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const codes: Record<string, string> = {
    Y: String(date.getFullYear()),
    y: pad(date.getFullYear() % 100),
    m: pad(date.getMonth() + 1),
    d: pad(date.getDate()),
    H: pad(date.getHours()),
    M: pad(date.getMinutes()),
    S: pad(date.getSeconds()),
    '%': '%',
  };
  const out = template
    .replace(/@SERVER@/g, vars.server ?? '')
    .replace(/@DATABASE@/g, vars.database ?? '')
    .replace(/@TABLE@/g, vars.table ?? '')
    .replace(/%([YymdHMS%])/g, (_, c: string) => codes[c]!);
  // eslint-disable-next-line no-control-regex
  return out.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'export';
}
