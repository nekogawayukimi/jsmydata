import { createReadStream } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { IMPORT_FORMATS, resolveOptions, type Engine, type ImportOptions } from '@jsmydata/shared';
import { getDialect, type Connection } from '@jsmydata/sql';
import { firstKeyword, splitStatements, StatementStream } from '@jsmydata/sql/analyze';
import { Unzip, UnzipInflate, unzipSync, strFromU8 } from 'fflate';
import iconv from 'iconv-lite';
import unbzip2 from 'unbzip2-stream';
import { CsvParser, type CsvRow } from './csv.js';
import { JobCancelled, type Job } from './jobs.js';

export class ImportError extends Error {
  constructor(
    message: string,
    readonly sql?: string,
  ) {
    super(message);
  }
}

type Compression = 'none' | 'gzip' | 'bzip2' | 'zip';

async function detectCompression(path: string): Promise<Compression> {
  const fh = await open(path, 'r');
  try {
    const b = Buffer.alloc(4);
    await fh.read(b, 0, 4, 0);
    if (b[0] === 0x1f && b[1] === 0x8b) return 'gzip';
    if (b.toString('latin1', 0, 3) === 'BZh') return 'bzip2';
    if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return 'zip';
    return 'none';
  } finally {
    await fh.close();
  }
}

/** Flux d'octets décompressés ; la progression suit les octets lus du fichier téléversé. */
async function openBytes(
  path: string,
  job: Job,
  zipIsData = false,
): Promise<{ stream: Readable; innerName: string | null }> {
  // ODS : l'archive zip est le format lui-même.
  const detected = await detectCompression(path);
  const compression = zipIsData && detected === 'zip' ? 'none' : detected;
  const raw = createReadStream(path, { highWaterMark: 256 * 1024 });
  raw.on('data', (c) => {
    job.status.bytesRead += c.length;
    job.progress();
  });
  if (compression === 'gzip') return { stream: raw.pipe(createGunzip()), innerName: null };
  if (compression === 'bzip2') return { stream: raw.pipe(unbzip2()), innerName: null };
  if (compression === 'none') return { stream: raw, innerName: null };
  // Zip : premier fichier de l'archive (comme phpMyAdmin).
  const out = new PassThrough();
  let innerName: string | null = null;
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  let picked = false;
  await new Promise<void>((resolve, reject) => {
    unzip.onfile = (file) => {
      if (picked || file.name.endsWith('/')) return;
      picked = true;
      innerName = file.name;
      file.ondata = (err, data, final) => {
        if (err) return out.destroy(err);
        if (!out.write(Buffer.from(data))) raw.pause();
        if (final) out.end();
      };
      file.start();
      resolve();
    };
    out.on('drain', () => raw.resume());
    raw.on('data', (c) => unzip.push(new Uint8Array(c as Buffer)));
    raw.on('end', () => {
      unzip.push(new Uint8Array(0), true);
      if (!picked) reject(new ImportError("L'archive zip ne contient aucun fichier."));
      else if (!out.writableEnded) out.end();
    });
    raw.on('error', reject);
  });
  return { stream: out, innerName };
}

async function* openText(path: string, charset: string, job: Job): AsyncGenerator<string> {
  const { stream } = await openBytes(path, job);
  const cs = (charset || 'utf-8').toLowerCase();
  if (!iconv.encodingExists(cs)) throw new ImportError(`Jeu de caractères inconnu : ${charset}`);
  const decoded = stream.pipe(iconv.decodeStream(cs));
  for await (const chunk of decoded) {
    if (job.cancelled) throw new JobCancelled();
    yield chunk as string;
  }
}

