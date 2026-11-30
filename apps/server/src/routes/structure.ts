import {
  columnInfoToDef,
  type ColumnDef,
  type CreateTableRequest,
  type StructureResponse,
  type TableMaintenance,
} from '@jsmydata/shared';
import {
  addColumns,
  addForeignKey,
  alterDatabase,
  alterTableOptions,
  changeColumn,
  copyTable,
  createDatabase,
  createIndex,
  createSchema,
  createTable,
  createView,
  DialectError,
  dropColumns,
  dropDatabase,
  dropForeignKey,
  dropIndex,
  dropRelation,
  dropSchema,
  maintenance,
  moveColumn,
  orderTableBy,
  q,
  refreshMaterializedView,
  renameIndex,
  renameTable,
  tableSql,
  truncateTable,
  type AlterPlan,
  type Connection,
  type ForeignKeyDef,
  type TableRef,
} from '@jsmydata/sql';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Context } from '../context.js';
import { HttpError } from '../errors.js';
import { serializeCell } from './data.js';
import { assertDbAllowed, filterDatabases, schemaOf } from './navigation.js';

/* ------------------------------- schémas ------------------------------- */

const name = z.string().min(1).max(128);
const fkAction = z.enum(['RESTRICT', 'CASCADE', 'SET NULL', 'NO ACTION', 'SET DEFAULT']);

const columnDef = z.object({
  name,
  type: z.string().min(1).max(64),
  length: z.string().max(2000).optional(),
  unsigned: z.boolean().optional(),
  zerofill: z.boolean().optional(),
  binary: z.boolean().optional(),
  nullable: z.boolean(),
  default: z.object({
    kind: z.enum(['none', 'null', 'value', 'expression', 'current_timestamp']),
    value: z.string().max(10_000).optional(),
  }),
  collation: z.string().max(64).optional(),
  autoIncrement: z.boolean().optional(),
  identity: z.enum(['always', 'by default']).nullable().optional(),
  comment: z.string().max(1024).optional(),
  onUpdateCurrentTimestamp: z.boolean().optional(),
  generated: z
    .object({ expression: z.string().max(10_000), stored: z.boolean() })
    .nullable()
    .optional(),
});

const position = z
  .union([z.object({ first: z.literal(true) }), z.object({ after: name }), z.null()])
  .optional();
const indexKind = z.enum(['PRIMARY', 'UNIQUE', 'INDEX', 'FULLTEXT', 'SPATIAL']);
const preview = { preview: z.boolean().optional() };

const createTableSchema = z.object({
  ...preview,
  name,
  columns: z.array(columnDef).min(1).max(1000),
  indexes: z
    .array(z.object({ kind: indexKind, columns: z.array(name).min(1), name: name.optional() }))
    .optional(),
  comment: z.string().max(2048).optional(),
  engine: z.string().max(64).optional(),
  collation: z.string().max(64).optional(),
  strict: z.boolean().optional(),
  withoutRowid: z.boolean().optional(),
  ifNotExists: z.boolean().optional(),
});

const foreignKey = z.object({
  name: name.optional(),
  columns: z.array(name).min(1),
  refDb: name.optional(),
  refSchema: name.optional(),
  refTable: name,
  refColumns: z.array(name).min(1),
  onDelete: fkAction.optional(),
  onUpdate: fkAction.optional(),
});

const MAINT = [
  'ANALYZE',
  'CHECK',
  'OPTIMIZE',
  'REPAIR',
  'CHECKSUM',
  'FLUSH',
  'VACUUM',
  'REINDEX',
  'INTEGRITY',
] as const;

const tableOp = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('rename'),
    table: name,
    db: name.optional(),
    schema: name.optional(),
    ...preview,
  }),
  z.object({
    action: z.literal('options'),
    comment: z.string().max(2048).optional(),
    engine: z.string().max(64).optional(),
    collation: z.string().max(64).optional(),
    convertColumns: z.boolean().optional(),
    autoIncrement: z.number().int().positive().optional(),
    rowFormat: z.string().max(32).optional(),
    ...preview,
  }),
  z.object({
    action: z.literal('copy'),
    table: name,
    db: name.optional(),
    schema: name.optional(),
    mode: z.enum(['structure', 'data', 'both']),
    dropIfExists: z.boolean().optional(),
    ...preview,
  }),
  z.object({ action: z.literal('maintenance'), op: z.enum(MAINT), ...preview }),
  z.object({ action: z.literal('truncate'), ...preview }),
  z.object({ action: z.literal('drop'), ...preview }),
  z.object({ action: z.literal('order'), column: name, desc: z.boolean().optional(), ...preview }),
  z.object({ action: z.literal('refresh'), ...preview }),
]);

