/**
 * Génération des instructions de structure (DDL) pour MySQL/MariaDB, PostgreSQL et SQLite.
 * Fonctions pures : elles produisent le SQL que l'interface affiche (« Aperçu SQL ») puis exécute.
 */
import type {
  ColumnDef,
  ColumnPosition,
  CreateTableRequest,
  Engine,
  FkAction,
  IndexColumn,
  IndexKind,
  TableMaintenance,
} from '@jsmydata/shared';
import { quoteAnsiIdent, quoteAnsiLiteral, quoteMysqlIdent, quoteMysqlLiteral } from './quote.js';

export class DdlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DdlError';
  }
}

/** Une table visée : base (MySQL, SQLite), schéma (PostgreSQL). */
export interface TableRef {
  db: string;
  table: string;
  schema?: string;
}

export const q = (e: Engine, name: string) => (e === 'mysql' ? quoteMysqlIdent(name) : quoteAnsiIdent(name));
export const lit = (e: Engine, value: string) =>
  e === 'mysql' ? quoteMysqlLiteral(value) : quoteAnsiLiteral(value);

export function tableSql(e: Engine, ref: TableRef): string {
  if (e === 'postgres') return `${q(e, ref.schema ?? 'public')}.${q(e, ref.table)}`;
  return `${q(e, ref.db)}.${q(e, ref.table)}`;
}

/* ------------------------------ validation ------------------------------ */