async function readAllBytes(path: string, job: Job, zipIsData = false): Promise<Buffer> {
  const { stream } = await openBytes(path, job, zipIsData);
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

// ------------------------------------------------------------------------------------------ SQL

export interface ImportContext {
  conn: Connection;
  job: Job;
  opts: ImportOptions;
  file: { path: string; name: string };
}

const MYSQL_COMPAT = new Set(['ANSI', 'DB2', 'MAXDB', 'MSSQL', 'ORACLE', 'POSTGRESQL', 'TRADITIONAL']);

async function importSql(c: ImportContext) {
  const { conn, job, opts } = c;
  const engine = conn.engine;
  const o = resolveOptions(IMPORT_FORMATS.sql.options, opts.options, engine);
  const exec = (sql: string, withDb = engine !== 'mysql') =>
    conn.execute(sql, withDb ? { database: opts.db, schema: opts.schema } : {});
  if (engine === 'mysql') {
    if (opts.db) await conn.execute(`USE ${getDialect('mysql').quoteIdent(opts.db)}`);
    const modes = [
      o.noAutoValueOnZero ? 'NO_AUTO_VALUE_ON_ZERO' : '',
      MYSQL_COMPAT.has(String(o.compatibility)) ? String(o.compatibility) : '',
    ]
      .filter(Boolean)
      .join(',');
    if (modes) await exec(`SET SQL_MODE = '${modes}'`);
  }
  const splitter = new StatementStream(engine);
  const skip = Math.max(0, opts.skip ?? 0);
  let n = 0;
  let warnedMeta = false;
  const run = async (sql: string) => {
    if (job.cancelled) throw new JobCancelled();
    n++;
    if (n <= skip) {
      job.status.position = n;
      return;
    }
    let text = sql;
    // Commandes de psql (\connect, \.) : sans équivalent hors du client en ligne de commande.
    if (/^\\/m.test(text)) {
      const kept = text.split('\n').filter((l) => !/^\\/.test(l));
      if (!warnedMeta) {
        job.warn('Commandes psql (\\connect…) ignorées.');
        warnedMeta = true;
      }
      text = kept.join('\n').trim();
      if (!text) {
        job.status.position = n;
        return;
      }
    }
    if (/^COPY\s[\s\S]*\bFROM\s+stdin/i.test(text)) {
      throw new ImportError(
        'COPY … FROM stdin (pg_dump) n’est pas pris en charge : exportez avec « pg_dump --inserts » ou depuis JsMyData.',
        text.slice(0, 500),
      );
    }
    try {
      const r = await exec(text);
      if (r.affectedRows && ['INSERT', 'REPLACE'].includes(firstKeyword(text, engine)))
        job.status.rows += r.affectedRows;
    } catch (err) {
      if (job.cancelled) throw new JobCancelled();
      throw new ImportError((err as Error).message, text.length > 2000 ? `${text.slice(0, 2000)}…` : text);
    }
    job.status.statements++;
    job.status.position = n;
    job.progress();
  };
  for await (const chunk of openText(c.file.path, opts.charset ?? 'utf-8', job)) {
    for (const s of splitter.push(chunk)) await run(s.sql);
  }
  for (const s of splitter.end()) await run(s.sql);
}

/** « Désactiver la vérification des clés étrangères » pendant tout l'import (MySQL, SQLite). */
async function foreignKeys(conn: Connection, on: boolean) {
  if (conn.engine === 'mysql') await conn.execute(`SET FOREIGN_KEY_CHECKS = ${on ? 1 : 0}`);
  else if (conn.engine === 'sqlite') await conn.execute(`PRAGMA foreign_keys = ${on ? 'ON' : 'OFF'}`);
}

// ------------------------------------------------------------------------------------ Lignes

/** Détection des types (comme phpMyAdmin) pour créer une table à partir de données importées. */
export class TypeDetector {
  private cols: {
    int: boolean;
    big: boolean;
    dec: boolean;
    text: boolean;
    intDigits: number;
    scale: number;
    len: number;
  }[] = [];
  add(row: CsvRow) {
    row.forEach((v, i) => {
      const c = (this.cols[i] ??= {
        int: false,
        big: false,
        dec: false,
        text: false,
        intDigits: 1,
        scale: 0,
        len: 0,
      });
      if (v === null || v === '') return;
      c.len = Math.max(c.len, [...v].length);
      if (/^-?\d{1,18}$/.test(v)) {
        c.int = true;
        if (Math.abs(Number(v)) > 2147483647) c.big = true;
        c.intDigits = Math.max(c.intDigits, v.replace('-', '').length);
      } else if (/^-?\d{1,30}\.\d{1,30}$/.test(v)) {
        c.dec = true;
        const [a, b] = v.replace('-', '').split('.');
        c.intDigits = Math.max(c.intDigits, a!.length);
        c.scale = Math.max(c.scale, b!.length);
      } else c.text = true;
    });
  }
  get width() {
    return this.cols.length;
  }
  /** Colonnes numériques : une chaîne vide y est importée comme NULL. */
  numeric(i: number) {
    const c = this.cols[i];
    return Boolean(c && !c.text && (c.int || c.dec));
  }
  types(engine: Engine, n: number): string[] {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const c = this.cols[i];
      if (!c || (!c.int && !c.dec && !c.text)) {
        out.push(engine === 'sqlite' ? 'TEXT' : engine === 'postgres' ? 'varchar(10)' : 'VARCHAR(10)');
      } else if (!c.text && c.dec) {
        const p = Math.min(65, c.intDigits + c.scale);
        const s = Math.min(30, c.scale);
        out.push(
          engine === 'sqlite'
            ? 'NUMERIC'
            : engine === 'postgres'
              ? `numeric(${p},${s})`
              : `DECIMAL(${p},${s})`,
        );
      } else if (!c.text && c.int) {
        out.push(
          engine === 'sqlite'
            ? 'INTEGER'
            : engine === 'postgres'
              ? c.big
                ? 'bigint'
                : 'integer'
              : c.big
                ? 'BIGINT'
                : 'INT',
        );
      } else {
        const len = Math.max(1, c.len);
        out.push(
          engine === 'sqlite'
            ? 'TEXT'
            : len > (engine === 'postgres' ? 10485760 : 255)
              ? 'TEXT'
              : engine === 'postgres'
                ? `varchar(${len})`
                : `VARCHAR(${len})`,
        );
      }
    }
    return out;
  }
}

