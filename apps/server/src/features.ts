import type { Engine } from '@jsmydata/shared';
import { lit, q, tableSql, type Connection } from '@jsmydata/sql';
import { HttpError } from './errors.js';

/**
 * Requête par l'exemple, normalisation et analyse des requêtes pour le suivi (lot 5).
 */

// =================================================================== Requête par l'exemple (QBE)

export interface QbeColumn {
  table: string;
  column: string;
  alias?: string;
  show: boolean;
  sort?: '' | 'ASC' | 'DESC';
  /** Rang du tri (plus petit d'abord). */
  sortOrder?: number;
  aggregate?: '' | 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX' | 'GROUP BY';
  /** Une condition par ligne de critères (« > 5 », « LIKE 'a%' », « = 'x' »…). */
  criteria: string[];
}

export interface QbeSpec {
  columns: QbeColumn[];
  /** Tables à inclure même sans colonne affichée. */
  tables?: string[];
  distinct?: boolean;
  /** Opérateur entre les lignes de critères (OR par défaut, comme phpMyAdmin). */
  rowOperator?: 'AND' | 'OR';
  limit?: number;
}

interface FkEdge {
  from: string;
  to: string;
  on: string;
}

const OPERATOR_RE =
  /^\s*(=|<>|!=|<=|>=|<|>|LIKE\b|NOT\s+LIKE\b|IN\b|NOT\s+IN\b|IS\b|BETWEEN\b|NOT\s+BETWEEN\b|REGEXP\b|NOT\s+REGEXP\b|~|!~|ILIKE\b|NOT\s+ILIKE\b|SIMILAR\b)/i;

/** Condition saisie : opérateur explicite, sinon « = valeur ». */
export function qbeCondition(e: Engine, col: string, text: string): string {
  const t = text.trim();
  if (!t) return '';
  if (OPERATOR_RE.test(t)) return `${col} ${t}`;
  const value = /^-?\d+(\.\d+)?$/.test(t) || /^'.*'$/.test(t) ? t : lit(e, t);
  return `${col} = ${value}`;
}

/** Jointures déduites des clés étrangères entre les tables utilisées (parcours en largeur). */
export function qbeJoins(e: Engine, tables: string[], edges: FkEdge[], ref: (t: string) => string): string {
  if (!tables.length) throw new HttpError(400, 'NO_TABLE', 'Choisissez au moins une colonne.');
  const [first, ...rest] = tables;
  const joined = new Set([first!]);
  let sql = ref(first!);
  const pending = new Set(rest);
  let progress = true;
  while (pending.size && progress) {
    progress = false;
    for (const t of [...pending]) {
      const edge = edges.find(
        (x) => (x.from === t && joined.has(x.to)) || (x.to === t && joined.has(x.from)),
      );
      if (!edge) continue;
      sql += `\nLEFT JOIN ${ref(t)} ON ${edge.on}`;
      joined.add(t);
      pending.delete(t);
      progress = true;
    }
  }
  // Tables sans relation : produit cartésien, comme phpMyAdmin sans relation définie.
  for (const t of pending) sql += `\nCROSS JOIN ${ref(t)}`;
  void e;
  return sql;
}

