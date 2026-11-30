import { DialectError } from '@jsmydata/sql';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Context } from '../context.js';
import { HttpError } from '../errors.js';
import * as P from '../programs.js';
import { serializeCell } from './data.js';
import { assertDbAllowed, schemaOf } from './navigation.js';
import { runAll } from './structure.js';

/**
 * Onglets Routines, Événements et Déclencheurs (base et table), et partitions (lot 5).
 * Modifier = supprimer puis recréer, comme phpMyAdmin ; si la recréation échoue,
 * l'ancienne définition est restaurée.
 */

const preview = z.boolean().optional();
const routineForm = z.object({
  name: z.string().min(1).max(64),
  kind: z.enum(['PROCEDURE', 'FUNCTION']),
  params: z
    .array(
      z.object({
        mode: z.enum(['IN', 'OUT', 'INOUT', 'VARIADIC']).default('IN'),
        name: z.string().max(64),
        type: z.string().max(200),
      }),
    )
    .max(100),
  returns: z.string().max(200).optional(),
  body: z.string().max(1_000_000),
  definer: z.string().max(200).optional(),
  deterministic: z.boolean().optional(),
  security: z.enum(['DEFINER', 'INVOKER']).optional(),
  dataAccess: z.enum(['CONTAINS SQL', 'NO SQL', 'READS SQL DATA', 'MODIFIES SQL DATA']).optional(),
  language: z.string().max(64).optional(),
  volatility: z.enum(['VOLATILE', 'STABLE', 'IMMUTABLE']).optional(),
  comment: z.string().max(2048).optional(),
});
const eventForm = z.object({
  name: z.string().min(1).max(64),
  status: z.enum(['ENABLED', 'DISABLED', 'SLAVESIDE_DISABLED']).default('ENABLED'),
  type: z.enum(['ONE TIME', 'RECURRING']),
  executeAt: z.string().max(32).optional(),
  intervalValue: z.string().max(32).optional(),
  intervalField: z.string().max(32).optional(),
  starts: z.string().max(32).optional(),
  ends: z.string().max(32).optional(),
  body: z.string().max(1_000_000),
  preserve: z.boolean().default(false),
  definer: z.string().max(200).optional(),
  comment: z.string().max(2048).optional(),
});
const triggerForm = z.object({
  name: z.string().min(1).max(64),
  table: z.string().min(1).max(128),
  timing: z.enum(['BEFORE', 'AFTER', 'INSTEAD OF']),
  events: z.array(z.enum(['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'])).min(1),
  columns: z.array(z.string().max(128)).optional(),
  forEach: z.enum(['ROW', 'STATEMENT']).optional(),
  when: z.string().max(100_000).optional(),
  body: z.string().max(1_000_000),
  definer: z.string().max(200).optional(),
});

