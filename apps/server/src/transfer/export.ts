import type { Writable } from 'node:stream';
import { createGzip } from 'node:zlib';
import {
  EXPORT_FORMATS,
  expandFilename,
  resolveOptions,
  type ColumnInfo,
  type ExportRequest,
  type StructureOrData,
} from '@jsmydata/shared';
import type { Connection } from '@jsmydata/sql';
import { HttpError } from '../errors.js';
import { listTables, normalizeRow, readRows, type Cell, type TableMeta } from './data.js';
import { createWriter, type FormatWriter, type WriterContext } from './formats.js';
import { encoderFor, streamSink, ZipArchive, type Sink } from './sink.js';
import { orderViews, SqlDump } from './sqldump.js';

export interface ExportMeta {
  /** Nom du serveur (modèle @SERVER@ et en-tête des dumps). */
  host: string;
  lang: 'fr' | 'en';
}

interface Item {
  meta: TableMeta;
  structure: boolean;
  data: boolean;
}

interface Group {
  db: string;
  schema?: string;
  items: Item[];
  /** Toutes les tables de la base / du schéma sont exportées (séquences indépendantes, etc.). */
  all: boolean;
}

/** Options complètes : défauts du format, puis choix de l'utilisateur (sauf méthode rapide). */
export function exportOptions(req: ExportRequest, engine: Connection['engine']) {
  const def = EXPORT_FORMATS[req.format];
  if (!def) throw new HttpError(400, 'BAD_FORMAT', `Format d'export inconnu : ${String(req.format)}`);
  const o = resolveOptions(def.options, req.quick ? {} : req.options, engine);
  // CREATE DATABASE / USE : par défaut au niveau serveur seulement (comme phpMyAdmin).
  if (req.format === 'sql' && (req.quick || req.options?.createDatabase === undefined))
    o.createDatabase = req.scope === 'server';
  return o;
}

const want = (what: StructureOrData | undefined, def: { structure: boolean; data: boolean }) => ({
  structure: def.structure && what !== 'data',
  data: def.data && what !== 'structure',
});

/** Bases, schémas et tables à exporter, dans l'ordre (tables puis vues). */
export async function planExport(conn: Connection, req: ExportRequest): Promise<Group[]> {
  const def = EXPORT_FORMATS[req.format];
  const w = want(req.what ?? 'both', def);
  const maxBytes = (req.output?.skipLargerThanMb ?? 0) * 1048576;
  const groups: Group[] = [];

  const schemasOf = async (db: string): Promise<(string | undefined)[]> => {
    if (conn.engine !== 'postgres') return [undefined];
    if (req.schema) return [req.schema];
    return (await conn.listSchemas(db)).filter((s) => !s.system).map((s) => s.name);
  };

  const build = async (
    db: string,
    schema: string | undefined,
    pick?: Map<string, { structure: boolean; data: boolean }>,
  ) => {
    const all = await listTables(conn, db, schema);
    const chosen = pick ? all.filter((t) => pick.has(t.name)) : all;
    const sized = chosen.filter(
      (t) => !maxBytes || (t.info?.dataLength ?? 0) + (t.info?.indexLength ?? 0) <= maxBytes,
    );
    const items: Item[] = sized.map((meta) => {
      const p = pick?.get(meta.name);
      return {
        meta,
        structure: (p?.structure ?? true) && w.structure,
        data: (p?.data ?? true) && w.data && (meta.kind === 'table' || req.format !== 'sql'),
      };
    });
    // Vues après les tables, dans l'ordre de leurs dépendances.
    const tables = items.filter((i) => i.meta.kind === 'table');
    const views = items.filter((i) => i.meta.kind !== 'table');
    if (views.length > 1 && req.format === 'sql') {
      const defs = await Promise.all(
        views.map(async (v) => ({
          name: v.meta.name,
          definition: await conn.showCreate(db, v.meta.name, schema).catch(() => ''),
        })),
      );
      const order = orderViews(defs);
      views.sort((a, b) => order.indexOf(a.meta.name) - order.indexOf(b.meta.name));
    }
    groups.push({ db, schema, items: [...tables, ...views], all: !pick && sized.length === all.length });
  };

  if (req.scope === 'server') {
    const dbs = req.databases?.length
      ? req.databases
      : (await conn.listDatabases()).filter((d) => !d.system).map((d) => d.name);
    for (const db of dbs) for (const s of await schemasOf(db)) await build(db, s);
  } else {
    if (!req.db) throw new HttpError(400, 'DB_REQUIRED', 'Base de données requise.');
    const pick = req.tables?.length
      ? new Map(req.tables.map((t) => [t.name, { structure: t.structure, data: t.data }]))
      : undefined;
    for (const s of await schemasOf(req.db)) await build(req.db, s, pick);
  }
  if (!req.sql && groups.every((g) => g.items.length === 0))
    throw new HttpError(400, 'NOTHING_TO_EXPORT', 'Aucune table à exporter.');
  return groups;
}