export async function qbeSql(
  conn: Connection,
  e: Engine,
  db: string,
  spec: QbeSpec,
  schema?: string,
): Promise<string> {
  const cols = spec.columns.filter((c) => c.table && c.column);
  const tables = [...new Set([...cols.map((c) => c.table), ...(spec.tables ?? [])])];
  const ref = (t: string) =>
    e === 'mysql' ? q(e, t) : e === 'postgres' ? `${q(e, schema ?? 'public')}.${q(e, t)}` : q(e, t);
  const colRef = (c: { table: string; column: string }) =>
    c.column === '*' ? `${q(e, c.table)}.*` : `${q(e, c.table)}.${q(e, c.column)}`;

  const edges: FkEdge[] = [];
  if (tables.length > 1) {
    for (const t of tables) {
      for (const fk of await conn.listForeignKeys(db, t, schema)) {
        if (!tables.includes(fk.refTable)) continue;
        edges.push({
          from: t,
          to: fk.refTable,
          on: fk.columns
            .map((c, i) => `${q(e, t)}.${q(e, c)} = ${q(e, fk.refTable)}.${q(e, fk.refColumns[i] ?? c)}`)
            .join(' AND '),
        });
      }
    }
  }

  const select = cols
    .filter((c) => c.show)
    .map((c) => {
      const base = colRef(c);
      const expr = c.aggregate && c.aggregate !== 'GROUP BY' ? `${c.aggregate}(${base})` : base;
      return c.alias?.trim() ? `${expr} AS ${q(e, c.alias.trim())}` : expr;
    });
  if (!select.length) throw new HttpError(400, 'NO_COLUMN', 'Cochez « Afficher » pour au moins une colonne.');

  const nRows = Math.max(0, ...cols.map((c) => c.criteria.length));
  const rowConds: string[] = [];
  for (let i = 0; i < nRows; i++) {
    const conds = cols.map((c) => qbeCondition(e, colRef(c), c.criteria[i] ?? '')).filter(Boolean);
    if (conds.length) rowConds.push(conds.length > 1 ? `(${conds.join(' AND ')})` : conds[0]!);
  }
  const groupBy = cols.some((c) => c.aggregate && c.aggregate !== 'GROUP BY' && c.show)
    ? cols.filter((c) => c.show && (!c.aggregate || c.aggregate === 'GROUP BY')).map(colRef)
    : cols.filter((c) => c.aggregate === 'GROUP BY').map(colRef);
  const order = cols
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.sort)
    .sort((a, b) => (a.c.sortOrder ?? a.i) - (b.c.sortOrder ?? b.i))
    .map(({ c }) => {
      const expr = c.aggregate && c.aggregate !== 'GROUP BY' ? `${c.aggregate}(${colRef(c)})` : colRef(c);
      return `${c.alias?.trim() ? q(e, c.alias.trim()) : expr} ${c.sort}`;
    });

  let sql = `SELECT ${spec.distinct ? 'DISTINCT ' : ''}${select.join(', ')}\nFROM ${qbeJoins(e, tables, edges, ref)}`;
  if (rowConds.length) sql += `\nWHERE ${rowConds.join(` ${spec.rowOperator ?? 'OR'} `)}`;
  if (groupBy.length) sql += `\nGROUP BY ${groupBy.join(', ')}`;
  if (order.length) sql += `\nORDER BY ${order.join(', ')}`;
  if (spec.limit && spec.limit > 0) sql += `\nLIMIT ${Math.floor(spec.limit)}`;
  return sql;
}

// =================================================================== Normalisation

export interface DecomposeForm {
  newTable: string;
  /** Colonnes qui déterminent les autres (clé de la nouvelle table). */
  determinant: string[];
  /** Colonnes déplacées vers la nouvelle table. */
  dependents: string[];
  addForeignKey: boolean;
}

/** Vérifie une dépendance fonctionnelle déterminant → dépendants dans les données. */
export async function checkDependency(
  conn: Connection,
  e: Engine,
  ref: { db: string; table: string; schema?: string },
  determinant: string[],
  dependents: string[],
) {
  if (!determinant.length || !dependents.length)
    throw new HttpError(
      400,
      'COLUMNS_REQUIRED',
      'Choisissez le déterminant et au moins une colonne dépendante.',
    );
  const t = tableSql(e, ref);
  const det = determinant.map((c) => q(e, c)).join(', ');
  // Une valeur du déterminant associée à plusieurs combinaisons des dépendants viole la dépendance.
  const depExpr =
    dependents.length === 1
      ? q(e, dependents[0]!)
      : e === 'mysql'
        ? `CONCAT_WS(CHAR(31), ${dependents.map((c) => `IFNULL(${q(e, c)}, CHAR(0))`).join(', ')})`
        : dependents.map((c) => `COALESCE(CAST(${q(e, c)} AS TEXT), '\u0001')`).join(` || '\u001f' || `);
  const sql = `SELECT COUNT(*) AS n FROM (SELECT ${det} FROM ${t} GROUP BY ${det} HAVING COUNT(DISTINCT ${depExpr}) > 1) jmd_fd`;
  const total = `SELECT COUNT(*) AS n, COUNT(DISTINCT ${determinant.length === 1 ? det : e === 'mysql' ? `CONCAT_WS(CHAR(31), ${det})` : determinant.map((c) => `CAST(${q(e, c)} AS TEXT)`).join(` || '\u001f' || `)}) AS d FROM ${t}`;
  const [v, tot] = await Promise.all([
    conn.execute(sql, { database: ref.db, schema: ref.schema }),
    conn.execute(total, { database: ref.db, schema: ref.schema }),
  ]);
  const violations = Number(v.rows[0]?.[0] ?? 0);
  return {
    holds: violations === 0,
    violations,
    rows: Number(tot.rows[0]?.[0] ?? 0),
    distinct: Number(tot.rows[0]?.[1] ?? 0),
    sql,
  };
}

