import { quoteAnsiIdent as qi, type Connection } from '@jsmydata/sql';
import { HttpError } from '../errors.js';

/** Administration SQLite (lot 4) : PRAGMA, intégrité, VACUUM, options de compilation. */

type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));

interface PragmaDef {
  name: string;
  /** Persistant dans le fichier (sinon : propre à la connexion de la session). */
  persistent?: boolean;
  readOnly?: boolean;
  choices?: string[];
  /** Nécessite un VACUUM pour prendre effet. */
  needsVacuum?: boolean;
}

export const PRAGMAS: PragmaDef[] = [
  { name: 'application_id', persistent: true },
  { name: 'auto_vacuum', persistent: true, choices: ['0', '1', '2'], needsVacuum: true },
  { name: 'automatic_index', choices: ['0', '1'] },
  { name: 'busy_timeout' },
  { name: 'cache_size' },
  { name: 'cache_spill', choices: ['0', '1'] },
  { name: 'cell_size_check', choices: ['0', '1'] },
  { name: 'data_version', readOnly: true },
  { name: 'defer_foreign_keys', choices: ['0', '1'] },
  { name: 'encoding', readOnly: true },
  { name: 'foreign_keys', choices: ['0', '1'] },
  { name: 'freelist_count', readOnly: true },
  { name: 'fullfsync', choices: ['0', '1'] },
  { name: 'ignore_check_constraints', choices: ['0', '1'] },
  {
    name: 'journal_mode',
    persistent: true,
    choices: ['delete', 'truncate', 'persist', 'memory', 'wal', 'off'],
  },
  { name: 'journal_size_limit' },
  { name: 'legacy_alter_table', choices: ['0', '1'] },
  { name: 'locking_mode', choices: ['normal', 'exclusive'] },
  { name: 'max_page_count' },
  { name: 'mmap_size' },
  { name: 'page_count', readOnly: true },
  { name: 'page_size', persistent: true, needsVacuum: true },
  { name: 'query_only', choices: ['0', '1'] },
  { name: 'read_uncommitted', choices: ['0', '1'] },
  { name: 'recursive_triggers', choices: ['0', '1'] },
  { name: 'reverse_unordered_selects', choices: ['0', '1'] },
  { name: 'schema_version', readOnly: true },
  { name: 'secure_delete', choices: ['0', '1', 'fast'] },
  { name: 'synchronous', choices: ['0', '1', '2', '3'] },
  { name: 'temp_store', choices: ['0', '1', '2'] },
  { name: 'threads' },
  { name: 'trusted_schema', choices: ['0', '1'] },
  { name: 'user_version', persistent: true },
  { name: 'wal_autocheckpoint' },
];

export async function pragmas(conn: Connection, db = 'main') {
  const out: (PragmaDef & { value: string | null; editable: boolean })[] = [];
  for (const p of PRAGMAS) {
    const r = await conn
      .query(`PRAGMA ${qi(db)}.${p.name}`)
      .catch(() => conn.query(`PRAGMA ${p.name}`).catch(() => null));
    const v = r?.rows[0] ? s(Object.values(r.rows[0])[0]) : null;
    out.push({ ...p, value: v, editable: !p.readOnly });
  }
  return out;
}

export async function setPragma(conn: Connection, name: string, value: string, db = 'main') {
  const def = PRAGMAS.find((p) => p.name === name);
  if (!def || def.readOnly) throw new HttpError(400, 'BAD_PRAGMA', `PRAGMA non modifiable : ${name}`);
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new HttpError(400, 'BAD_VALUE', 'Valeur invalide.');
  if (def.choices && !def.choices.includes(value.toLowerCase()))
    throw new HttpError(400, 'BAD_VALUE', 'Valeur non autorisée.');
  const sql = `PRAGMA ${qi(db)}.${name} = ${value}`;
  await conn.execute(sql);
  return [sql];
}

export async function status(conn: Connection, db = 'main') {
  const one = async (sql: string) => {
    const r = await conn.query(sql).catch(() => null);
    return r?.rows[0] ? s(Object.values(r.rows[0])[0]) : '';
  };
  const list = (await conn.query('PRAGMA database_list')).rows.map((r) => ({
    name: s(r.name),
    file: s(r.file),
  }));
  const pageSize = Number(await one(`PRAGMA ${qi(db)}.page_size`));
  const pageCount = Number(await one(`PRAGMA ${qi(db)}.page_count`));
  const freelist = Number(await one(`PRAGMA ${qi(db)}.freelist_count`));
  return {
    engine: 'sqlite' as const,
    product: 'SQLite',
    version: await one('SELECT sqlite_version()'),
    databases: list,
    file: list.find((d) => d.name === db)?.file ?? '',
    pageSize,
    pageCount,
    freelist,
    size: pageSize * pageCount,
    free: pageSize * freelist,
    journalMode: await one(`PRAGMA ${qi(db)}.journal_mode`),
    encoding: await one('PRAGMA encoding'),
    autoVacuum: await one(`PRAGMA ${qi(db)}.auto_vacuum`),
    userVersion: await one(`PRAGMA ${qi(db)}.user_version`),
    foreignKeys: await one('PRAGMA foreign_keys'),
  };
}

export type SqliteMaintenance =
  | 'integrity_check'
  | 'quick_check'
  | 'foreign_key_check'
  | 'vacuum'
  | 'analyze'
  | 'optimize'
  | 'wal_checkpoint'
  | 'reindex';

export async function maintenance(conn: Connection, action: SqliteMaintenance, db = 'main') {
  const sql =
    action === 'vacuum'
      ? `VACUUM ${qi(db)}`
      : action === 'analyze'
        ? `ANALYZE ${qi(db)}`
        : action === 'reindex'
          ? 'REINDEX'
          : action === 'wal_checkpoint'
            ? `PRAGMA ${qi(db)}.wal_checkpoint(TRUNCATE)`
            : `PRAGMA ${qi(db)}.${action}`;
  const r = await conn.query(sql);
  return { sql, rows: r.rows as Row[] };
}

export async function charsets(conn: Connection) {
  const enc = s(Object.values((await conn.query('PRAGMA encoding')).rows[0] ?? {})[0]);
  const co = (await conn.query('PRAGMA collation_list')).rows;
  return {
    charsets: ['UTF-8', 'UTF-16le', 'UTF-16be'].map((name) => ({
      name,
      description: '',
      defaultCollation: 'BINARY',
      maxlen: 0,
      isDefault: name === enc,
    })),
    collations: co.map((r) => ({ name: s(r.name), charset: '*', isDefault: s(r.name) === 'BINARY' })),
  };
}

/** Options de compilation, fonctions et modules disponibles (équivalent des extensions). */
export async function plugins(conn: Connection) {
  const safe = async (sql: string) => (await conn.query(sql).catch(() => ({ rows: [] as Row[] }))).rows;
  return {
    compileOptions: (await safe('PRAGMA compile_options')).map((r) => s(Object.values(r)[0])),
    functions: (
      await safe('SELECT DISTINCT name, builtin, type, narg FROM pragma_function_list ORDER BY name')
    ).map((r) => ({
      name: s(r.name),
      builtin: Boolean(Number(r.builtin)),
      type: s(r.type),
      args: Number(r.narg),
    })),
    modules: (await safe('SELECT name FROM pragma_module_list ORDER BY name')).map((r) => s(r.name)),
  };
}