/** Colonnes d'un résultat de requête : lues sur le premier lot. */
async function queryParts(conn: Connection, sql: string, db?: string, schema?: string) {
  const it = conn.iterate(sql, { database: db, schema })[Symbol.asyncIterator]();
  const first = await it.next();
  const fields = first.done ? [] : first.value.fields;
  const columns: ColumnInfo[] = fields.map((f, i) => ({
    position: i + 1,
    name: f.name,
    type: f.type ?? '',
    nullable: true,
    default: null,
    primaryKey: false,
  }));
  async function* rows(): AsyncGenerator<Cell[][]> {
    if (!first.done && first.value.rows.length) yield first.value.rows.map(normalizeRow);
    for (;;) {
      const n = await it.next();
      if (n.done) break;
      if (n.value.rows.length) yield n.value.rows.map(normalizeRow);
    }
  }
  return { columns, rows: rows() };
}

export interface ExportDestination {
  /** Flux de sortie (réponse HTTP, fichier) ; null : la sortie est fournie par `sink`. */
  stream: Writable;
}

/** Nom du fichier produit (avec l'extension de compression). */
export function exportFilename(req: ExportRequest, host: string, perDatabaseZip = false): string {
  const def = EXPORT_FORMATS[req.format];
  const tpl =
    req.output?.filenameTemplate?.trim() ||
    (req.scope === 'server' ? '@SERVER@' : req.scope === 'database' ? '@DATABASE@' : '@TABLE@');
  const table = req.tables?.[0]?.name ?? '';
  const base = expandFilename(tpl, { server: host, database: req.db ?? '', table });
  const compression = req.output?.compression ?? 'none';
  if (compression === 'zip' || req.output?.perTable || perDatabaseZip) return `${base}.zip`;
  return `${base}.${def.ext}${compression === 'gzip' ? '.gz' : ''}`;
}

/** PostgreSQL au niveau serveur : un fichier SQL par base (pas de changement de base dans un script). */
export function needsPerDatabaseZip(req: ExportRequest, engine: Connection['engine']): boolean {
  return (
    req.scope === 'server' &&
    engine === 'postgres' &&
    req.format === 'sql' &&
    (req.databases?.length ?? 2) > 1
  );
}

/**
 * Exécute l'export vers un flux. Mémoire bornée : les lignes sont lues par lots et écrites avec
 * contre-pression ; la compression (gzip, zip) est appliquée au fil de l'eau.
 */