type InsertMode = 'insert' | 'replace' | 'ignore';

/** Insertion par lots paramétrés dans une table existante. */
class Loader {
  private batch: (string | null)[][] = [];
  private readonly perInsert: number;
  private conflict = '';
  private ready: Promise<void>;

  constructor(
    private readonly conn: Connection,
    private readonly target: { db: string; schema?: string; table: string },
    private readonly columns: string[],
    private readonly mode: InsertMode,
    private readonly job: Job,
    private readonly emptyAsNull: boolean[] = [],
  ) {
    this.perInsert = Math.max(1, Math.min(500, Math.floor(30000 / Math.max(1, columns.length))));
    this.ready = this.prepare();
  }

  private async prepare() {
    if (this.conn.engine !== 'postgres' || this.mode === 'insert') return;
    if (this.mode === 'ignore') {
      this.conflict = ' ON CONFLICT DO NOTHING';
      return;
    }
    const keys = await this.conn.uniqueKeys(this.target.db, this.target.table, this.target.schema);
    const pk = keys[0];
    const d = getDialect('postgres');
    const set = this.columns.filter((c) => !pk?.includes(c));
    this.conflict =
      pk && set.length
        ? ` ON CONFLICT (${pk.map((k) => d.quoteIdent(k)).join(', ')}) DO UPDATE SET ${set.map((c) => `${d.quoteIdent(c)} = EXCLUDED.${d.quoteIdent(c)}`).join(', ')}`
        : ' ON CONFLICT DO NOTHING';
  }

  async add(row: (string | null)[]) {
    const n = this.columns.length;
    const r =
      row.length === n
        ? row
        : row.length > n
          ? row.slice(0, n)
          : [...row, ...Array<null>(n - row.length).fill(null)];
    this.batch.push(
      this.emptyAsNull.length ? r.map((v, i) => (v === '' && this.emptyAsNull[i] ? null : v)) : r,
    );
    if (this.batch.length >= this.perInsert) await this.flush();
  }

