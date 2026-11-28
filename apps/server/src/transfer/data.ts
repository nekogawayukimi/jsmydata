import type { ColumnInfo, Engine, TableInfo, TableKind } from '@jsmydata/shared';
import { getDialect, quoteAnsiLiteral, quoteMysqlLiteral, type Connection } from '@jsmydata/sql';

/** Valeur d'une cellule exportée, indépendante du pilote. */
export type Cell = null | string | number | bigint | boolean | Uint8Array;

export interface TableMeta {
  db: string;
  schema?: string;
  name: string;
  kind: TableKind;
  info?: TableInfo;
}

/** Tables et vues d'une base (ou d'un schéma), éventuellement filtrées, dans l'ordre de la liste. */
export async function listTables(conn: Connection, db: string, schema?: string): Promise<TableMeta[]> {
  const list = await conn.listTables(db, schema);
  return list.map((info) => ({ db, schema, name: info.name, kind: info.kind, info }));
}

const NUMERIC =
  /^(tiny|small|medium|big)?int(eger)?\b|^int[248]\b|^(small|big)?serial|^(decimal|numeric|dec|fixed|float|double|real)\b|^double precision/i;
const BOOLEAN = /^bool(ean)?\b/i;

export const isNumericType = (type: string | null | undefined) => NUMERIC.test(type ?? '');
export const isBooleanType = (type: string | null | undefined) => BOOLEAN.test(type ?? '');

/** Normalise une ligne renvoyée par le pilote. */
export function normalizeRow(row: unknown[]): Cell[] {
  return row.map((v) => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean')
      return v;
    if (v instanceof Uint8Array) return v;
    if (v instanceof Date) return v.toISOString();
    // JSON (mysql2 le décode) : réécrit tel quel.
    return JSON.stringify(v);
  });
}

/**
 * Lit les lignes d'une table par lots. PostgreSQL : chaque colonne est convertie en texte
 * (représentation canonique du serveur, réinjectable telle quelle : bytea en \x…, tableaux, intervalles…).
 */
export async function* readRows(
  conn: Connection,
  t: TableMeta,
  columns: ColumnInfo[],
  range?: { start: number; count: number },
  sql?: string,
): AsyncGenerator<Cell[][]> {
  const engine = conn.engine;
  const d = getDialect(engine);
  let query = sql;
  if (!query) {
    const list =
      engine === 'postgres'
        ? columns.map((c) => `${d.quoteIdent(c.name)}::text`).join(', ')
        : columns.map((c) => d.quoteIdent(c.name)).join(', ');
    query = `SELECT ${list || '*'} FROM ${d.qualify(t.db, t.name, t.schema)}`;
  }
  if (range && (range.start > 0 || range.count > 0)) {
    const count =
      range.count > 0 ? Math.floor(range.count) : engine === 'mysql' ? '18446744073709551615' : -1;
    query +=
      engine === 'postgres' && count === -1
        ? ` OFFSET ${Math.floor(range.start)}`
        : ` LIMIT ${count} OFFSET ${Math.floor(range.start)}`;
  }
  for await (const batch of conn.iterate(query, { database: t.db, schema: t.schema })) {
    if (batch.rows.length) yield batch.rows.map(normalizeRow);
  }
}

const hex = (v: Uint8Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex');

/** Littéral SQL d'une cellule pour le moteur cible. */
export function sqlLiteral(engine: Engine, v: Cell, hexBlob = true): string {
  if (v === null) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : quote(engine, String(v));
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Uint8Array) {
    if (engine === 'mysql') {
      if (v.length === 0) return "''";
      return hexBlob ? `0x${hex(v)}` : `_binary ${quoteMysqlLiteral(Buffer.from(v).toString('latin1'))}`;
    }
    if (engine === 'postgres') return `'\\x${hex(v)}'`;
    return `X'${hex(v)}'`;
  }
  return quote(engine, v);
}

function quote(engine: Engine, s: string): string {
  return engine === 'mysql' ? quoteMysqlLiteral(s) : quoteAnsiLiteral(s);
}

/** Texte d'une cellule pour les formats textuels (CSV, LaTeX, ODS…). */
export function cellText(v: Cell, nullAs: string): string {
  if (v === null) return nullAs;
  if (v instanceof Uint8Array) return Buffer.from(v).toString('latin1');
  return String(v);
}

/** Valeur JSON / YAML / JS : nombres et booléens typés quand c'est sans perte. */
export function cellJson(v: Cell, type: string | null | undefined): unknown {
  if (v === null) return null;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (v instanceof Uint8Array) return Buffer.from(v).toString('latin1');
  if (isBooleanType(type) && (v === 'true' || v === 'false' || v === 't' || v === 'f')) return v[0] === 't';
  if (isNumericType(type) && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v)) {
    const n = Number(v);
    if (Number.isFinite(n) && (String(n) === v || (Number.isSafeInteger(n) && /^-?\d+$/.test(v)))) return n;
  }
  return v;
}

/** Colonnes dont la valeur est calculée par le SGBD : jamais insérées. */
export function insertableColumns(columns: ColumnInfo[]): ColumnInfo[] {
  return columns.filter((c) => !c.generated);
}