const dbOp = z.discriminatedUnion('action', [
  z.object({ action: z.literal('rename'), name, ...preview }),
  z.object({ action: z.literal('copy'), name, mode: z.enum(['structure', 'data', 'both']), ...preview }),
  z.object({
    action: z.literal('collation'),
    collation: z.string().max(64),
    convertTables: z.boolean().optional(),
    ...preview,
  }),
  z.object({ action: z.literal('comment'), comment: z.string().max(2048), ...preview }),
]);

const bulkSchema = z.object({
  action: z.enum(['drop', 'truncate', 'showCreate', ...MAINT]),
  tables: z.array(name).min(1).max(1000),
  ...preview,
});

const viewSchema = z.object({
  ...preview,
  name,
  select: z.string().min(1).max(1_000_000),
  orReplace: z.boolean().optional(),
  materialized: z.boolean().optional(),
  algorithm: z.enum(['UNDEFINED', 'MERGE', 'TEMPTABLE']).optional(),
  security: z.enum(['DEFINER', 'INVOKER']).optional(),
  checkOption: z.enum(['CASCADED', 'LOCAL']).nullable().optional(),
  columns: z.array(name).optional(),
});

/* ------------------------------- routes ------------------------------- */

export type Exec = { conn: Connection; database?: string; schema?: string };

/**
 * Exécute une suite d'instructions de structure, ou la renvoie sans l'exécuter (aperçu).
 * L'instruction fautive est jointe à l'erreur, comme phpMyAdmin affiche « Requête SQL : … ».
 */
export async function runAll(
  x: Exec,
  sql: string[],
  previewOnly: boolean | undefined,
): Promise<StructureResponse> {
  if (previewOnly) return { sql, executed: false };
  for (const stmt of sql) {
    try {
      await x.conn.execute(stmt, { database: x.database, schema: x.schema });
    } catch (err) {
      if (err instanceof DialectError) Object.assign(err, { sql: stmt });
      throw err;
    }
  }
  return { sql, executed: true };
}