  async flush() {
    await this.ready;
    if (!this.batch.length) return;
    if (this.job.cancelled) throw new JobCancelled();
    const e = this.conn.engine;
    const d = getDialect(e);
    const rows = this.batch;
    this.batch = [];
    const verb =
      this.mode === 'replace'
        ? e === 'mysql'
          ? 'REPLACE INTO'
          : e === 'sqlite'
            ? 'INSERT OR REPLACE INTO'
            : 'INSERT INTO'
        : this.mode === 'ignore'
          ? e === 'mysql'
            ? 'INSERT IGNORE INTO'
            : e === 'sqlite'
              ? 'INSERT OR IGNORE INTO'
              : 'INSERT INTO'
          : 'INSERT INTO';
    let p = 0;
    const tuples = rows.map(() => `(${this.columns.map(() => d.placeholder(++p)).join(', ')})`).join(', ');
    const sql = `${verb} ${d.qualify(this.target.db, this.target.table, this.target.schema)} (${this.columns.map((c) => d.quoteIdent(c)).join(', ')}) VALUES ${tuples}${this.conflict}`;
    try {
      await this.conn.execute(sql, {
        database: this.target.db,
        schema: this.target.schema,
        params: rows.flat(),
      });
    } catch (err) {
      if (this.job.cancelled) throw new JobCancelled();
      const first = rows[0]!.map((v) => (v === null ? 'NULL' : JSON.stringify(v))).join(', ');
      throw new ImportError(
        (err as Error).message,
        `${sql.slice(0, sql.indexOf(' VALUES ') + 8)}(${first}) …`,
      );
    }
    this.job.status.rows += rows.length;
    this.job.status.statements++;
    this.job.status.position += rows.length;
    this.job.progress();
  }
}

/** Nom de table libre dans la base : « nom », « nom_2 »… */
async function freeTableName(
  conn: Connection,
  db: string,
  schema: string | undefined,
  wanted: string,
): Promise<string> {
  const base = (wanted.trim() || 'TABLE 1').slice(0, 60);
  const existing = new Set((await conn.listTables(db, schema)).map((t) => t.name.toLowerCase()));
  if (!existing.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!existing.has(`${base}_${i}`.toLowerCase())) return `${base}_${i}`;
}