export async function decomposeSql(
  conn: Connection,
  e: Engine,
  ref: { db: string; table: string; schema?: string },
  f: DecomposeForm,
): Promise<{ sql: string[]; notes: string[] }> {
  const name = f.newTable.trim();
  if (!name) throw new HttpError(400, 'NAME_REQUIRED', 'Nom de la nouvelle table requis.');
  if (!f.determinant.length || !f.dependents.length)
    throw new HttpError(
      400,
      'COLUMNS_REQUIRED',
      'Choisissez le déterminant et au moins une colonne dépendante.',
    );
  if (f.dependents.some((c) => f.determinant.includes(c)))
    throw new HttpError(400, 'OVERLAP', 'Une colonne ne peut pas être à la fois déterminant et dépendante.');
  const cols = await conn.listColumns(ref.db, ref.table, ref.schema);
  const byName = new Map(cols.map((c) => [c.name, c]));
  for (const c of [...f.determinant, ...f.dependents])
    if (!byName.has(c)) throw new HttpError(400, 'UNKNOWN_COLUMN', `Colonne inconnue : ${c}`);
  const src = tableSql(e, ref);
  const dst = tableSql(e, { ...ref, table: name });
  const det = f.determinant.map((c) => q(e, c)).join(', ');
  const moved = [...f.determinant, ...f.dependents];
  const list = moved.map((c) => q(e, c)).join(', ');
  const notes: string[] = [];
  const sql: string[] = [];

  if (e === 'sqlite') {
    const defs = moved.map((c) => `${q(e, c)} ${byName.get(c)!.type || ''}`.trim());
    sql.push(`CREATE TABLE ${dst} (${defs.join(', ')}, PRIMARY KEY (${det}))`);
    sql.push(
      `INSERT INTO ${dst} (${list}) SELECT DISTINCT ${list} FROM ${src} WHERE ${f.determinant.map((c) => `${q(e, c)} IS NOT NULL`).join(' AND ')}`,
    );
    for (const c of f.dependents) sql.push(`ALTER TABLE ${src} DROP COLUMN ${q(e, c)}`);
    if (f.addForeignKey)
      notes.push(
        'SQLite ne permet pas d’ajouter une clé étrangère à une table existante : reconstruisez la table depuis l’onglet Structure.',
      );
    return { sql, notes };
  }
  const notNull = f.determinant.map((c) => `${q(e, c)} IS NOT NULL`).join(' AND ');
  if (e === 'mysql') sql.push(`CREATE TABLE ${dst} SELECT DISTINCT ${list} FROM ${src} WHERE ${notNull}`);
  else sql.push(`CREATE TABLE ${dst} AS SELECT DISTINCT ${list} FROM ${src} WHERE ${notNull}`);
  sql.push(`ALTER TABLE ${dst} ADD PRIMARY KEY (${det})`);
  sql.push(`ALTER TABLE ${src} ${f.dependents.map((c) => `DROP COLUMN ${q(e, c)}`).join(', ')}`);
  if (f.addForeignKey)
    sql.push(
      `ALTER TABLE ${src} ADD CONSTRAINT ${q(e, `fk_${ref.table}_${name}`.slice(0, 63))} FOREIGN KEY (${det}) REFERENCES ${dst} (${det})`,
    );
  return { sql, notes };
}