const TYPE_RE = /^[A-Za-z][A-Za-z0-9_ ]*(\[\])?$/;
const LENGTH_RE = /^\s*\d+\s*(,\s*\d+\s*)?$/;
const ENUM_RE = /^\s*'(?:[^'\\]|''|\\.)*'(\s*,\s*'(?:[^'\\]|''|\\.)*')*\s*$/;
const NAME_RE = /^[A-Za-z0-9_$.-]+$/;

function checkType(type: string) {
  if (!TYPE_RE.test(type.trim())) throw new DdlError(`Type invalide : ${type}`);
}
function checkLength(type: string, length: string) {
  const enumLike = /^(enum|set)$/i.test(type.trim());
  if (enumLike ? !ENUM_RE.test(length) : !LENGTH_RE.test(length)) {
    throw new DdlError(`Longueur / valeurs invalides pour ${type} : ${length}`);
  }
}
/** Interclassement, moteur, format de ligne : mots simples uniquement. */
function word(v: string, what: string): string {
  if (!NAME_RE.test(v)) throw new DdlError(`${what} invalide : ${v}`);
  return v;
}

/** Jeu de caractères d'un interclassement MySQL : utf8mb4_unicode_ci → utf8mb4. */
export function charsetOf(collation: string): string {
  return collation === 'binary' ? 'binary' : collation.split('_')[0]!;
}

/* ------------------------------ colonnes ------------------------------ */

export function typeSql(e: Engine, c: ColumnDef): string {
  checkType(c.type);
  let t = e === 'mysql' ? c.type.trim().toUpperCase() : c.type.trim();
  if (c.length !== undefined && c.length !== '') {
    checkLength(c.type, c.length);
    const len = `(${c.length.trim()})`;
    t = t.endsWith('[]') ? t.slice(0, -2) + len + '[]' : t + len;
  }
  if (e === 'mysql') {
    if (c.unsigned) t += ' UNSIGNED';
    if (c.zerofill) t += ' ZEROFILL';
    if (c.binary) t += ' BINARY';
  }
  return t;
}

function defaultSql(e: Engine, c: ColumnDef): string | null {
  const d = c.default;
  switch (d.kind) {
    case 'none':
      return null;
    case 'null':
      return 'NULL';
    case 'current_timestamp':
      return 'CURRENT_TIMESTAMP';
    case 'value':
      // BOOLEAN PostgreSQL et nombres : la valeur littérale reste valide entre apostrophes.
      return lit(e, d.value ?? '');
    case 'expression': {
      const expr = (d.value ?? '').trim();
      if (!expr) throw new DdlError(`Expression par défaut vide pour ${c.name}`);
      return e === 'postgres' ? expr : `(${expr})`;
    }
  }
}

export interface ColumnSqlOptions {
  /** SQLite : colonne INTEGER PRIMARY KEY AUTOINCREMENT déclarée en ligne. */
  inlinePrimaryKey?: boolean;
}

/** Définition d'une colonne (sans le commentaire PostgreSQL, qui est une instruction à part). */
export function columnSql(e: Engine, c: ColumnDef, opts: ColumnSqlOptions = {}): string {
  if (!c.name) throw new DdlError('Nom de colonne vide');
  const parts = [q(e, c.name), typeSql(e, c)];
  if (c.collation && e !== 'postgres') parts.push(`COLLATE ${word(c.collation, 'Interclassement')}`);
  if (c.collation && e === 'postgres') parts.push(`COLLATE ${quoteAnsiIdent(c.collation)}`);
  if (c.generated) {
    if (!c.generated.expression.trim())
      throw new DdlError(`Expression vide pour la colonne générée ${c.name}`);
    const stored = e === 'postgres' || c.generated.stored;
    parts.push(`GENERATED ALWAYS AS (${c.generated.expression.trim()}) ${stored ? 'STORED' : 'VIRTUAL'}`);
  }
  if (opts.inlinePrimaryKey) parts.push('PRIMARY KEY AUTOINCREMENT');
  if (e === 'postgres' && (c.identity || (c.autoIncrement && !c.generated))) {
    parts.push(`GENERATED ${c.identity === 'always' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`);
  }
  if (!c.nullable) parts.push('NOT NULL');
  else if (e === 'mysql' && !c.generated) parts.push('NULL');
  if (!c.generated) {
    const d = defaultSql(e, c);
    // PostgreSQL : une colonne d'identité ne prend pas de DEFAULT.
    if (d && !(e === 'postgres' && (c.identity || c.autoIncrement))) parts.push(`DEFAULT ${d}`);
  }
  if (e === 'mysql') {
    if (c.onUpdateCurrentTimestamp) parts.push('ON UPDATE CURRENT_TIMESTAMP');
    if (c.autoIncrement) parts.push('AUTO_INCREMENT');
    if (c.comment) parts.push(`COMMENT ${lit(e, c.comment)}`);
  }
  return parts.join(' ');
}

function columnComments(e: Engine, ref: TableRef, cols: ColumnDef[]): string[] {
  if (e !== 'postgres') return [];
  return cols
    .filter((c) => c.comment)
    .map((c) => `COMMENT ON COLUMN ${tableSql(e, ref)}.${q(e, c.name)} IS ${lit(e, c.comment!)}`);
}

const colList = (e: Engine, cols: (string | IndexColumn)[]) =>
  cols
    .map((c) => {
      if (typeof c === 'string') return q(e, c);
      return q(e, c.name) + (e === 'mysql' && c.length ? `(${Math.floor(c.length)})` : '');
    })
    .join(', ');

/* ------------------------------ tables ------------------------------ */

export function createTable(
  e: Engine,
  ref: TableRef,
  req: CreateTableRequest,
  extra: { foreignKeys?: ForeignKeyDef[] } = {},
): string[] {
  if (!req.name) throw new DdlError('Nom de table vide');
  if (!req.columns.length) throw new DdlError('Une table doit avoir au moins une colonne');
  const indexes = req.indexes ?? [];
  const primary = indexes.find((i) => i.kind === 'PRIMARY');
  // SQLite : AUTOINCREMENT n'existe que sur INTEGER PRIMARY KEY déclaré en ligne.
  const sqliteAuto = e === 'sqlite' ? req.columns.find((c) => c.autoIncrement) : undefined;
  if (sqliteAuto && primary && (primary.columns.length > 1 || primary.columns[0] !== sqliteAuto.name)) {
    throw new DdlError(`SQLite : AUTOINCREMENT exige que « ${sqliteAuto.name} » soit la seule clé primaire.`);
  }
  const lines = req.columns.map((c) =>
    columnSql(e, e === 'sqlite' ? { ...c, autoIncrement: false } : c, { inlinePrimaryKey: c === sqliteAuto }),
  );
  if (sqliteAuto && !/^integer$/i.test(sqliteAuto.type)) {
    throw new DdlError('SQLite : AUTOINCREMENT exige le type INTEGER.');
  }
  if (primary && !sqliteAuto) lines.push(`PRIMARY KEY (${colList(e, primary.columns)})`);
  const after: string[] = [];
  for (const idx of indexes) {
    if (idx.kind === 'PRIMARY') continue;
    if (e === 'mysql') {
      const kw = idx.kind === 'UNIQUE' ? 'UNIQUE KEY' : idx.kind === 'INDEX' ? 'KEY' : `${idx.kind} KEY`;
      lines.push(`${kw}${idx.name ? ' ' + q(e, idx.name) : ''} (${colList(e, idx.columns)})`);
    } else if (idx.kind === 'UNIQUE') {
      lines.push(`${idx.name ? `CONSTRAINT ${q(e, idx.name)} ` : ''}UNIQUE (${colList(e, idx.columns)})`);
    } else if (idx.kind === 'INDEX') {
      after.push(
        ...createIndex(e, ref, {
          kind: 'INDEX',
          name: idx.name || `${req.name}_${idx.columns.join('_')}_idx`,
          columns: idx.columns.map((name) => ({ name })),
        }),
      );
    } else {
      throw new DdlError(
        `Index ${idx.kind} non pris en charge par ${e === 'postgres' ? 'PostgreSQL' : 'SQLite'}`,
      );
    }
  }
  for (const fk of extra.foreignKeys ?? []) lines.push(foreignKeyClause(e, ref, fk));
  let sql = `CREATE TABLE ${req.ifNotExists ? 'IF NOT EXISTS ' : ''}${tableSql(e, ref)} (\n  ${lines.join(',\n  ')}\n)`;
  if (e === 'mysql') {
    const opts: string[] = [];
    if (req.engine) opts.push(`ENGINE=${word(req.engine, 'Moteur')}`);
    if (req.collation)
      opts.push(
        `DEFAULT CHARSET=${charsetOf(word(req.collation, 'Interclassement'))} COLLATE=${req.collation}`,
      );
    if (req.comment) opts.push(`COMMENT=${lit(e, req.comment)}`);
    if (opts.length) sql += ' ' + opts.join(' ');
  }
  if (e === 'sqlite') {
    const opts = [req.strict ? 'STRICT' : '', req.withoutRowid ? 'WITHOUT ROWID' : ''].filter(Boolean);
    if (opts.length) sql += ' ' + opts.join(', ');
  }
  const out = [sql, ...after];
  if (e === 'postgres' && req.comment)
    out.push(`COMMENT ON TABLE ${tableSql(e, ref)} IS ${lit(e, req.comment)}`);
  out.push(...columnComments(e, ref, req.columns));
  return out;
}

export function addColumns(
  e: Engine,
  ref: TableRef,
  cols: ColumnDef[],
  position: ColumnPosition = null,
): string[] {
  if (!cols.length) throw new DdlError('Aucune colonne à ajouter');
  const t = tableSql(e, ref);
  if (e === 'mysql') {
    let prev: string | null = null;
    const parts = cols.map((c, i) => {
      let pos = '';
      if (i === 0 && position && 'first' in position) pos = ' FIRST';
      else if (i === 0 && position && 'after' in position) pos = ` AFTER ${q(e, position.after)}`;
      else if (i > 0 && position) pos = ` AFTER ${q(e, prev!)}`;
      prev = c.name;
      return `ADD ${columnSql(e, c)}${pos}`;
    });
    return [`ALTER TABLE ${t} ${parts.join(', ')}`];
  }
  if (e === 'postgres') {
    return [
      `ALTER TABLE ${t} ${cols.map((c) => `ADD COLUMN ${columnSql(e, c)}`).join(', ')}`,
      ...columnComments(e, ref, cols),
    ];
  }
  return cols.map((c) => `ALTER TABLE ${t} ADD COLUMN ${columnSql(e, c)}`);
}

/** Résultat d'une modification de colonne : instructions, ou reconstruction de la table (SQLite). */
export type AlterPlan = { sql: string[] } | { rebuild: true };

/** Forme canonique d'une définition : « aucun défaut » et « DEFAULT NULL » sont équivalents sur une colonne NULL. */
export function normalizeColumn(c: ColumnDef) {
  const d =
    c.default.kind === 'none' && c.nullable
      ? { kind: 'null' }
      : { kind: c.default.kind, value: c.default.value ?? '' };
  return {
    type: c.type.trim().toLowerCase(),
    length: (c.length ?? '').replace(/\s+/g, ''),
    unsigned: Boolean(c.unsigned),
    zerofill: Boolean(c.zerofill),
    binary: Boolean(c.binary),
    nullable: c.nullable,
    default: d.kind === 'null' ? { kind: 'null' } : d,
    collation: c.collation ?? '',
    autoIncrement: Boolean(c.autoIncrement),
    identity: c.identity ?? null,
    comment: c.comment ?? '',
    onUpdate: Boolean(c.onUpdateCurrentTimestamp),
    generated: c.generated ?? null,
  };
}

const sameDef = (a: ColumnDef, b: ColumnDef) =>
  JSON.stringify(normalizeColumn(a)) === JSON.stringify(normalizeColumn(b));

export function changeColumn(
  e: Engine,
  ref: TableRef,
  oldName: string,
  next: ColumnDef,
  old?: ColumnDef,
  position: ColumnPosition = null,
): AlterPlan {
  const t = tableSql(e, ref);
  if (e === 'mysql') {
    const pos = position ? ('first' in position ? ' FIRST' : ` AFTER ${q(e, position.after)}`) : '';
    return { sql: [`ALTER TABLE ${t} CHANGE ${q(e, oldName)} ${columnSql(e, next)}${pos}`] };
  }
  if (e === 'sqlite') {
    if (old && sameDef(old, next) && oldName !== next.name) {
      return { sql: [`ALTER TABLE ${t} RENAME COLUMN ${q(e, oldName)} TO ${q(e, next.name)}`] };
    }
    if (old && sameDef(old, next) && oldName === next.name) return { sql: [] };
    return { rebuild: true };
  }
  // PostgreSQL : une instruction par attribut modifié.
  if (!old) throw new DdlError('Définition actuelle de la colonne requise');
  const out: string[] = [];
  let name = oldName;
  if (next.name !== oldName) {
    out.push(`ALTER TABLE ${t} RENAME COLUMN ${q(e, oldName)} TO ${q(e, next.name)}`);
    name = next.name;
  }
  const col = `ALTER TABLE ${t} ALTER COLUMN ${q(e, name)}`;
  const typeChanged =
    typeSql(e, old) !== typeSql(e, next) || (old.collation ?? '') !== (next.collation ?? '');
  if (typeChanged) {
    const coll = next.collation ? ` COLLATE ${quoteAnsiIdent(next.collation)}` : '';
    out.push(`${col} TYPE ${typeSql(e, next)}${coll} USING ${q(e, name)}::${typeSql(e, next)}`);
  }
  const oldIdentity = old.identity ?? (old.autoIncrement ? 'by default' : null);
  const newIdentity = next.identity ?? (next.autoIncrement ? 'by default' : null);
  if (oldIdentity && !newIdentity) out.push(`${col} DROP IDENTITY`);
  if (!oldIdentity && newIdentity)
    out.push(`${col} ADD GENERATED ${newIdentity === 'always' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`);
  if (oldIdentity && newIdentity && oldIdentity !== newIdentity)
    out.push(`${col} SET GENERATED ${newIdentity === 'always' ? 'ALWAYS' : 'BY DEFAULT'}`);
  if (old.nullable !== next.nullable) out.push(`${col} ${next.nullable ? 'DROP' : 'SET'} NOT NULL`);
  if (
    !newIdentity &&
    JSON.stringify(normalizeColumn(old).default) !== JSON.stringify(normalizeColumn(next).default)
  ) {
    const d = defaultSql(e, next);
    out.push(d ? `${col} SET DEFAULT ${d}` : `${col} DROP DEFAULT`);
  }
  if ((old.comment ?? '') !== (next.comment ?? '')) {
    out.push(`COMMENT ON COLUMN ${t}.${q(e, name)} IS ${next.comment ? lit(e, next.comment) : 'NULL'}`);
  }
  if (JSON.stringify(old.generated ?? null) !== JSON.stringify(next.generated ?? null)) {
    throw new DdlError(
      'PostgreSQL : l’expression d’une colonne générée ne se modifie pas ; supprimez et recréez la colonne.',
    );
  }
  return { sql: out };
}

/** MySQL : déplacer une colonne (MODIFY … FIRST / AFTER). */
export function moveColumn(
  e: Engine,
  ref: TableRef,
  def: ColumnDef,
  position: Exclude<ColumnPosition, null>,
): string[] {
  if (e !== 'mysql') throw new DdlError('Seul MySQL / MariaDB permet de réordonner les colonnes.');
  const pos = 'first' in position ? 'FIRST' : `AFTER ${q(e, position.after)}`;
  return [`ALTER TABLE ${tableSql(e, ref)} MODIFY ${columnSql(e, def)} ${pos}`];
}

export function dropColumns(e: Engine, ref: TableRef, names: string[]): string[] {
  if (!names.length) throw new DdlError('Aucune colonne à supprimer');
  const t = tableSql(e, ref);
  if (e === 'sqlite') return names.map((n) => `ALTER TABLE ${t} DROP COLUMN ${q(e, n)}`);
  return [
    `ALTER TABLE ${t} ${names.map((n) => `DROP ${e === 'postgres' ? 'COLUMN ' : ''}${q(e, n)}`).join(', ')}`,
  ];
}

/* ------------------------------ index ------------------------------ */

export interface IndexDef {
  kind: IndexKind;
  name?: string;
  columns: IndexColumn[];
  /** BTREE, HASH (MySQL) ; btree, hash, gin, gist, brin (PostgreSQL). */
  method?: string;
}

export function createIndex(e: Engine, ref: TableRef, idx: IndexDef): string[] {
  if (!idx.columns.length) throw new DdlError('Sélectionnez au moins une colonne');
  const t = tableSql(e, ref);
  const cols = colList(e, idx.columns);
  if (e === 'mysql') {
    if (idx.kind === 'PRIMARY') return [`ALTER TABLE ${t} ADD PRIMARY KEY (${cols})`];
    const kw = idx.kind === 'UNIQUE' ? 'UNIQUE INDEX' : idx.kind === 'INDEX' ? 'INDEX' : `${idx.kind} INDEX`;
    const using =
      idx.method && idx.kind !== 'FULLTEXT' && idx.kind !== 'SPATIAL'
        ? ` USING ${word(idx.method.toUpperCase(), 'Méthode')}`
        : '';
    return [`ALTER TABLE ${t} ADD ${kw}${idx.name ? ' ' + q(e, idx.name) : ''} (${cols})${using}`];
  }
  if (idx.kind === 'FULLTEXT' || idx.kind === 'SPATIAL') {
    throw new DdlError(`Index ${idx.kind} réservé à MySQL / MariaDB (PostgreSQL : index GIN ou GiST).`);
  }
  if (e === 'postgres') {
    if (idx.kind === 'PRIMARY')
      return [`ALTER TABLE ${t} ADD ${idx.name ? `CONSTRAINT ${q(e, idx.name)} ` : ''}PRIMARY KEY (${cols})`];
    const name = idx.name ? q(e, idx.name) + ' ' : '';
    const using = idx.method ? ` USING ${word(idx.method.toLowerCase(), 'Méthode')}` : '';
    return [`CREATE ${idx.kind === 'UNIQUE' ? 'UNIQUE ' : ''}INDEX ${name}ON ${t}${using} (${cols})`];
  }
  if (idx.kind === 'PRIMARY')
    throw new DdlError('SQLite : la clé primaire se définit à la création de la table.');
  const name = idx.name || `${ref.table}_${idx.columns.map((c) => c.name).join('_')}_idx`;
  return [
    `CREATE ${idx.kind === 'UNIQUE' ? 'UNIQUE ' : ''}INDEX ${q(e, ref.db)}.${q(e, name)} ON ${q(e, ref.table)} (${cols})`,
  ];
}

/** Suppression d'un index ; constraint = index porté par une contrainte (PostgreSQL, SQLite). */
export function dropIndex(
  e: Engine,
  ref: TableRef,
  name: string,
  kind: IndexKind,
  constraint = false,
): AlterPlan {
  const t = tableSql(e, ref);
  if (e === 'mysql')
    return {
      sql: [
        kind === 'PRIMARY'
          ? `ALTER TABLE ${t} DROP PRIMARY KEY`
          : `ALTER TABLE ${t} DROP INDEX ${q(e, name)}`,
      ],
    };
  if (e === 'postgres') {
    return {
      sql: [
        constraint
          ? `ALTER TABLE ${t} DROP CONSTRAINT ${q(e, name)}`
          : `DROP INDEX ${q(e, ref.schema ?? 'public')}.${q(e, name)}`,
      ],
    };
  }
  return constraint || kind === 'PRIMARY'
    ? { rebuild: true }
    : { sql: [`DROP INDEX ${q(e, ref.db)}.${q(e, name)}`] };
}

export function renameIndex(e: Engine, ref: TableRef, name: string, next: string): string[] {
  if (e === 'mysql') return [`ALTER TABLE ${tableSql(e, ref)} RENAME INDEX ${q(e, name)} TO ${q(e, next)}`];
  if (e === 'postgres')
    return [`ALTER INDEX ${q(e, ref.schema ?? 'public')}.${q(e, name)} RENAME TO ${q(e, next)}`];
  throw new DdlError('SQLite ne permet pas de renommer un index.');
}

/* --------------------------- clés étrangères --------------------------- */

export interface ForeignKeyDef {
  name?: string;
  columns: string[];
  refDb?: string;
  refSchema?: string;
  refTable: string;
  refColumns: string[];
  onDelete?: FkAction;
  onUpdate?: FkAction;
}

const ACTIONS = new Set(['RESTRICT', 'CASCADE', 'SET NULL', 'NO ACTION', 'SET DEFAULT']);

export function foreignKeyClause(e: Engine, ref: TableRef, fk: ForeignKeyDef): string {
  if (!fk.columns.length || fk.columns.length !== fk.refColumns.length) {
    throw new DdlError('Les colonnes de la clé et les colonnes référencées doivent être en même nombre.');
  }
  const target =
    e === 'postgres'
      ? `${q(e, fk.refSchema ?? ref.schema ?? 'public')}.${q(e, fk.refTable)}`
      : e === 'mysql'
        ? `${q(e, fk.refDb ?? ref.db)}.${q(e, fk.refTable)}`
        : q(e, fk.refTable);
  let s = `${fk.name ? `CONSTRAINT ${q(e, fk.name)} ` : ''}FOREIGN KEY (${colList(e, fk.columns)}) REFERENCES ${target} (${colList(e, fk.refColumns)})`;
  for (const [kw, v] of [
    ['ON DELETE', fk.onDelete],
    ['ON UPDATE', fk.onUpdate],
  ] as const) {
    if (v) {
      if (!ACTIONS.has(v)) throw new DdlError(`Action invalide : ${v}`);
      s += ` ${kw} ${v}`;
    }
  }
  return s;
}

export function addForeignKey(e: Engine, ref: TableRef, fk: ForeignKeyDef): AlterPlan {
  if (e === 'sqlite') return { rebuild: true };
  return { sql: [`ALTER TABLE ${tableSql(e, ref)} ADD ${foreignKeyClause(e, ref, fk)}`] };
}

export function dropForeignKey(e: Engine, ref: TableRef, name: string): AlterPlan {
  if (e === 'sqlite') return { rebuild: true };
  return {
    sql: [
      `ALTER TABLE ${tableSql(e, ref)} ${e === 'mysql' ? 'DROP FOREIGN KEY' : 'DROP CONSTRAINT'} ${q(e, name)}`,
    ],
  };
}

/* --------------------------- opérations de table --------------------------- */

export function renameTable(
  e: Engine,
  ref: TableRef,
  next: { table: string; db?: string; schema?: string },
): string[] {
  const t = tableSql(e, ref);
  if (e === 'mysql')
    return [`RENAME TABLE ${t} TO ${tableSql(e, { db: next.db ?? ref.db, table: next.table })}`];
  if (e === 'postgres') {
    const out: string[] = [];
    if (next.table !== ref.table) out.push(`ALTER TABLE ${t} RENAME TO ${q(e, next.table)}`);
    if (next.schema && next.schema !== (ref.schema ?? 'public')) {
      out.push(`ALTER TABLE ${tableSql(e, { ...ref, table: next.table })} SET SCHEMA ${q(e, next.schema)}`);
    }
    return out;
  }
  if (next.db && next.db !== ref.db)
    throw new DdlError('SQLite : une table ne peut pas changer de base attachée.');
  return [`ALTER TABLE ${t} RENAME TO ${q(e, next.table)}`];
}

export interface TableOptions {
  comment?: string;
  engine?: string;
  collation?: string;
  /** MySQL : convertir aussi les colonnes (CONVERT TO CHARACTER SET). */
  convertColumns?: boolean;
  autoIncrement?: number;
  rowFormat?: string;
}

export function alterTableOptions(e: Engine, ref: TableRef, o: TableOptions): string[] {
  const t = tableSql(e, ref);
  if (e === 'postgres')
    return o.comment !== undefined
      ? [`COMMENT ON TABLE ${t} IS ${o.comment ? lit(e, o.comment) : 'NULL'}`]
      : [];
  if (e === 'sqlite') throw new DdlError('SQLite n’a pas d’options de table modifiables.');
  const parts: string[] = [];
  if (o.engine) parts.push(`ENGINE=${word(o.engine, 'Moteur')}`);
  if (o.comment !== undefined) parts.push(`COMMENT=${lit(e, o.comment)}`);
  if (o.autoIncrement !== undefined) parts.push(`AUTO_INCREMENT=${Math.max(1, Math.floor(o.autoIncrement))}`);
  if (o.rowFormat) parts.push(`ROW_FORMAT=${word(o.rowFormat.toUpperCase(), 'Format de ligne')}`);
  if (o.collation) {
    const c = word(o.collation, 'Interclassement');
    parts.push(
      o.convertColumns
        ? `CONVERT TO CHARACTER SET ${charsetOf(c)} COLLATE ${c}`
        : `DEFAULT CHARSET=${charsetOf(c)} COLLATE=${c}`,
    );
  }
  if (!parts.length) return [];
  return [`ALTER TABLE ${t} ${parts.join(', ')}`];
}

export type CopyMode = 'structure' | 'data' | 'both';

/**
 * Copie de table. SQLite : createSql = CREATE TABLE d'origine (sqlite_schema), dont le nom est remplacé.
 * PostgreSQL : OVERRIDING SYSTEM VALUE pour recopier les colonnes d'identité.
 */
export function copyTable(
  e: Engine,
  src: TableRef,
  dst: TableRef,
  mode: CopyMode,
  dropIfExists: boolean,
  createSql?: string,
): string[] {
  const s = tableSql(e, src);
  const d = tableSql(e, dst);
  const out: string[] = [];
  if (mode !== 'data') {
    if (dropIfExists) out.push(`DROP TABLE IF EXISTS ${d}`);
    if (e === 'mysql') out.push(`CREATE TABLE ${d} LIKE ${s}`);
    else if (e === 'postgres') out.push(`CREATE TABLE ${d} (LIKE ${s} INCLUDING ALL)`);
    else {
      if (!createSql) throw new DdlError('Définition SQLite de la table introuvable');
      const m =
        /^\s*CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?(("([^"]|"")+"|`[^`]+`|\[[^\]]+\]|[\w$]+)\s*\.\s*)?("([^"]|"")+"|`[^`]+`|\[[^\]]+\]|[\w$]+)/i.exec(
          createSql,
        );
      if (!m) throw new DdlError('Définition SQLite de la table illisible');
      out.push(`CREATE TABLE ${d}${createSql.slice(m[0].length)}`);
    }
  }
  if (mode !== 'structure') {
    out.push(`INSERT INTO ${d}${e === 'postgres' ? ' OVERRIDING SYSTEM VALUE' : ''} SELECT * FROM ${s}`);
  }
  return out;
}

export function maintenance(e: Engine, ref: TableRef, op: TableMaintenance): string {
  const t = tableSql(e, ref);
  if (e === 'mysql') {
    if (op === 'FLUSH') return `FLUSH TABLE ${t}`;
    if (['ANALYZE', 'CHECK', 'OPTIMIZE', 'REPAIR', 'CHECKSUM'].includes(op)) return `${op} TABLE ${t}`;
  }
  if (e === 'postgres') {
    if (op === 'ANALYZE' || op === 'VACUUM') return `${op} ${t}`;
    if (op === 'REINDEX') return `REINDEX TABLE ${t}`;
  }
  if (e === 'sqlite') {
    if (op === 'ANALYZE') return `ANALYZE ${t}`;
    if (op === 'INTEGRITY') return `PRAGMA ${q(e, ref.db)}.integrity_check(${q(e, ref.table)})`;
    if (op === 'VACUUM') return `VACUUM ${q(e, ref.db)}`;
  }
  throw new DdlError(`Opération ${op} non disponible pour ce moteur`);
}

export function truncateTable(e: Engine, ref: TableRef): string {
  return e === 'sqlite' ? `DELETE FROM ${tableSql(e, ref)}` : `TRUNCATE TABLE ${tableSql(e, ref)}`;
}

export function dropRelation(e: Engine, ref: TableRef, kind: 'table' | 'view' | 'materialized_view'): string {
  const kw = kind === 'view' ? 'VIEW' : kind === 'materialized_view' ? 'MATERIALIZED VIEW' : 'TABLE';
  return `DROP ${kw} ${tableSql(e, ref)}`;
}

export function orderTableBy(e: Engine, ref: TableRef, column: string, desc: boolean): string {
  if (e !== 'mysql') throw new DdlError('ORDER BY de table : MySQL / MariaDB uniquement.');
  return `ALTER TABLE ${tableSql(e, ref)} ORDER BY ${q(e, column)}${desc ? ' DESC' : ''}`;
}

/* ------------------------------ vues ------------------------------ */

export interface ViewDef {
  select: string;
  orReplace?: boolean;
  materialized?: boolean;
  algorithm?: 'UNDEFINED' | 'MERGE' | 'TEMPTABLE';
  security?: 'DEFINER' | 'INVOKER';
  checkOption?: 'CASCADED' | 'LOCAL' | null;
  columns?: string[];
}

export function createView(e: Engine, ref: TableRef, v: ViewDef): string[] {
  const select = v.select.trim().replace(/;\s*$/, '');
  if (!select) throw new DdlError('Requête de la vue vide');
  const t = tableSql(e, ref);
  const cols = v.columns?.length ? ` (${colList(e, v.columns)})` : '';
  const check = v.checkOption ? ` WITH ${v.checkOption} CHECK OPTION` : '';
  if (e === 'mysql') {
    const algo = v.algorithm ? ` ALGORITHM=${v.algorithm}` : '';
    const sec = v.security ? ` SQL SECURITY ${v.security}` : '';
    return [`CREATE${v.orReplace ? ' OR REPLACE' : ''}${algo}${sec} VIEW ${t}${cols} AS ${select}${check}`];
  }
  if (e === 'postgres') {
    if (v.materialized) return [`CREATE MATERIALIZED VIEW ${t}${cols} AS ${select}`];
    return [`CREATE${v.orReplace ? ' OR REPLACE' : ''} VIEW ${t}${cols} AS ${select}${check}`];
  }
  return [...(v.orReplace ? [`DROP VIEW IF EXISTS ${t}`] : []), `CREATE VIEW ${t}${cols} AS ${select}`];
}

export function refreshMaterializedView(e: Engine, ref: TableRef): string {
  if (e !== 'postgres') throw new DdlError('Vues matérialisées : PostgreSQL uniquement.');
  return `REFRESH MATERIALIZED VIEW ${tableSql(e, ref)}`;
}

/* --------------------------- bases et schémas --------------------------- */

export function createDatabase(
  e: Engine,
  name: string,
  opts: { collation?: string; template?: string; owner?: string } = {},
): string {
  if (!name) throw new DdlError('Nom de base vide');
  if (e === 'mysql') {
    const c = opts.collation
      ? ` CHARACTER SET ${charsetOf(word(opts.collation, 'Interclassement'))} COLLATE ${opts.collation}`
      : '';
    return `CREATE DATABASE ${q(e, name)}${c}`;
  }
  if (e === 'postgres') {
    const parts = [
      opts.template ? `TEMPLATE ${q(e, opts.template)}` : '',
      opts.owner ? `OWNER ${q(e, opts.owner)}` : '',
    ].filter(Boolean);
    return `CREATE DATABASE ${q(e, name)}${parts.length ? ' ' + parts.join(' ') : ''}`;
  }
  throw new DdlError('SQLite : une base est un fichier, ouvrez-le depuis la page de connexion.');
}

export function dropDatabase(e: Engine, name: string): string {
  if (e === 'sqlite') throw new DdlError('SQLite : supprimez le fichier de la base.');
  return `DROP DATABASE ${q(e, name)}`;
}

export function alterDatabase(
  e: Engine,
  name: string,
  o: { collation?: string; comment?: string; rename?: string },
): string[] {
  const out: string[] = [];
  if (e === 'mysql' && o.collation) {
    const c = word(o.collation, 'Interclassement');
    out.push(`ALTER DATABASE ${q(e, name)} CHARACTER SET ${charsetOf(c)} COLLATE ${c}`);
  }
  if (e === 'postgres' && o.comment !== undefined)
    out.push(`COMMENT ON DATABASE ${q(e, name)} IS ${o.comment ? lit(e, o.comment) : 'NULL'}`);
  if (e === 'postgres' && o.rename) out.push(`ALTER DATABASE ${q(e, name)} RENAME TO ${q(e, o.rename)}`);
  return out;
}

export function createSchema(name: string, owner?: string): string {
  if (!name) throw new DdlError('Nom de schéma vide');
  return `CREATE SCHEMA ${quoteAnsiIdent(name)}${owner ? ` AUTHORIZATION ${quoteAnsiIdent(owner)}` : ''}`;
}

export function dropSchema(name: string, cascade: boolean): string {
  return `DROP SCHEMA ${quoteAnsiIdent(name)}${cascade ? ' CASCADE' : ''}`;
}