/** Noms de colonnes uniques et non vides (« COL 1 »… comme phpMyAdmin). */
function columnNames(header: CsvRow | null, width: number): string[] {
  const used = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < width; i++) {
    let name = (header?.[i] ?? '').trim().slice(0, 64) || `COL ${i + 1}`;
    while (used.has(name.toLowerCase())) name = `${name}_`;
    used.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

async function createTable(
  c: ImportContext,
  name: string,
  columns: string[],
  types: string[],
): Promise<string> {
  const { conn, opts } = c;
  const d = getDialect(conn.engine);
  const table = await freeTableName(conn, opts.db!, opts.schema, name);
  const cols = columns.map((col, i) => `${d.quoteIdent(col)} ${types[i]}`).join(', ');
  const suffix = conn.engine === 'mysql' ? ' DEFAULT CHARSET=utf8mb4' : '';
  await conn.execute(`CREATE TABLE ${d.qualify(opts.db!, table, opts.schema)} (${cols})${suffix}`, {
    database: opts.db,
    schema: opts.schema,
  });
  c.job.status.created.push(table);
  return table;
}

/**
 * Charge des lignes (CSV, ODS, XML, MediaWiki) : dans la table courante (niveau table) ou dans
 * une nouvelle table dont les colonnes et les types sont déduits des données (niveau base).
 */
async function loadRows(
  c: ImportContext,
  source: () => AsyncIterable<CsvRow>,
  opt: { name: string; headerRow: boolean; mode: InsertMode; columns?: string[]; table?: string },
) {
  const { conn, job, opts } = c;
  const skip = Math.max(0, opts.skip ?? 0);
  let header: CsvRow | null = null;
  let tableName = opt.table ?? opts.table;
  let columns = opt.columns;
  let emptyAsNull: boolean[] = [];

  if (!tableName) {
    // Premier passage : largeur et types.
    const det = new TypeDetector();
    let first = true;
    for await (const row of source()) {
      if (first && opt.headerRow) {
        header = row;
        first = false;
        continue;
      }
      first = false;
      det.add(row);
    }
    const width = Math.max(det.width, header?.length ?? 0);
    if (width === 0) {
      job.warn(`« ${opt.name} » : aucune donnée.`);
      return;
    }
    columns = columnNames(header, width);
    emptyAsNull = columns.map((_, i) => det.numeric(i));
    tableName = await createTable(c, opt.name, columns, det.types(conn.engine, width));
  } else if (!columns?.length) {
    const cols = await conn.listColumns(opts.db!, tableName, opts.schema);
    columns = cols.filter((col) => !col.generated).map((col) => col.name);
  }

  const loader = new Loader(
    conn,
    { db: opts.db!, schema: opts.schema, table: tableName },
    columns!,
    opt.mode,
    job,
    emptyAsNull,
  );
  let first = true;
  let seen = 0;
  for await (const row of source()) {
    if (first && opt.headerRow) {
      first = false;
      // Niveau table : la ligne d'en-tête désigne les colonnes cibles si aucune n'est indiquée.
      if (
        opt.table === undefined &&
        opts.table &&
        !opt.columns?.length &&
        row.every((v) => v && columns!.includes(v))
      ) {
        columns = row as string[];
      }
      continue;
    }
    first = false;
    seen++;
    if (seen <= skip) {
      job.status.position = seen;
      continue;
    }
    await loader.add(row);
  }
  await loader.flush();
}

// ------------------------------------------------------------------------------------ CSV

async function importCsv(c: ImportContext) {
  const o = resolveOptions(IMPORT_FORMATS.csv.options, c.opts.options, c.conn.engine);
  const source = async function* () {
    const parser = new CsvParser({
      separator: String(o.separator),
      enclosure: String(o.enclosure),
      escape: String(o.escape),
      terminator: String(o.terminator),
      nullAs: String(o.nullAs ?? ''),
    });
    for await (const chunk of openText(c.file.path, c.opts.charset ?? 'utf-8', c.job)) {
      for (const row of parser.push(chunk)) yield row;
    }
    for (const row of parser.end()) yield row;
  };
  const cols = String(o.columns ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  await loadRows(c, source, {
    name: tableNameFromFile(c.file.name),
    headerRow: Boolean(o.firstRowHeaders),
    mode: o.replace ? 'replace' : o.ignoreDuplicates ? 'ignore' : 'insert',
    columns: cols.length ? cols : undefined,
  });
}

export function tableNameFromFile(name: string): string {
  let n = basename(name);
  for (let i = 0; i < 3; i++) {
    const ext = extname(n);
    if (/^\.(gz|bz2|zip|csv|txt|tsv|ods|xml|mediawiki)$/i.test(ext)) n = n.slice(0, -ext.length);
  }
  return n.replace(/[^\p{L}\p{N}_ -]+/gu, '_').trim() || 'TABLE 1';
}

// ------------------------------------------------------------------------------------ ODS

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decodeXml(m[1]!) : null;
};

/** Feuilles d'un classeur OpenDocument : valeurs typées lues dans les attributs office:value. */
export function parseOds(
  data: Uint8Array,
  o: { percentAsText: boolean; currencyAsText: boolean; emptyRows: boolean },
) {
  const files = unzipSync(data, { filter: (f) => f.name === 'content.xml' });
  const content = files['content.xml'];
  if (!content) throw new ImportError('Fichier ODS invalide (content.xml absent).');
  const xmlText = strFromU8(content);
  const sheets: { name: string; rows: CsvRow[] }[] = [];
  const tableRe = /<table:table\s[^>]*?table:name="([^"]*)"[^>]*>([\s\S]*?)<\/table:table>/g;
  let tm: RegExpExecArray | null;
  while ((tm = tableRe.exec(xmlText))) {
    const rows: CsvRow[] = [];
    const rowRe = /<table:table-row(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/table:table-row>)/g;
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(tm[2]!))) {
      const rowRepeat = Math.min(Number(attr(rm[1] ?? '', 'table:number-rows-repeated') ?? 1), 10000);
      const cells: CsvRow = [];
      const cellRe =
        /<table:(?:covered-)?table-cell(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(rm[2] ?? ''))) {
        const a = cm[1] ?? '';
        const repeat = Math.min(Number(attr(a, 'table:number-columns-repeated') ?? 1), 1024);
        const type = attr(a, 'office:value-type');
        const text = (cm[2] ?? '')
          .split(/<\/text:p>\s*<text:p[^>]*>/)
          .join('\n')
          .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_, n: string) => ' '.repeat(Number(n ?? 1)))
          .replace(/<text:line-break\s*\/>/g, '\n')
          .replace(/<text:tab\s*\/>/g, '\t')
          .replace(/<[^>]+>/g, '');
        let v: string | null = decodeXml(text);
        if (
          type === 'float' ||
          (type === 'percentage' && !o.percentAsText) ||
          (type === 'currency' && !o.currencyAsText)
        )
          v = attr(a, 'office:value') ?? v;
        else if (type === 'date') v = attr(a, 'office:date-value') ?? v;
        else if (type === 'time') v = attr(a, 'office:time-value') ?? v;
        else if (type === 'boolean') v = attr(a, 'office:boolean-value') === 'true' ? '1' : '0';
        else if (!type) v = text ? v : null;
        for (let i = 0; i < repeat; i++) cells.push(v);
      }
      while (cells.length && cells[cells.length - 1] === null) cells.pop();
      for (let i = 0; i < rowRepeat; i++) rows.push(cells);
    }
    while (rows.length && rows[rows.length - 1]!.length === 0) rows.pop();
    sheets.push({ name: decodeXml(tm[1]!), rows: o.emptyRows ? rows : rows.filter((r) => r.length) });
  }
  return sheets;
}