export function structureRoutes(ctx: Context): Router {
  const r = Router();

  const ctxFor = async (req: Request) => {
    const { conn, server } = await ctx.useConnection(req);
    return { conn, server, e: server.engine };
  };
  const tableCtx = async (req: Request) => {
    const base = await ctxFor(req);
    const db = String(req.params.db);
    assertDbAllowed(base.server, db);
    const schema = schemaOf(req.query.schema);
    const ref: TableRef = { db, table: String(req.params.table ?? ''), schema };
    const x: Exec = { conn: base.conn, database: db, schema };
    return { ...base, db, schema, ref, x };
  };

  /* -------------------------- bases et schémas -------------------------- */

  r.get('/srv/:srv/collations', async (req, res) => {
    const { conn } = await ctxFor(req);
    res.json({ collations: await conn.listCollations() });
  });

  r.post('/srv/:srv/databases', async (req, res) => {
    const body = z
      .object({ name, collation: z.string().max(64).optional(), template: name.optional(), ...preview })
      .parse(req.body);
    const { conn, e } = await ctxFor(req);
    if (body.template) await conn.forget(body.template);
    res.json(await runAll({ conn }, [createDatabase(e, body.name, body)], body.preview));
  });

  r.delete('/srv/:srv/databases', async (req, res) => {
    const body = z.object({ names: z.array(name).min(1), ...preview }).parse(req.body);
    const { conn, server, e } = await ctxFor(req);
    for (const n of body.names) assertDbAllowed(server, n);
    for (const n of body.names) await conn.forget(n);
    res.json(
      await runAll(
        { conn },
        body.names.map((n) => dropDatabase(e, n)),
        body.preview,
      ),
    );
  });

  r.post('/srv/:srv/db/:db/schemas', async (req, res) => {
    const body = z.object({ name, owner: name.optional(), ...preview }).parse(req.body);
    const { conn, e, db } = await tableCtx(req);
    if (e !== 'postgres') throw new HttpError(400, 'UNSUPPORTED', 'Les schémas sont propres à PostgreSQL.');
    res.json(await runAll({ conn, database: db }, [createSchema(body.name, body.owner)], body.preview));
  });

  r.delete('/srv/:srv/db/:db/schemas', async (req, res) => {
    const body = z.object({ name, cascade: z.boolean().optional(), ...preview }).parse(req.body);
    const { conn, e, db } = await tableCtx(req);
    if (e !== 'postgres') throw new HttpError(400, 'UNSUPPORTED', 'Les schémas sont propres à PostgreSQL.');
    res.json(
      await runAll({ conn, database: db }, [dropSchema(body.name, Boolean(body.cascade))], body.preview),
    );
  });

  /** Opérations sur la base : renommer, copier, interclassement, commentaire. */
  r.post('/srv/:srv/db/:db/operations', async (req, res) => {
    const op = dbOp.parse(req.body);
    const { conn, server, e, db } = await tableCtx(req);
    if (e === 'sqlite')
      throw new HttpError(
        400,
        'UNSUPPORTED',
        'SQLite : opérations sur la base non disponibles (une base = un fichier).',
      );
    if (
      (op.action === 'rename' || op.action === 'copy') &&
      filterDatabases(server, [{ name: op.name }]).length === 0
    ) {
      throw new HttpError(403, 'DB_HIDDEN', `Base non accessible : ${op.name}`);
    }
    let sql: string[];
    switch (op.action) {
      case 'comment':
        sql = alterDatabase(e, db, { comment: op.comment });
        if (!sql.length)
          throw new HttpError(400, 'UNSUPPORTED', 'Commentaire de base : PostgreSQL uniquement.');
        break;
      case 'collation': {
        sql = alterDatabase(e, db, { collation: op.collation });
        if (!sql.length)
          throw new HttpError(400, 'UNSUPPORTED', 'Interclassement de base : MySQL / MariaDB uniquement.');
        if (op.convertTables) {
          const tables = (await conn.listTables(db)).filter((t) => t.kind === 'table');
          for (const t of tables)
            sql.push(
              ...alterTableOptions(
                e,
                { db, table: t.name },
                { collation: op.collation, convertColumns: true },
              ),
            );
        }
        break;
      }
      case 'rename':
      case 'copy': {
        if (e === 'postgres') {
          if (op.action === 'copy' && op.mode !== 'both') {
            throw new HttpError(
              400,
              'UNSUPPORTED',
              'PostgreSQL copie la base entière (structure et données) depuis un modèle.',
            );
          }
          await conn.forget(db);
          sql =
            op.action === 'rename'
              ? alterDatabase(e, db, { rename: op.name })
              : [createDatabase(e, op.name, { template: db })];
          break;
        }
        sql = await mysqlCopyOrRename(conn, db, op.name, op.action === 'rename' ? 'rename' : op.mode);
        break;
      }
    }
    await conn.forget(db);
    res.json(await runAll({ conn }, sql, op.preview));
  });

  /* ------------------------------ tables ------------------------------ */

  r.post('/srv/:srv/db/:db/tables', async (req, res) => {
    const body = createTableSchema.parse(req.body) as CreateTableRequest & { preview?: boolean };
    const { e, db, schema, x } = await tableCtx(req);
    const sql = createTable(e, { db, schema, table: body.name }, body);
    res.json(await runAll(x, sql, body.preview));
  });

  /** Actions groupées de l'onglet Structure de la base. */
  r.post('/srv/:srv/db/:db/tables/bulk', async (req, res) => {
    const body = bulkSchema.parse(req.body);
    const { conn, e, db, schema, x } = await tableCtx(req);
    const all = await conn.listTables(db, schema);
    const kinds = new Map(all.map((t) => [t.name, t.kind]));
    const missing = body.tables.find((t) => !kinds.has(t));
    if (missing) throw new HttpError(404, 'UNKNOWN_TABLE', `Table introuvable : ${missing}`);
    const refs = body.tables.map((table) => ({ db, schema, table }));
    if (body.action === 'showCreate') {
      const out = [];
      for (const ref of refs) out.push(await conn.showCreate(db, ref.table, schema));
      return res.json({ sql: out, executed: false } satisfies StructureResponse);
    }
    if (body.action === 'drop' || body.action === 'truncate') {
      const sql = refs.map((ref) =>
        body.action === 'drop' ? dropRelation(e, ref, kinds.get(ref.table)!) : truncateTable(e, ref),
      );
      return res.json(await runAll(x, sql, body.preview));
    }
    // Maintenance : chaque table renvoie un rapport (Table, Op, Msg_type, Msg_text pour MySQL).
    const op = body.action as TableMaintenance;
    const sql =
      e === 'sqlite' && op === 'VACUUM'
        ? [maintenance(e, refs[0]!, op)]
        : refs.map((ref) => maintenance(e, ref, op));
    if (body.preview) return res.json({ sql, executed: false });
    const reports = [];
    for (const stmt of sql) {
      const r2 = await conn.execute(stmt, { database: db, schema });
      reports.push({
        sql: stmt,
        fields: r2.fields.map((f) => f.name),
        rows: r2.rows.map((row) => row.map(serializeCell)),
      });
    }
    res.json({ sql, executed: true, reports });
  });

  /** Tout ce que l'onglet Structure affiche, en un appel. */
  r.get('/srv/:srv/db/:db/tables/:table/structure', async (req, res) => {
    const { conn, db, schema, ref } = await tableCtx(req);
    const detail = await conn.tableDetail(db, ref.table, schema);
    if (!detail) throw new HttpError(404, 'UNKNOWN_TABLE', `Table introuvable : ${ref.table}`);
    const [columns, indexes, foreignKeys] = await Promise.all([
      conn.listColumns(db, ref.table, schema),
      detail.kind === 'table' ? conn.listIndexes(db, ref.table, schema) : Promise.resolve([]),
      detail.kind === 'table' ? conn.listForeignKeys(db, ref.table, schema) : Promise.resolve([]),
    ]);
    res.json({ detail, columns, indexes, foreignKeys });
  });

  r.get('/srv/:srv/db/:db/tables/:table/create', async (req, res) => {
    const { conn, db, schema, ref } = await tableCtx(req);
    res.json({ sql: await conn.showCreate(db, ref.table, schema) });
  });

  /** Plan d'une modification : instructions directes, ou reconstruction de la table sous SQLite. */
  const runPlan = async (
    t: Awaited<ReturnType<typeof tableCtx>>,
    plan: AlterPlan,
    rebuild: (spec: SqliteSpec) => SqliteSpec,
    previewOnly?: boolean,
  ) => {
    if ('sql' in plan) return runAll(t.x, plan.sql, previewOnly);
    const sql = await sqliteRebuildPlan(t.conn, t.db, t.ref.table, rebuild);
    return runSqliteRebuild(t.x, sql, previewOnly);
  };

  r.post('/srv/:srv/db/:db/tables/:table/columns', async (req, res) => {
    const body = z
      .object({ columns: z.array(columnDef).min(1).max(500), position, ...preview })
      .parse(req.body);
    const t = await tableCtx(req);
    res.json(
      await runAll(
        t.x,
        addColumns(t.e, t.ref, body.columns as ColumnDef[], body.position ?? null),
        body.preview,
      ),
    );
  });

  r.patch('/srv/:srv/db/:db/tables/:table/columns', async (req, res) => {
    const body = z
      .object({
        changes: z
          .array(z.object({ oldName: name, def: columnDef, position }))
          .min(1)
          .max(500),
        ...preview,
      })
      .parse(req.body);
    const t = await tableCtx(req);
    const current = await t.conn.listColumns(t.db, t.ref.table, t.schema);
    const byName = new Map(current.map((c) => [c.name, columnInfoToDef(t.e, c)]));
    const sql: string[] = [];
    let needRebuild = false;
    for (const ch of body.changes) {
      const old = byName.get(ch.oldName);
      if (!old) throw new HttpError(404, 'UNKNOWN_COLUMN', `Colonne inconnue : ${ch.oldName}`);
      const plan = changeColumn(t.e, t.ref, ch.oldName, ch.def as ColumnDef, old, ch.position ?? null);
      if ('rebuild' in plan) needRebuild = true;
      else sql.push(...plan.sql);
    }
    if (!needRebuild) return res.json(await runAll(t.x, sql, body.preview));
    // SQLite : toutes les modifications appliquées en une seule reconstruction.
    const plan = await sqliteRebuildPlan(t.conn, t.db, t.ref.table, (spec) => {
      const map = new Map(body.changes.map((c) => [c.oldName, c.def as ColumnDef]));
      return {
        ...spec,
        columns: spec.columns.map((c) => ({ ...c, def: map.get(c.source ?? '') ?? c.def })),
        primaryKey: spec.primaryKey.map((n) => map.get(n)?.name ?? n),
        uniques: spec.uniques.map((u) => u.map((n) => map.get(n)?.name ?? n)),
        foreignKeys: spec.foreignKeys.map((fk) => ({
          ...fk,
          columns: fk.columns.map((n) => map.get(n)?.name ?? n),
        })),
      };
    });
    res.json(await runSqliteRebuild(t.x, plan, body.preview));
  });

  r.delete('/srv/:srv/db/:db/tables/:table/columns', async (req, res) => {
    const body = z.object({ names: z.array(name).min(1), ...preview }).parse(req.body);
    const t = await tableCtx(req);
    res.json(await runAll(t.x, dropColumns(t.e, t.ref, body.names), body.preview));
  });

  /** MySQL : nouvel ordre des colonnes (une instruction MODIFY … AFTER par colonne déplacée). */
  r.post('/srv/:srv/db/:db/tables/:table/columns/order', async (req, res) => {
    const body = z.object({ order: z.array(name).min(1), ...preview }).parse(req.body);
    const t = await tableCtx(req);
    const cols = await t.conn.listColumns(t.db, t.ref.table, t.schema);
    if (body.order.length !== cols.length || !cols.every((c) => body.order.includes(c.name))) {
      throw new HttpError(
        400,
        'BAD_ORDER',
        'Le nouvel ordre doit contenir toutes les colonnes une seule fois.',
      );
    }
    const byName = new Map(cols.map((c) => [c.name, columnInfoToDef(t.e, c)]));
    const sql: string[] = [];
    let current = cols.map((c) => c.name);
    body.order.forEach((n, i) => {
      if (current[i] === n) return;
      sql.push(
        ...moveColumn(t.e, t.ref, byName.get(n)!, i === 0 ? { first: true } : { after: body.order[i - 1]! }),
      );
      current = current.filter((c) => c !== n);
      current.splice(i, 0, n);
    });
    res.json(await runAll(t.x, sql, body.preview));
  });

  r.post('/srv/:srv/db/:db/tables/:table/indexes', async (req, res) => {
    const body = z
      .object({
        kind: indexKind,
        name: name.optional(),
        columns: z
          .array(z.object({ name, length: z.number().int().positive().nullable().optional() }))
          .min(1),
        method: z.string().max(16).optional(),
        ...preview,
      })
      .parse(req.body);
    const t = await tableCtx(req);
    if (t.e === 'sqlite' && body.kind === 'PRIMARY') {
      // Clé primaire SQLite : reconstruction de la table.
      return res.json(
        await runPlan(
          t,
          { rebuild: true },
          (spec) => ({ ...spec, primaryKey: body.columns.map((c) => c.name) }),
          body.preview,
        ),
      );
    }
    res.json(await runAll(t.x, createIndex(t.e, t.ref, { ...body, columns: body.columns }), body.preview));
  });

  r.delete('/srv/:srv/db/:db/tables/:table/indexes', async (req, res) => {
    const body = z.object({ name, ...preview }).parse(req.body);
    const t = await tableCtx(req);
    const idx = (await t.conn.listIndexes(t.db, t.ref.table, t.schema)).find((i) => i.name === body.name);
    if (!idx) throw new HttpError(404, 'UNKNOWN_INDEX', `Index introuvable : ${body.name}`);
    const plan = dropIndex(t.e, t.ref, idx.name, idx.kind, idx.constraint);
    const cols = idx.columns.map((c) => c.name).join('\u0000');
    res.json(
      await runPlan(
        t,
        plan,
        (spec) =>
          idx.kind === 'PRIMARY'
            ? { ...spec, primaryKey: [], autoIncrement: null }
            : { ...spec, uniques: spec.uniques.filter((u) => u.join('\u0000') !== cols) },
        body.preview,
      ),
    );
  });

  r.patch('/srv/:srv/db/:db/tables/:table/indexes', async (req, res) => {
    const body = z.object({ name, newName: name, ...preview }).parse(req.body);
    const t = await tableCtx(req);
    res.json(await runAll(t.x, renameIndex(t.e, t.ref, body.name, body.newName), body.preview));
  });

  r.post('/srv/:srv/db/:db/tables/:table/foreign-keys', async (req, res) => {
    const body = foreignKey.extend(preview).parse(req.body);
    const t = await tableCtx(req);
    const fk = body as ForeignKeyDef;
    res.json(
      await runPlan(
        t,
        addForeignKey(t.e, t.ref, fk),
        (spec) => ({ ...spec, foreignKeys: [...spec.foreignKeys, fk] }),
        body.preview,
      ),
    );
  });

  r.delete('/srv/:srv/db/:db/tables/:table/foreign-keys', async (req, res) => {
    const body = z.object({ name, ...preview }).parse(req.body);
    const t = await tableCtx(req);
    const fks = await t.conn.listForeignKeys(t.db, t.ref.table, t.schema);
    const fk = fks.find((f) => f.name === body.name);
    if (!fk) throw new HttpError(404, 'UNKNOWN_FK', `Clé étrangère introuvable : ${body.name}`);
    res.json(
      await runPlan(
        t,
        dropForeignKey(t.e, t.ref, body.name),
        (spec) => ({ ...spec, foreignKeys: spec.foreignKeys.filter((f) => f.name !== body.name) }),
        body.preview,
      ),
    );
  });

  /** Onglet Opérations de la table (et de la vue). */
  r.post('/srv/:srv/db/:db/tables/:table/operations', async (req, res) => {
    const op = tableOp.parse(req.body);
    const t = await tableCtx(req);
    const { e, ref, conn, db, schema, server } = t;
    const detail = await conn.tableDetail(db, ref.table, schema);
    if (!detail) throw new HttpError(404, 'UNKNOWN_TABLE', `Table introuvable : ${ref.table}`);
    const target = (o: { table: string; db?: string; schema?: string }): TableRef => {
      if (o.db) assertDbAllowed(server, o.db);
      return { db: o.db ?? db, schema: o.schema ?? schema, table: o.table };
    };
    let sql: string[];
    switch (op.action) {
      case 'rename':
        sql = renameTable(e, ref, op);
        break;
      case 'options':
        sql = alterTableOptions(e, ref, op);
        break;
      case 'copy': {
        const createSql = e === 'sqlite' ? (await conn.showCreate(db, ref.table)).split(';\n')[0] : undefined;
        sql = copyTable(e, ref, target(op), op.mode, Boolean(op.dropIfExists), createSql);
        break;
      }
      case 'maintenance': {
        const stmt = maintenance(e, ref, op.op);
        if (op.preview) return res.json({ sql: [stmt], executed: false });
        const r2 = await conn.execute(stmt, { database: db, schema });
        return res.json({
          sql: [stmt],
          executed: true,
          reports: [
            {
              sql: stmt,
              fields: r2.fields.map((f) => f.name),
              rows: r2.rows.map((row) => row.map(serializeCell)),
            },
          ],
        });
      }
      case 'truncate':
        sql = [truncateTable(e, ref)];
        break;
      case 'drop':
        sql = [dropRelation(e, ref, detail.kind)];
        break;
      case 'order':
        sql = [orderTableBy(e, ref, op.column, Boolean(op.desc))];
        break;
      case 'refresh':
        sql = [refreshMaterializedView(e, ref)];
        break;
    }
    res.json(await runAll(t.x, sql, op.preview));
  });

  r.post('/srv/:srv/db/:db/views', async (req, res) => {
    const body = viewSchema.parse(req.body);
    const { e, db, schema, x } = await tableCtx(req);
    res.json(await runAll(x, createView(e, { db, schema, table: body.name }, body), body.preview));
  });

  return r;
}

