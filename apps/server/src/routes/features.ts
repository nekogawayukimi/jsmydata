import { Router, type Request } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { Context } from '../context.js';
import { HttpError } from '../errors.js';
import { addPrimaryKeySql, checkDependency, decomposeSql, qbeSql, type QbeSpec } from '../features.js';
import { ConfigStorage, type CentralColumn } from '../storage.js';
import { generateSecret, otpauthUri, verifyTotp } from '../twofactor.js';
import { assertDbAllowed, schemaOf } from './navigation.js';
import { runAll } from './structure.js';

/**
 * Fonctions avancées s'appuyant sur le stockage de configuration (lot 5) : préférences,
 * double authentification, signets, favoris, concepteur, colonnes centrales, requête par l'exemple,
 * suivi, transformations et normalisation.
 */

const preview = z.boolean().optional();
const tableRef = z.object({ db: z.string().min(1), schema: z.string().optional(), table: z.string().min(1) });

const qbeColumn = z.object({
  table: z.string().max(128),
  column: z.string().max(128),
  alias: z.string().max(128).optional(),
  show: z.boolean(),
  sort: z.enum(['', 'ASC', 'DESC']).optional(),
  sortOrder: z.number().int().optional(),
  aggregate: z.enum(['', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'GROUP BY']).optional(),
  criteria: z.array(z.string().max(10_000)).max(50),
});
const qbeSpec = z.object({
  columns: z.array(qbeColumn).max(200),
  tables: z.array(z.string().max(128)).max(200).optional(),
  distinct: z.boolean().optional(),
  rowOperator: z.enum(['AND', 'OR']).optional(),
  limit: z.number().int().min(0).max(1_000_000).optional(),
});

const centralColumn = z.object({
  name: z.string().min(1).max(128),
  type: z.string().min(1).max(128),
  length: z.string().max(2000).optional(),
  default: z.string().max(10_000).nullable().optional(),
  collation: z.string().max(64).optional(),
  nullable: z.boolean(),
  extra: z.string().max(128).optional(),
  comment: z.string().max(1024).optional(),
});

const transform = z.object({
  transformation: z.string().max(64),
  options: z.string().max(2000).default(''),
  input: z.string().max(64).optional(),
  comment: z.string().max(1024).optional(),
});

/** Préférences acceptées (onglet Paramètres) : valeurs simples uniquement. */
const prefsSchema = z.record(
  z.string().max(64),
  z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]),
);