async function importOds(c: ImportContext) {
  const o = resolveOptions(IMPORT_FORMATS.ods.options, c.opts.options, c.conn.engine);
  const sheets = parseOds(await readAllBytes(c.file.path, c.job, true), {
    percentAsText: Boolean(o.percentAsText),
    currencyAsText: Boolean(o.currencyAsText),
    emptyRows: Boolean(o.emptyRows),
  });
  const list = c.opts.table ? sheets.slice(0, 1) : sheets;
  for (const sheet of list) {
    await loadRows(
      c,
      async function* () {
        yield* sheet.rows;
      },
      { name: sheet.name, headerRow: Boolean(o.firstRowHeaders), mode: 'insert' },
    );
  }
}

// ------------------------------------------------------------------------------------ XML

/** Export XML de JsMyData / phpMyAdmin : schémas de structure et lignes <table name>. */
export function parseXmlExport(text: string) {
  const structures: string[] = [];
  const sRe = /<pma:(table|view|trigger|procedure|function|event)\s+name="[^"]*">([\s\S]*?)<\/pma:\1>/g;
  let m: RegExpExecArray | null;
  while ((m = sRe.exec(text))) {
    const sql = decodeXml(m[2]!.replace(/^\s+/gm, '').trim());
    if (sql) structures.push(sql);
  }
  const databases: { name: string; tables: Map<string, { columns: string[]; rows: CsvRow[] }> }[] = [];
  const dbRe = /<database\s+name="([^"]*)">([\s\S]*?)<\/database>/g;
  while ((m = dbRe.exec(text))) {
    const tables = new Map<string, { columns: string[]; rows: CsvRow[] }>();
    const rowRe = /<table\s+name="([^"]*)">([\s\S]*?)<\/table>/g;
    let r: RegExpExecArray | null;
    while ((r = rowRe.exec(m[2]!))) {
      const name = decodeXml(r[1]!);
      const t = tables.get(name) ?? { columns: [], rows: [] };
      tables.set(name, t);
      const values = new Map<string, string | null>();
      const colRe = /<column\s+name="([^"]*)"(\s+null="true")?\s*(?:\/>|>([\s\S]*?)<\/column>)/g;
      let cm: RegExpExecArray | null;
      while ((cm = colRe.exec(r[2]!))) {
        const col = decodeXml(cm[1]!);
        if (!t.columns.includes(col)) t.columns.push(col);
        values.set(col, cm[2] ? null : decodeXml(cm[3] ?? ''));
      }
      t.rows.push(t.columns.map((col) => (values.has(col) ? values.get(col)! : null)));
    }
    databases.push({ name: decodeXml(m[1]!), tables });
  }
  return { structures, databases };
}

async function importXml(c: ImportContext) {
  const { conn, job, opts } = c;
  const text = iconv.decode(await readAllBytes(c.file.path, job), opts.charset ?? 'utf-8');
  const parsed = parseXmlExport(text);
  const target = { ...c, opts: { ...opts } };
  if (opts.scope === 'server') {
    const first = parsed.databases[0]?.name;
    if (!first) throw new ImportError('Aucune base dans le fichier XML.');
    if (conn.engine !== 'mysql')
      throw new ImportError(
        'Import XML au niveau serveur : MySQL / MariaDB seulement ; importez-le depuis une base.',
      );
    await conn.execute(`CREATE DATABASE IF NOT EXISTS ${getDialect('mysql').quoteIdent(first)}`);
    target.opts.db = first;
  }
  if (!target.opts.db) throw new ImportError('Base de données requise.');
  const existing = new Set((await conn.listTables(target.opts.db, target.opts.schema)).map((t) => t.name));
  for (const sql of parsed.structures) {
    const name =
      /CREATE\s+(?:TABLE|(?:OR\s+REPLACE\s+)?(?:\w+=\S+\s+)*VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"]?[^`"\s.]+[`"]?\.)?[`"]?([^`"\s(]+)/i.exec(
        sql,
      )?.[1];
    if (name && existing.has(name)) continue;
    for (const stmt of splitStatements(sql, conn.engine)) {
      try {
        await conn.execute(stmt.sql, { database: target.opts.db, schema: target.opts.schema });
        job.status.statements++;
      } catch (err) {
        throw new ImportError((err as Error).message, stmt.sql);
      }
    }
    if (name) existing.add(name);
  }
  for (const db of parsed.databases.slice(0, 1)) {
    for (const [name, t] of db.tables) {
      if (job.cancelled) throw new JobCancelled();
      await loadRows(
        target,
        async function* () {
          yield* t.rows;
        },
        {
          name,
          headerRow: false,
          mode: 'insert',
          columns: t.columns,
          table: existing.has(name) ? name : undefined,
        },
      );
    }
  }
}