/* ------------------------- MySQL : copier / renommer une base ------------------------- */

async function mysqlCopyOrRename(
  conn: Connection,
  from: string,
  to: string,
  mode: 'rename' | 'structure' | 'data' | 'both',
): Promise<string[]> {
  const e = 'mysql';
  const coll = await conn.query(
    'SELECT DEFAULT_COLLATION_NAME AS c FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
    [from],
  );
  const sql: string[] = [];
  if (mode !== 'data')
    sql.push(createDatabase(e, to, { collation: coll.rows[0]?.c ? String(coll.rows[0].c) : undefined }));
  const all = await conn.listTables(from);
  for (const t of all.filter((x) => x.kind === 'table')) {
    const src = { db: from, table: t.name };
    const dst = { db: to, table: t.name };
    if (mode === 'rename') sql.push(`RENAME TABLE ${tableSql(e, src)} TO ${tableSql(e, dst)}`);
    else sql.push(...copyTable(e, src, dst, mode, false));
  }
  // Vues recréées après les tables, avec leurs références requalifiées vers la nouvelle base.
  if (mode !== 'data') {
    for (const v of all.filter((x) => x.kind !== 'table')) {
      const d = await conn.tableDetail(from, v.name);
      const select = (d?.viewDefinition ?? '').replaceAll(`${q(e, from)}.`, `${q(e, to)}.`);
      sql.push(...createView(e, { db: to, table: v.name }, { select }));
      if (mode === 'rename') sql.push(`DROP VIEW ${tableSql(e, { db: from, table: v.name })}`);
    }
  }
  if (mode === 'rename') sql.push(dropDatabase(e, from));
  return sql;
}