export function featureRoutes(ctx: Context): Router {
  const r = Router();

  const srvCtx = async (req: Request) => {
    const { conn, server } = await ctx.useConnection(req);
    return { conn, server, e: server.engine, owner: ctx.owner(req, server), storage: ctx.requireStorage() };
  };
  const dbCtx = async (req: Request) => {
    const base = await srvCtx(req);
    const db = String(req.params.db);
    assertDbAllowed(base.server, db);
    const schema = base.e === 'postgres' ? (schemaOf(req.query.schema) ?? 'public') : undefined;
    return {
      ...base,
      db,
      schema,
      key: ConfigStorage.dbKey(base.server.id!, db, schema),
      x: { conn: base.conn, database: db, schema },
    };
  };

  // ------------------------------------------------------------------ préférences

  r.get('/srv/:srv/prefs', async (req, res) => {
    const server = ctx.getServer(req, String(req.params.srv));
    if (!ctx.credentialsFor(req, server))
      throw new HttpError(401, 'NOT_LOGGED_IN', 'Non connecté à ce serveur.');
    const owner = ctx.owner(req, server);
    const tf = ctx.storage?.getTwoFactor(owner);
    res.json({
      storage: Boolean(ctx.storage?.file),
      prefs: ctx.storage?.getPrefs(owner) ?? {},
      twofactor: {
        allowed: ctx.config.TwoFactorAllowed && server.engine !== 'sqlite' && server.auth_type === 'cookie',
        enabled: Boolean(tf?.enabled),
      },
    });
  });

  r.put('/srv/:srv/prefs', async (req, res) => {
    const { owner, storage } = await srvCtx(req);
    const { prefs } = z.object({ prefs: prefsSchema }).parse(req.body);
    storage.setPrefs(owner, prefs);
    res.json({ prefs });
  });

  // ------------------------------------------------------------------ double authentification

  const twoFactorGuard = (req: Request) => {
    const server = ctx.getServer(req, String(req.params.srv));
    if (!ctx.config.TwoFactorAllowed)
      throw new HttpError(403, 'TWOFACTOR_DISABLED', 'Double authentification désactivée.');
    if (server.engine === 'sqlite' || server.auth_type !== 'cookie')
      throw new HttpError(
        400,
        'TWOFACTOR_UNAVAILABLE',
        'Double authentification disponible avec l’authentification « cookie ».',
      );
  };

  r.post('/srv/:srv/twofactor/setup', async (req, res) => {
    twoFactorGuard(req);
    const { owner, storage, server } = await srvCtx(req);
    const current = storage.getTwoFactor(owner);
    if (current?.enabled)
      throw new HttpError(409, 'TWOFACTOR_ENABLED', 'La double authentification est déjà active.');
    const secret = generateSecret();
    storage.setTwoFactor(owner, { secret, enabled: false, createdAt: new Date().toISOString() });
    const user = owner.split('\u0000')[1] ?? '';
    const uri = otpauthUri(secret, `${user}@${server.verbose ?? server.host ?? server.id}`);
    const qr = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.json({ secret, uri, qr });
  });

  r.post('/srv/:srv/twofactor/enable', async (req, res) => {
    twoFactorGuard(req);
    const { owner, storage } = await srvCtx(req);
    const { code } = z.object({ code: z.string().max(16) }).parse(req.body);
    const tf = storage.getTwoFactor(owner);
    if (!tf) throw new HttpError(400, 'TWOFACTOR_NOT_SETUP', 'Commencez par générer une clé.');
    if (!verifyTotp(tf.secret, code))
      throw new HttpError(400, 'TWOFACTOR_INVALID', 'Code invalide : vérifiez l’heure de votre téléphone.');
    storage.setTwoFactor(owner, { ...tf, enabled: true });
    res.json({ enabled: true });
  });

  r.post('/srv/:srv/twofactor/disable', async (req, res) => {
    twoFactorGuard(req);
    const { owner, storage } = await srvCtx(req);
    const { code } = z.object({ code: z.string().max(16) }).parse(req.body);
    const tf = storage.getTwoFactor(owner);
    if (tf?.enabled && !verifyTotp(tf.secret, code))
      throw new HttpError(400, 'TWOFACTOR_INVALID', 'Code invalide.');
    storage.setTwoFactor(owner, undefined);
    res.json({ enabled: false });
  });

  // ------------------------------------------------------------------ signets

  r.get('/srv/:srv/bookmarks', async (req, res) => {
    const { owner, storage, server } = await srvCtx(req);
    const db = typeof req.query.db === 'string' && req.query.db ? req.query.db : undefined;
    res.json(
      storage
        .bookmarks(server.id!, owner, db)
        .map((b) => ({ ...b, mine: b.owner === owner, owner: b.owner.split('\u0000')[1] ?? '' })),
    );
  });

  r.post('/srv/:srv/bookmarks', async (req, res) => {
    const { owner, storage, server } = await srvCtx(req);
    const b = z
      .object({
        id: z.string().optional(),
        label: z.string().min(1).max(255),
        sql: z.string().min(1).max(1_000_000),
        db: z.string().max(128).optional(),
        shared: z.boolean().default(false),
      })
      .parse(req.body);
    if (b.db) assertDbAllowed(server, b.db);
    try {
      res.json(storage.saveBookmark(server.id!, owner, b));
    } catch (err) {
      throw new HttpError(403, 'BOOKMARK_OWNER', (err as Error).message);
    }
  });

  r.delete('/srv/:srv/bookmarks/:id', async (req, res) => {
    const { owner, storage, server } = await srvCtx(req);
    if (!storage.deleteBookmark(server.id!, owner, String(req.params.id)))
      throw new HttpError(
        404,
        'UNKNOWN_BOOKMARK',
        'Signet introuvable ou appartenant à un autre utilisateur.',
      );
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ favoris et récents

  r.get('/srv/:srv/favorites', async (req, res) => {
    const server = ctx.getServer(req, String(req.params.srv));
    if (!ctx.credentialsFor(req, server))
      throw new HttpError(401, 'NOT_LOGGED_IN', 'Non connecté à ce serveur.');
    const owner = ctx.owner(req, server);
    res.json({ favorites: ctx.storage?.favorites(owner) ?? [], recent: ctx.storage?.recent(owner) ?? [] });
  });

  r.post('/srv/:srv/favorites', async (req, res) => {
    const { owner, storage, server } = await srvCtx(req);
    const body = tableRef.extend({ on: z.boolean() }).parse(req.body);
    assertDbAllowed(server, body.db);
    res.json({
      favorites: storage.toggleFavorite(
        owner,
        { db: body.db, schema: body.schema, table: body.table },
        body.on,
      ),
    });
  });

  r.post('/srv/:srv/recent', async (req, res) => {
    const server = ctx.getServer(req, String(req.params.srv));
    if (!ctx.credentialsFor(req, server) || !ctx.storage) return res.json({ ok: false });
    const body = tableRef.parse(req.body);
    assertDbAllowed(server, body.db);
    ctx.storage.addRecent(ctx.owner(req, server), body);
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ concepteur

  r.get('/srv/:srv/db/:db/designer', async (req, res) => {
    const { conn, db, schema, key, storage } = await dbCtx(req);
    const tables = (await conn.listTables(db, schema)).slice(0, 300);
    const out = [];
    const relations = [];
    for (const t of tables) {
      const cols = await conn.listColumns(db, t.name, schema);
      out.push({
        name: t.name,
        kind: t.kind,
        columns: cols.map((c) => ({
          name: c.name,
          type: c.type,
          primaryKey: c.primaryKey,
          nullable: c.nullable,
        })),
      });
      if (t.kind === 'table') {
        for (const fk of await conn.listForeignKeys(db, t.name, schema).catch(() => [])) {
          relations.push({
            name: fk.name,
            table: t.name,
            columns: fk.columns,
            refTable: fk.refTable,
            refColumns: fk.refColumns,
            external: Boolean(
              (fk.refDb && fk.refDb !== db) || (fk.refSchema && schema && fk.refSchema !== schema),
            ),
            onDelete: fk.onDelete,
            onUpdate: fk.onUpdate,
          });
        }
      }
    }
    res.json({ tables: out, relations, positions: storage.designer(key)?.tables ?? {} });
  });

  r.put('/srv/:srv/db/:db/designer', async (req, res) => {
    const { key, storage } = await dbCtx(req);
    const { positions } = z
      .object({
        positions: z.record(
          z.string().max(128),
          z.object({
            x: z.number().min(-1e5).max(1e5),
            y: z.number().min(-1e5).max(1e5),
            collapsed: z.boolean().optional(),
          }),
        ),
      })
      .parse(req.body);
    storage.setDesigner(key, positions);
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ colonnes centrales

  r.get('/srv/:srv/db/:db/central', async (req, res) => {
    const { key, storage } = await dbCtx(req);
    res.json(storage.central(key));
  });

  r.put('/srv/:srv/db/:db/central', async (req, res) => {
    const { key, storage } = await dbCtx(req);
    const { columns } = z.object({ columns: z.array(centralColumn).max(5000) }).parse(req.body);
    const names = new Set<string>();
    for (const c of columns) {
      if (names.has(c.name)) throw new HttpError(400, 'DUPLICATE', `Colonne en double : ${c.name}`);
      names.add(c.name);
    }
    storage.setCentral(key, columns);
    res.json(columns);
  });

  r.post('/srv/:srv/db/:db/central/from-tables', async (req, res) => {
    const { conn, db, schema, key, storage } = await dbCtx(req);
    const { tables, columns } = z
      .object({ tables: z.array(z.string()).min(1).max(1000), columns: z.array(z.string()).optional() })
      .parse(req.body);
    const list = storage.central(key);
    const have = new Set(list.map((c) => c.name));
    let added = 0;
    for (const t of tables) {
      for (const c of await conn.listColumns(db, t, schema)) {
        if (have.has(c.name) || (columns && !columns.includes(c.name))) continue;
        const m = /^([^(]+?)(?:\((.*)\))?(\s+.*)?$/.exec(c.type);
        const col: CentralColumn = {
          name: c.name,
          type: (m?.[1] ?? c.type).trim(),
          length: m?.[2] ?? undefined,
          default: c.default,
          collation: c.collation ?? undefined,
          nullable: c.nullable,
          extra: (c.extra ?? '') + (m?.[3] ? m[3] : ''),
          comment: c.comment ?? undefined,
        };
        list.push(col);
        have.add(c.name);
        added++;
      }
    }
    storage.setCentral(key, list);
    res.json({ added, columns: list });
  });

  // ------------------------------------------------------------------ requête par l'exemple

  r.post('/srv/:srv/db/:db/qbe/sql', async (req, res) => {
    const { conn, e, db, schema } = await dbCtx(req);
    const { spec } = z.object({ spec: qbeSpec }).parse(req.body);
    res.json({ sql: await qbeSql(conn, e, db, spec as QbeSpec, schema) });
  });

  r.get('/srv/:srv/db/:db/qbe/searches', async (req, res) => {
    const { key, storage } = await dbCtx(req);
    res.json(storage.searches(key).map((s) => ({ name: s.name, spec: s.spec, updatedAt: s.updatedAt })));
  });

  r.post('/srv/:srv/db/:db/qbe/searches', async (req, res) => {
    const { key, storage, owner } = await dbCtx(req);
    const { name, spec } = z.object({ name: z.string().min(1).max(128), spec: qbeSpec }).parse(req.body);
    storage.saveSearch(key, owner, name, spec);
    res.json({ ok: true });
  });

  r.delete('/srv/:srv/db/:db/qbe/searches', async (req, res) => {
    const { key, storage } = await dbCtx(req);
    storage.deleteSearch(key, String(req.query.name ?? ''));
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ suivi

  r.get('/srv/:srv/db/:db/tracking', async (req, res) => {
    const { conn, db, schema, key, storage } = await dbCtx(req);
    const tracked = storage.tracking(key);
    const tables = await conn.listTables(db, schema);
    res.json({
      tracked: Object.entries(tracked).map(([table, versions]) => {
        const last = versions.at(-1)!;
        return {
          table,
          version: last.version,
          active: versions.some((v) => v.active),
          createdAt: versions[0]!.createdAt,
          updatedAt: last.updatedAt,
          entries: versions.reduce((n, v) => n + v.log.length, 0),
          exists: tables.some((t) => t.name === table),
        };
      }),
      untracked: tables.filter((t) => !tracked[t.name] && t.kind !== 'view').map((t) => t.name),
    });
  });

  r.get('/srv/:srv/db/:db/tracking/:table', async (req, res) => {
    const { key, storage } = await dbCtx(req);
    res.json(storage.versions(key, String(req.params.table)));
  });

  r.post('/srv/:srv/db/:db/tracking/:table', async (req, res) => {
    const { conn, db, schema, key, storage } = await dbCtx(req);
    const table = String(req.params.table);
    const body = z
      .discriminatedUnion('action', [
        z.object({
          action: z.literal('create'),
          ddl: z.boolean().default(true),
          dml: z.boolean().default(true),
        }),
        z.object({ action: z.enum(['activate', 'deactivate']), version: z.number().int() }),
      ])
      .parse(req.body);
    if (body.action === 'create') {
      const createSql = await conn.showCreate(db, table, schema);
      return res.json(storage.createVersion(key, table, createSql, { ddl: body.ddl, dml: body.dml }));
    }
    storage.setTrackingActive(key, table, body.version, body.action === 'activate');
    res.json({ ok: true });
  });

  r.delete('/srv/:srv/db/:db/tracking/:table', async (req, res) => {
    const { key, storage } = await dbCtx(req);
    const v = req.query.version ? Number(req.query.version) : undefined;
    storage.deleteTracking(key, String(req.params.table), Number.isInteger(v) ? v : undefined);
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ transformations

  r.get('/srv/:srv/db/:db/tables/:table/transformations', async (req, res) => {
    const server = ctx.getServer(req, String(req.params.srv));
    if (!ctx.credentialsFor(req, server))
      throw new HttpError(401, 'NOT_LOGGED_IN', 'Non connecté à ce serveur.');
    const db = String(req.params.db);
    assertDbAllowed(server, db);
    const schema = server.engine === 'postgres' ? (schemaOf(req.query.schema) ?? 'public') : undefined;
    res.json(
      ctx.storage?.columnInfo(ConfigStorage.dbKey(server.id!, db, schema), String(req.params.table)) ?? {},
    );
  });

  r.put('/srv/:srv/db/:db/tables/:table/transformations', async (req, res) => {
    const { key, storage } = await dbCtx(req);
    const { columns } = z.object({ columns: z.record(z.string().max(128), transform) }).parse(req.body);
    const clean = Object.fromEntries(
      Object.entries(columns).filter(([, v]) => v.transformation || v.input || v.comment),
    );
    storage.setColumnInfo(key, String(req.params.table), clean);
    res.json(clean);
  });

  // ------------------------------------------------------------------ normalisation

  r.post('/srv/:srv/db/:db/tables/:table/normalize', async (req, res) => {
    const { conn, e, db, schema, x } = await dbCtx(req);
    const ref = { db, table: String(req.params.table), schema };
    const body = z
      .discriminatedUnion('action', [
        z.object({
          action: z.literal('check'),
          determinant: z.array(z.string()).min(1),
          dependents: z.array(z.string()).min(1),
        }),
        z.object({
          action: z.literal('decompose'),
          newTable: z.string().min(1).max(64),
          determinant: z.array(z.string()).min(1),
          dependents: z.array(z.string()).min(1),
          addForeignKey: z.boolean().default(true),
          preview,
        }),
        z.object({ action: z.literal('primary'), column: z.string().min(1).max(64), preview }),
      ])
      .parse(req.body);
    if (body.action === 'check')
      return res.json(await checkDependency(conn, e, ref, body.determinant, body.dependents));
    if (body.action === 'primary')
      return res.json(await runAll(x, addPrimaryKeySql(e, ref, body.column), body.preview));
    const { sql, notes } = await decomposeSql(conn, e, ref, body);
    if (body.preview) return res.json({ sql, executed: false, notes });
    // PostgreSQL et SQLite : décomposition atomique.
    if (e !== 'mysql') {
      await conn.execute('BEGIN', { database: db });
      try {
        await runAll(x, sql, false);
        await conn.execute('COMMIT', { database: db });
      } catch (err) {
        await conn.execute('ROLLBACK', { database: db }).catch(() => undefined);
        throw err;
      }
      return res.json({ sql, executed: true, notes });
    }
    res.json({ ...(await runAll(x, sql, false)), notes });
  });

  return r;
}