// ------------------------------------------------------------------------------------ MediaWiki

export function parseMediaWiki(text: string) {
  const tables: { name: string; header: string[] | null; rows: CsvRow[] }[] = [];
  const re = /\{\|([\s\S]*?)\n\|\}/g;
  let m: RegExpExecArray | null;
  const clean = (s: string) =>
    s
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/&#124;/g, '|')
      .trim();
  while ((m = re.exec(text))) {
    const lines = m[1]!.split('\n');
    let name = `TABLE ${tables.length + 1}`;
    let header: string[] | null = null;
    const rows: CsvRow[] = [];
    let current: string[] | null = null;
    const pushRow = () => {
      if (current && current.length) rows.push(current);
      current = null;
    };
    for (const raw of lines.slice(1)) {
      const line = raw.trim();
      if (line.startsWith('|+')) name = clean(line.slice(2).replace(/'''/g, ''));
      else if (line.startsWith('|-')) {
        pushRow();
        current = [];
      } else if (line.startsWith('!')) {
        header = line
          .slice(1)
          .split('!!')
          .map((h) => clean(h.includes('|') && !h.includes('||') ? h.split('|').pop()! : h));
        current = null;
      } else if (line.startsWith('|')) {
        current ??= [];
        current.push(...line.slice(1).split('||').map(clean));
      }
    }
    pushRow();
    tables.push({ name, header, rows });
  }
  return tables;
}

async function importMediaWiki(c: ImportContext) {
  const text = iconv.decode(await readAllBytes(c.file.path, c.job), c.opts.charset ?? 'utf-8');
  const tables = parseMediaWiki(text);
  if (!tables.length) throw new ImportError('Aucun tableau MediaWiki ({| … |}) dans le fichier.');
  for (const t of c.opts.table ? tables.slice(0, 1) : tables) {
    await loadRows(
      c,
      async function* () {
        if (t.header) yield t.header;
        yield* t.rows;
      },
      { name: t.name, headerRow: Boolean(t.header), mode: 'insert' },
    );
  }
}

// ------------------------------------------------------------------------------------ Entrée

/** Exécute un import complet ; l'état final est porté par la tâche. */
export async function runImport(c: ImportContext): Promise<void> {
  const { job } = c;
  try {
    job.status.bytesTotal ||= (await stat(c.file.path)).size;
    if (c.opts.disableForeignKeys) await foreignKeys(c.conn, false);
    switch (c.opts.format) {
      case 'sql':
        await importSql(c);
        break;
      case 'csv':
        await importCsv(c);
        break;
      case 'ods':
        await importOds(c);
        break;
      case 'xml':
        await importXml(c);
        break;
      case 'mediawiki':
        await importMediaWiki(c);
        break;
      default:
        throw new ImportError(`Format d'import non pris en charge : ${String(c.opts.format)}`);
    }
    job.status.bytesRead = job.status.bytesTotal;
    job.finish('done');
  } catch (err) {
    if (err instanceof JobCancelled || job.cancelled) {
      job.finish('cancelled', { message: 'Import annulé.', position: job.status.position });
      return;
    }
    const e = err as ImportError;
    job.finish('error', { message: e.message, sql: e.sql, position: job.status.position });
  }
}

export async function readSmall(path: string) {
  return readFile(path);
}