export function programRoutes(ctx: Context): Router {
  const r = Router();

  const dbCtx = async (req: Request) => {
    const { conn, server } = await ctx.useConnection(req);
    const db = String(req.params.db);
    assertDbAllowed(server, db);
    const schema = server.engine === 'postgres' ? (schemaOf(req.query.schema) ?? 'public') : undefined;
    return { conn, server, e: server.engine, db, schema, x: { conn, database: db, schema } };
  };
  const unsupported = () => new HttpError(404, 'NOT_SUPPORTED', 'Fonction non disponible pour ce moteur.');

  /** Remplacement avec restauration de l'ancienne définition en cas d'échec (MySQL : pas de DDL transactionnel). */
  const replaceWithRollback = async (
    x: { conn: import('@jsmydata/sql').Connection; database?: string; schema?: string },
    sql: string[],
    restore: string | null,
    previewOnly?: boolean,
  ) => {
    if (previewOnly) return { sql, executed: false };
    try {
      return await runAll(x, sql, false);
    } catch (err) {
      if (restore && err instanceof DialectError) {
        await x.conn.execute(restore, { database: x.database, schema: x.schema }).catch(() => undefined);
      }
      throw err;
    }
  };

  // ------------------------------------------------------------------ Routines

  r.get('/srv/:srv/db/:db/routines', async (req, res) => {
    const { conn, e, db, schema } = await dbCtx(req);
    if (e === 'sqlite') throw unsupported();
    res.json(await P.listRoutines(conn, e, db, schema));
  });

  r.get('/srv/:srv/db/:db/routines/detail', async (req, res) => {
    const { conn, e, db, schema } = await dbCtx(req);
    if (e === 'sqlite') throw unsupported();
    res.json(
      await P.routineDetail(conn, e, db, String(req.query.id ?? ''), String(req.query.kind ?? ''), schema),
    );
  });

  r.post('/srv/:srv/db/:db/routines', async (req, res) => {
    const { conn, e, db, schema, x } = await dbCtx(req);
    if (e === 'sqlite') throw unsupported();
    const body = z
      .object({
        form: routineForm,
        replace: z.object({ id: z.string(), kind: z.string() }).optional(),
        preview,
      })
      .parse(req.body);
    const sql = P.routineSql(e, db, body.form, { replace: body.replace, schema });
    let restore: string | null = null;
    if (body.replace && !body.preview && e === 'mysql') {
      restore = (await P.routineDetail(conn, e, db, body.replace.id, body.replace.kind, schema)).create;
    }
    // PostgreSQL : DDL transactionnel, remplacement atomique.
    if (e === 'postgres' && !body.preview && sql.length > 1) {
      await conn.execute('BEGIN', { database: db });
      try {
        await runAll(x, sql, false);
        await conn.execute('COMMIT', { database: db });
      } catch (err) {
        await conn.execute('ROLLBACK', { database: db }).catch(() => undefined);
        throw err;
      }
      return res.json({ sql, executed: true });
    }
    res.json(await replaceWithRollback(x, sql, restore, body.preview));
  });

  r.post('/srv/:srv/db/:db/routines/drop', async (req, res) => {
    const { e, schema, x } = await dbCtx(req);
    if (e === 'sqlite') throw unsupported();
    const body = z
      .object({ items: z.array(z.object({ id: z.string(), kind: z.string() })).min(1), preview })
      .parse(req.body);
    res.json(
      await runAll(
        x,
        body.items.map((i) => P.dropRoutineSql(e, i.id, i.kind, schema)),
        body.preview,
      ),
    );
  });

  r.post('/srv/:srv/db/:db/routines/execute', async (req, res) => {
    const { conn, e, db, schema } = await dbCtx(req);
    if (e === 'sqlite') throw unsupported();
    const body = z
      .object({ id: z.string(), kind: z.string(), values: z.record(z.string(), z.string().nullable()) })
      .parse(req.body);
    const { form } = await P.routineDetail(conn, e, db, body.id, body.kind, schema);
    const { statements, params } = P.executeRoutineSql(e, form, body.values, schema);
    const results = [];
    for (const [i, sql] of statements.entries()) {
      const t0 = performance.now();
      const exec = await conn.execute(sql, {
        database: db,
        schema,
        params: params[i],
        maxRows: ctx.config.MaxShowAllRows,
      });
      if (sql.startsWith('SET ')) continue;
      results.push({
        sql,
        durationMs: Math.round((performance.now() - t0) * 10) / 10,
        returnsRows: exec.returnsRows,
        ...(exec.returnsRows
          ? {
              fields: exec.fields,
              rows: exec.rows.map((row) => row.map(serializeCell)),
              total: exec.rows.length,
            }
          : { affectedRows: exec.affectedRows ?? 0, insertId: null }),
      });
    }
    res.json({ results });
  });

  // ------------------------------------------------------------------ Événements

  r.get('/srv/:srv/db/:db/events', async (req, res) => {
    const { conn, e, db } = await dbCtx(req);
    if (e !== 'mysql') throw unsupported();
    res.json(await P.listEvents(conn, db));
  });

  r.get('/srv/:srv/db/:db/events/detail', async (req, res) => {
    const { conn, e, db } = await dbCtx(req);
    if (e !== 'mysql') throw unsupported();
    res.json(await P.eventDetail(conn, db, String(req.query.name ?? '')));
  });

  r.post('/srv/:srv/db/:db/events', async (req, res) => {
    const { conn, e, db, x } = await dbCtx(req);
    if (e !== 'mysql') throw unsupported();
    const body = z.object({ form: eventForm, replace: z.string().optional(), preview }).parse(req.body);
    const sql = P.eventSql(db, body.form, body.replace);
    const restore =
      body.replace && !body.preview ? (await P.eventDetail(conn, db, body.replace)).create : null;
    res.json(await replaceWithRollback(x, sql, restore, body.preview));
  });

  r.post('/srv/:srv/db/:db/events/drop', async (req, res) => {
    const { e, x } = await dbCtx(req);
    if (e !== 'mysql') throw unsupported();
    const body = z.object({ names: z.array(z.string()).min(1), preview }).parse(req.body);
    res.json(
      await runAll(
        x,
        body.names.map((n) => `DROP EVENT \`${n.replaceAll('`', '``')}\``),
        body.preview,
      ),
    );
  });

  r.post('/srv/:srv/db/:db/events/scheduler', async (req, res) => {
    const { e, x } = await dbCtx(req);
    if (e !== 'mysql') throw unsupported();
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    res.json(await runAll(x, [`SET GLOBAL event_scheduler = ${on ? 'ON' : 'OFF'}`], false));
  });

  // ------------------------------------------------------------------ Déclencheurs

  r.get('/srv/:srv/db/:db/triggers', async (req, res) => {
    const { conn, e, db, schema } = await dbCtx(req);
    const table = typeof req.query.table === 'string' && req.query.table ? req.query.table : undefined;
    const list = await P.listTriggers(conn, e, db, { schema, table });
    const functions = e === 'postgres' ? await P.pgTriggerFunctions(conn, db) : undefined;
    res.json({ triggers: list, functions });
  });

  r.get('/srv/:srv/db/:db/triggers/detail', async (req, res) => {
    const { conn, e, db, schema } = await dbCtx(req);
    res.json(await P.triggerDetail(conn, e, db, String(req.query.name ?? ''), schema));
  });

  r.post('/srv/:srv/db/:db/triggers', async (req, res) => {
    const { conn, e, db, schema, x } = await dbCtx(req);
    const body = z
      .object({
        form: triggerForm,
        replace: z.object({ name: z.string(), table: z.string() }).optional(),
        preview,
      })
      .parse(req.body);
    const sql = P.triggerSql(e, db, body.form, { replace: body.replace, schema });
    if (e !== 'mysql' && !body.preview && sql.length > 1) {
      // PostgreSQL et SQLite : remplacement dans une transaction.
      await conn.execute('BEGIN', { database: db });
      try {
        await runAll(x, sql, false);
        await conn.execute('COMMIT', { database: db });
      } catch (err) {
        await conn.execute('ROLLBACK', { database: db }).catch(() => undefined);
        throw err;
      }
      return res.json({ sql, executed: true });
    }
    const restore =
      body.replace && !body.preview && e === 'mysql'
        ? (await P.triggerDetail(conn, e, db, body.replace.name)).create
        : null;
    res.json(await replaceWithRollback(x, sql, restore, body.preview));
  });

  r.post('/srv/:srv/db/:db/triggers/drop', async (req, res) => {
    const { e, db, schema, x } = await dbCtx(req);
    const body = z
      .object({ items: z.array(z.object({ name: z.string(), table: z.string() })).min(1), preview })
      .parse(req.body);
    res.json(
      await runAll(
        x,
        body.items.map((i) => P.dropTriggerSql(e, db, i.name, i.table, schema)),
        body.preview,
      ),
    );
  });

  r.post('/srv/:srv/db/:db/triggers/toggle', async (req, res) => {
    const { e, schema, x } = await dbCtx(req);
    if (e !== 'postgres') throw unsupported();
    const body = z.object({ name: z.string(), table: z.string(), enabled: z.boolean() }).parse(req.body);
    const t = `"${(schema ?? 'public').replaceAll('"', '""')}"."${body.table.replaceAll('"', '""')}"`;
    res.json(
      await runAll(
        x,
        [
          `ALTER TABLE ${t} ${body.enabled ? 'ENABLE' : 'DISABLE'} TRIGGER "${body.name.replaceAll('"', '""')}"`,
        ],
        false,
      ),
    );
  });

  // ------------------------------------------------------------------ Partitions

  r.get('/srv/:srv/db/:db/tables/:table/partitions', async (req, res) => {
    const { conn, e, db, schema } = await dbCtx(req);
    res.json(await P.listPartitions(conn, e, db, String(req.params.table), schema));
  });

  r.post('/srv/:srv/db/:db/tables/:table/partitions', async (req, res) => {
    const { e, db, schema, x } = await dbCtx(req);
    const ref = { db, table: String(req.params.table), schema };
    const body = z
      .discriminatedUnion('action', [
        z.object({
          action: z.enum([...P.PARTITION_ACTIONS, 'REMOVE']),
          partitions: z.array(z.string()).default([]),
          preview,
        }),
        z.object({
          action: z.enum(['PARTITION', 'ADD']),
          form: z.object({
            method: z.enum([
              'RANGE',
              'LIST',
              'HASH',
              'KEY',
              'RANGE COLUMNS',
              'LIST COLUMNS',
              'LINEAR HASH',
              'LINEAR KEY',
            ]),
            expression: z.string().max(10_000),
            count: z.number().int().min(1).max(8192).optional(),
            partitions: z
              .array(
                z.object({
                  name: z.string().max(64),
                  values: z.string().max(10_000),
                  comment: z.string().max(1024).optional(),
                }),
              )
              .max(8192),
          }),
          preview,
        }),
      ])
      .parse(req.body);
    const sql =
      'form' in body
        ? P.partitioningSql(e, ref, body.form, body.action === 'ADD')
        : P.partitionActionSql(e, ref, body.action, body.partitions);
    // ANALYZE / CHECK / OPTIMIZE / REPAIR PARTITION renvoient un tableau de résultats (MySQL).
    if (!body.preview && e === 'mysql' && ['ANALYZE', 'CHECK', 'OPTIMIZE', 'REPAIR'].includes(body.action)) {
      const exec = await x.conn.execute(sql[0]!, { database: db });
      return res.json({
        sql,
        executed: true,
        result: exec.returnsRows
          ? { fields: exec.fields, rows: exec.rows.map((row) => row.map(serializeCell)) }
          : undefined,
      });
    }
    res.json(await runAll(x, sql, body.preview));
  });

  return r;
}