export async function runExport(
  conn: Connection,
  req: ExportRequest,
  dest: Writable,
  meta: ExportMeta,
  groups?: Group[],
): Promise<void> {
  const plan = groups ?? (await planExport(conn, req));
  const o = exportOptions(req, conn.engine);
  const def = EXPORT_FORMATS[req.format];
  const compression = req.output?.compression ?? 'none';
  const perDb = needsPerDatabaseZip(req, conn.engine) && plan.length > 0;
  const perTable = Boolean(req.output?.perTable);
  const charset = req.output?.charset;

  const entryName = (vars: { database?: string; table?: string }) =>
    `${expandFilename(req.output?.filenameTemplate?.trim() || (vars.table ? '@TABLE@' : '@DATABASE@'), { server: meta.host, ...vars })}.${def.ext}`;

  if (perTable || perDb || compression === 'zip') {
    const zip = new ZipArchive(dest);
    if (perTable) {
      for (const g of plan) {
        for (const item of g.items) {
          await exportUnit(
            conn,
            req,
            o,
            (enc) => zip.entry(entryName({ database: g.db, table: item.meta.name }), enc),
            [{ ...g, items: [item] }],
            meta,
            charset,
          );
        }
      }
    } else if (perDb) {
      const dbs = [...new Set(plan.map((g) => g.db))];
      for (const db of dbs) {
        await exportUnit(
          conn,
          req,
          o,
          (enc) => zip.entry(entryName({ database: db }), enc),
          plan.filter((g) => g.db === db),
          meta,
          charset,
        );
      }
    } else {
      const name = exportFilename(req, meta.host).replace(/\.zip$/, `.${def.ext}`);
      await exportUnit(conn, req, o, (enc) => zip.entry(name, enc), plan, meta, charset);
    }
    await zip.finish();
    return;
  }
  if (compression === 'gzip') {
    const gz = createGzip();
    gz.pipe(dest);
    await exportUnit(conn, req, o, (enc) => streamSink(gz, enc), plan, meta, charset);
    await new Promise<void>((res, rej) => {
      dest.once('finish', res);
      dest.once('error', rej);
    });
    return;
  }
  await exportUnit(conn, req, o, (enc) => streamSink(dest, enc), plan, meta, charset);
}

/** Un fichier d'export complet (en-tête, bases, tables, pied). */
async function exportUnit(
  conn: Connection,
  req: ExportRequest,
  o: Record<string, string | number | boolean>,
  open: (encode: ReturnType<typeof encoderFor>) => Sink,
  plan: Group[],
  meta: ExportMeta,
  charset?: string,
): Promise<void> {
  const range = req.scope === 'table' && req.rows ? req.rows : undefined;
  if (req.format === 'sql') {
    const out = open(encoderFor(charset));
    const dump = new SqlDump(conn, o, out, meta);
    await dump.header();
    if (req.sql) {
      const name = req.tables?.[0]?.name ?? 'resultat';
      const t: TableMeta = { db: req.db ?? '', schema: req.schema, name, kind: 'table' };
      const q = await queryParts(conn, req.sql, req.db, req.schema);
      await dump.data(t, q.columns, undefined, q.rows);
    } else {
      for (const g of plan) {
        await dump.database(
          g.db,
          g.schema,
          g.items.map((i) => i.meta),
          g.all,
        );
        for (const item of g.items) {
          if (item.structure) await dump.structure(item.meta);
          if (item.data)
            await dump.data(item.meta, await conn.listColumns(g.db, item.meta.name, g.schema), range);
        }
        await dump.afterTables(
          g.db,
          g.schema,
          g.items.map((i) => i.meta),
        );
      }
    }
    await dump.footer();
    await out.end();
    return;
  }

  // Le jeu de caractères imposé par le format (Excel Mac) n'est connu qu'avec le rédacteur.
  const ctx: WriterContext = {
    conn,
    engine: conn.engine,
    o,
    lang: meta.lang,
    host: meta.host,
    out: {
      write: (c) => sink.write(c),
      end: () => sink.end(),
    },
  };
  const writer: FormatWriter = createWriter(req.format, ctx);
  const sink = open(encoderFor(writer.binary ? 'utf-8' : (writer.charset ?? charset)));
  await writer.begin();
  if (req.sql) {
    const name = req.tables?.[0]?.name ?? 'resultat';
    const t: TableMeta = { db: req.db ?? '', schema: req.schema, name, kind: 'table' };
    await writer.database(t.db, t.schema, [{ meta: t, structure: false }]);
    const q = await queryParts(conn, req.sql, req.db, req.schema);
    await writer.table(t, q.columns, { structure: false, rows: q.rows });
  } else {
    for (const g of plan) {
      await writer.database(
        g.db,
        g.schema,
        g.items.map((i) => ({ meta: i.meta, structure: i.structure })),
      );
      for (const item of g.items) {
        if (!item.structure && !item.data) continue;
        const columns = await conn.listColumns(g.db, item.meta.name, g.schema);
        await writer.table(item.meta, columns, {
          structure: item.structure,
          rows: item.data ? readRows(conn, item.meta, columns, range) : null,
        });
      }
    }
  }
  await writer.end();
  await sink.end();
}