/** Étape 1NF : ajout d'une clé primaire artificielle. */
export function addPrimaryKeySql(
  e: Engine,
  ref: { db: string; table: string; schema?: string },
  column: string,
): string[] {
  const t = tableSql(e, ref);
  const c = q(e, column.trim() || 'id');
  if (e === 'mysql')
    return [`ALTER TABLE ${t} ADD ${c} INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST`];
  if (e === 'postgres')
    return [`ALTER TABLE ${t} ADD COLUMN ${c} bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`];
  throw new HttpError(
    400,
    'NOT_SUPPORTED',
    'SQLite ne permet pas d’ajouter une clé primaire à une table existante : utilisez « Modifier » dans l’onglet Structure (reconstruction de la table).',
  );
}

// =================================================================== Suivi : analyse des instructions

const IDENT = String.raw`(?:` + '`(?:[^`]|``)+`' + String.raw`|"(?:[^"]|"")+"|\[[^\]]+\]|[A-Za-z0-9_$]+)`;
const QUALIFIED = new RegExp(String.raw`^(${IDENT})(?:\s*\.\s*(${IDENT}))?`);

const unquote = (s: string) => {
  if (s.startsWith('`')) return s.slice(1, -1).replaceAll('``', '`');
  if (s.startsWith('"')) return s.slice(1, -1).replaceAll('""', '"');
  if (s.startsWith('[')) return s.slice(1, -1);
  return s;
};

const PATTERNS: { re: RegExp; kind: 'ddl' | 'dml' }[] = [
  {
    re: /^\s*(?:INSERT|REPLACE)\s+(?:LOW_PRIORITY\s+|DELAYED\s+|HIGH_PRIORITY\s+|IGNORE\s+|OR\s+\w+\s+)*(?:INTO\s+)?/i,
    kind: 'dml',
  },
  { re: /^\s*UPDATE\s+(?:LOW_PRIORITY\s+|IGNORE\s+|OR\s+\w+\s+|ONLY\s+)*/i, kind: 'dml' },
  { re: /^\s*DELETE\s+(?:LOW_PRIORITY\s+|QUICK\s+|IGNORE\s+)*FROM\s+(?:ONLY\s+)?/i, kind: 'dml' },
  { re: /^\s*TRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?/i, kind: 'dml' },
  {
    re: /^\s*(?:CREATE|ALTER|DROP)\s+(?:TEMPORARY\s+)?TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?/i,
    kind: 'ddl',
  },
  { re: /^\s*RENAME\s+TABLE\s+/i, kind: 'ddl' },
  {
    re: /^\s*(?:CREATE\s+(?:UNIQUE\s+|FULLTEXT\s+|SPATIAL\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+(?:ONLY\s+)?)/i,
    kind: 'ddl',
  },
];

/** Table visée par une instruction modifiante, ou null (SELECT, SHOW…). */
export function statementTarget(sql: string): { kind: 'ddl' | 'dml'; db?: string; table: string } | null {
  const text = sql.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*/, '');
  for (const { re, kind } of PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const rest = text.slice(m[0].length);
    const id = QUALIFIED.exec(rest);
    if (!id) return null;
    return id[2] ? { kind, db: unquote(id[1]!), table: unquote(id[2]) } : { kind, table: unquote(id[1]!) };
  }
  return null;
}

/** Remplace les paramètres d'une instruction préparée par leurs valeurs (journal lisible). */
export function inlineParams(e: Engine, sql: string, params: unknown[] | undefined): string {
  if (!params?.length) return sql;
  const fmt = (v: unknown) =>
    v === null || v === undefined
      ? 'NULL'
      : typeof v === 'number' || typeof v === 'bigint'
        ? String(v)
        : typeof v === 'boolean'
          ? e === 'postgres'
            ? String(v)
            : v
              ? '1'
              : '0'
          : v instanceof Uint8Array
            ? `0x${Buffer.from(v).toString('hex')}`
            : lit(e, String(v));
  if (e === 'postgres')
    return sql.replace(/\$(\d+)/g, (m, i: string) =>
      Number(i) <= params.length ? fmt(params[Number(i) - 1]) : m,
    );
  let i = 0;
  return sql.replace(/\?/g, (m) => (i < params.length ? fmt(params[i++]) : m));
}