/* --------------------------- SQLite : reconstruction --------------------------- */

/** Description d'une table SQLite, modifiable avant reconstruction. source = nom de la colonne d'origine. */
interface SqliteSpec {
  columns: { source: string | null; def: ColumnDef }[];
  primaryKey: string[];
  autoIncrement: string | null;
  uniques: string[][];
  foreignKeys: ForeignKeyDef[];
  withoutRowid: boolean;
  strict: boolean;
}

/**
 * Plan de reconstruction (procédure officielle « 12 étapes » de SQLite) : nouvelle table,
 * copie des données, remplacement, puis index et déclencheurs recréés.
 * Refusé pour les tables dont la définition ne se relit pas sans perte (CHECK, COLLATE, colonnes générées).
 */
async function sqliteRebuildPlan(
  conn: Connection,
  db: string,
  table: string,
  transform: (spec: SqliteSpec) => SqliteSpec,
): Promise<string[]> {
  const create = (await conn.showCreate(db, table)).split(';\n')[0] ?? '';
  if (
    /\bCHECK\s*\(/i.test(create) ||
    /\bCOLLATE\b/i.test(create) ||
    /\bGENERATED\b|\bAS\s*\(/i.test(create)
  ) {
    throw new HttpError(
      400,
      'SQLITE_REBUILD_UNSAFE',
      'Cette table SQLite contient des contraintes CHECK, des interclassements ou des colonnes générées : la reconstruction automatique les perdrait. Modifiez-la depuis l’onglet SQL.',
    );
  }
  const [cols, indexes, fks, detail] = await Promise.all([
    conn.listColumns(db, table),
    conn.listIndexes(db, table),
    conn.listForeignKeys(db, table),
    conn.tableDetail(db, table),
  ]);
  const current: SqliteSpec = {
    columns: cols.map((c) => ({
      source: c.name,
      def: { ...columnInfoToDef('sqlite', c), autoIncrement: false },
    })),
    primaryKey: indexes.find((i) => i.kind === 'PRIMARY')?.columns.map((c) => c.name) ?? [],
    autoIncrement: cols.find((c) => c.autoIncrement)?.name ?? null,
    uniques: indexes
      .filter((i) => i.kind === 'UNIQUE' && i.constraint)
      .map((i) => i.columns.map((c) => c.name)),
    // Nom interne (fk_N) conservé pour retrouver la clé ; SQLite ne nomme pas ses clés étrangères.
    foreignKeys: fks.map((f) => ({
      name: f.name,
      columns: f.columns,
      refTable: f.refTable,
      refColumns: f.refColumns,
      onDelete: f.onDelete,
      onUpdate: f.onUpdate,
    })),
    withoutRowid: Boolean(detail?.withoutRowid),
    strict: Boolean(detail?.strict),
  };
  const next = transform(current);
  const tmp = `jmd_new_${table}`;
  const auto =
    next.autoIncrement &&
    next.primaryKey.length === 1 &&
    next.primaryKey[0] === next.columns.find((c) => c.source === next.autoIncrement)?.def.name
      ? next.primaryKey[0]
      : null;
  const req: CreateTableRequest = {
    name: tmp,
    columns: next.columns.map((c) => ({ ...c.def, autoIncrement: c.def.name === auto })),
    indexes: [
      ...(next.primaryKey.length ? [{ kind: 'PRIMARY' as const, columns: next.primaryKey }] : []),
      ...next.uniques.map((u) => ({ kind: 'UNIQUE' as const, columns: u })),
    ],
    strict: next.strict,
    withoutRowid: next.withoutRowid,
  };
  const e = 'sqlite';
  const ref = { db, table: tmp };
  const copied = next.columns.filter((c) => c.source !== null);
  const extra = await conn.query(
    `SELECT sql FROM ${q(e, db)}.sqlite_schema WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type, name`,
    [table],
  );
  return [
    ...createTable(e, ref, req, { foreignKeys: next.foreignKeys.map((f) => ({ ...f, name: undefined })) }),
    `INSERT INTO ${tableSql(e, ref)} (${copied.map((c) => q(e, c.def.name)).join(', ')}) SELECT ${copied.map((c) => q(e, c.source!)).join(', ')} FROM ${tableSql(e, { db, table })}`,
    `DROP TABLE ${tableSql(e, { db, table })}`,
    `ALTER TABLE ${tableSql(e, ref)} RENAME TO ${q(e, table)}`,
    ...extra.rows.map((r) => String(r.sql)),
  ];
}

/** Exécute une reconstruction dans une transaction, clés étrangères suspendues, puis vérifiées. */
async function runSqliteRebuild(x: Exec, sql: string[], previewOnly?: boolean): Promise<StructureResponse> {
  // legacy_alter_table : le RENAME final ne doit pas revalider les vues et déclencheurs qui
  // pointent vers la table (supprimée un instant plus tôt), sinon « error in view … ».
  const full = [
    'PRAGMA foreign_keys = OFF',
    'PRAGMA legacy_alter_table = ON',
    'BEGIN',
    ...sql,
    'PRAGMA foreign_key_check',
    'COMMIT',
    'PRAGMA legacy_alter_table = OFF',
    'PRAGMA foreign_keys = ON',
  ];
  if (previewOnly) return { sql: full, executed: false };
  await x.conn.execute('PRAGMA foreign_keys = OFF');
  await x.conn.execute('PRAGMA legacy_alter_table = ON');
  try {
    await x.conn.execute('BEGIN');
    for (const stmt of sql) {
      try {
        await x.conn.execute(stmt);
      } catch (err) {
        if (err instanceof DialectError) Object.assign(err, { sql: stmt });
        throw err;
      }
    }
    const check = await x.conn.execute('PRAGMA foreign_key_check');
    if (check.rows.length) {
      throw new HttpError(
        400,
        'FK_VIOLATION',
        `La reconstruction violerait ${check.rows.length} contrainte(s) de clé étrangère : modification annulée.`,
      );
    }
    await x.conn.execute('COMMIT');
  } catch (err) {
    await x.conn.execute('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await x.conn.execute('PRAGMA legacy_alter_table = OFF');
    await x.conn.execute('PRAGMA foreign_keys = ON');
  }
  return { sql: full, executed: true };
}
