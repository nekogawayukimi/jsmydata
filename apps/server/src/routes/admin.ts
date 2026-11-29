import { Router, type Request } from 'express';
import { z } from 'zod';
import * as my from '../admin/mysql.js';
import * as pg from '../admin/postgres.js';
import * as lite from '../admin/sqlite.js';
import type { Context } from '../context.js';
import { HttpError } from '../errors.js';
import { assertDbAllowed, filterDatabases } from './navigation.js';

/**
 * Administration (lot 4) : état, processus, statistiques, surveillance, conseiller, variables,
 * jeux de caractères, moteurs, extensions, journaux binaires, réplication, comptes et privilèges.
 * Chaque route s'adapte au moteur ; une fonction absente d'un moteur répond 404 NOT_SUPPORTED.
 */
export function adminRoutes(ctx: Context) {
  const r = Router();
  const base = '/srv/:srv/admin';

  const use = async (req: Request) => ctx.useConnection(req);
  const unsupported = () => new HttpError(404, 'NOT_SUPPORTED', 'Fonction non disponible pour ce moteur.');
  const dbParam = (req: Request, required = true) => {
    const db =
      typeof req.query.db === 'string'
        ? req.query.db
        : typeof req.body?.db === 'string'
          ? (req.body.db as string)
          : '';
    if (!db && required) throw new HttpError(400, 'DB_REQUIRED', 'Base de données requise.');
    return db;
  };

  // ---------------------------------------------------------------- État

  r.get(`${base}/status`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json(await my.status(conn));
    else if (server.engine === 'postgres') {
      const st = await pg.status(conn);
      st.databases = filterDatabases(server, st.databases);
      res.json(st);
    } else res.json(await lite.status(conn, String(req.query.db ?? 'main')));
  });

  r.get(`${base}/status/sample`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json(await my.sample(conn));
    else if (server.engine === 'postgres') res.json(await pg.sample(conn));
    else throw unsupported();
  });

  r.get(`${base}/status/variables`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json(await my.globalStatus(conn));
    else if (server.engine === 'postgres') res.json(await pg.statusVariables(conn));
    else throw unsupported();
  });

  r.get(`${base}/status/queries`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json({ ...(await my.queryStats(conn)), top: [] });
    else if (server.engine === 'postgres') res.json(await pg.queryStats(conn));
    else throw unsupported();
  });

  r.get(`${base}/advisor`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json(await my.advisor(conn));
    else if (server.engine === 'postgres') res.json(await pg.advisor(conn));
    else throw unsupported();
  });

  r.get(`${base}/processes`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json(await my.processes(conn));
    else if (server.engine === 'postgres') res.json(await pg.processes(conn));
    else throw unsupported();
  });

  r.post(`${base}/processes/:id/kill`, async (req, res) => {
    const { conn, server } = await use(req);
    const { mode } = z
      .object({ mode: z.enum(['query', 'connection']).default('connection') })
      .parse(req.body ?? {});
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, 'BAD_ID', 'Identifiant invalide.');
    if (server.engine === 'mysql') await my.kill(conn, id, mode);
    else if (server.engine === 'postgres') await pg.kill(conn, id, mode);
    else throw unsupported();
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- Variables (SQLite : PRAGMA)

  r.get(`${base}/variables`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json(await my.variables(conn));
    else if (server.engine === 'postgres') res.json(await pg.variables(conn));
    else
      res.json(
        (await lite.pragmas(conn, String(req.query.db ?? 'main'))).map((p) => ({
          name: p.name,
          value: p.value,
          session: null,
          editable: p.editable,
          choices: p.choices,
          persistent: Boolean(p.persistent),
          needsVacuum: Boolean(p.needsVacuum),
        })),
      );
  });

  r.put(`${base}/variables/:name`, async (req, res) => {
    const { conn, server } = await use(req);
    const body = z
      .object({
        value: z.string().max(4096),
        scope: z.enum(['global', 'session', 'persist', 'reset']).default('global'),
      })
      .parse(req.body);
    const name = String(req.params.name);
    if (server.engine === 'mysql') {
      if (body.scope === 'reset') await my.setVariable(conn, name, 'DEFAULT', 'global');
      else await my.setVariable(conn, name, body.value, body.scope);
    } else if (server.engine === 'postgres') await pg.setVariable(conn, name, body.value, body.scope);
    else await lite.setPragma(conn, name, body.value, String(req.query.db ?? 'main'));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- Jeux de caractères, moteurs, extensions

  r.get(`${base}/charsets`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json(await my.charsets(conn));
    else if (server.engine === 'postgres') res.json(await pg.charsets(conn));
    else res.json(await lite.charsets(conn));
  });

  r.get(`${base}/engines`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'mysql') throw unsupported();
    res.json(await my.engines(conn));
  });

  r.get(`${base}/engines/:name`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'mysql') throw unsupported();
    res.json(await my.engineDetail(conn, String(req.params.name)));
  });

  r.get(`${base}/plugins`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json({ engine: 'mysql', plugins: await my.plugins(conn) });
    else if (server.engine === 'postgres') {
      const db = dbParam(req, false) || server.database || 'postgres';
      assertDbAllowed(server, db);
      res.json({ engine: 'postgres', database: db, extensions: await pg.extensions(conn, db) });
    } else res.json({ engine: 'sqlite', ...(await lite.plugins(conn)) });
  });

  r.post(`${base}/extensions`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'postgres') throw unsupported();
    const b = z
      .object({
        db: z.string().min(1),
        name: z.string().min(1),
        action: z.enum(['create', 'drop', 'update']),
        schema: z.string().optional(),
        cascade: z.boolean().optional(),
      })
      .parse(req.body);
    assertDbAllowed(server, b.db);
    res.json({
      sql: await pg.extensionAction(conn, b.db, b.name, b.action, b.schema, b.cascade),
      executed: true,
    });
  });

  // ---------------------------------------------------------------- Maintenance (SQLite, VACUUM PostgreSQL)

  r.post(`${base}/maintenance`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'sqlite') {
      const b = z
        .object({
          action: z.enum([
            'integrity_check',
            'quick_check',
            'foreign_key_check',
            'vacuum',
            'analyze',
            'optimize',
            'wal_checkpoint',
            'reindex',
          ]),
          db: z.string().default('main'),
        })
        .parse(req.body);
      res.json(await lite.maintenance(conn, b.action, b.db));
    } else if (server.engine === 'postgres') {
      const b = z
        .object({
          db: z.string().min(1),
          full: z.boolean().optional(),
          analyze: z.boolean().optional(),
          freeze: z.boolean().optional(),
        })
        .parse(req.body);
      assertDbAllowed(server, b.db);
      res.json({ sql: (await pg.vacuumDatabase(conn, b.db, b))[0], rows: [] });
    } else throw unsupported();
  });

  // ---------------------------------------------------------------- Journaux binaires

  r.get(`${base}/binlog`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'mysql') throw unsupported();
    const logs = await my.binlogs(conn);
    const log = typeof req.query.log === 'string' && req.query.log ? req.query.log : logs[0]?.name;
    const offset = Number(req.query.offset ?? 0) || 0;
    const limit = Number(req.query.limit ?? 25) || 25;
    if (log && !logs.some((l) => l.name === log))
      throw new HttpError(404, 'UNKNOWN_LOG', `Journal inconnu : ${log}`);
    res.json({
      logs,
      log: log ?? null,
      offset,
      limit,
      events: log ? await my.binlogEvents(conn, log, offset, limit) : [],
    });
  });

  // ---------------------------------------------------------------- Réplication

  r.get(`${base}/replication`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') res.json(await my.replication(conn));
    else if (server.engine === 'postgres') {
      const db = dbParam(req, false) || server.database || 'postgres';
      assertDbAllowed(server, db);
      res.json(await pg.replication(conn, db));
    } else throw unsupported();
  });

  r.post(`${base}/replication/action`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'mysql') throw unsupported();
    const b = z
      .object({
        action: z.enum(['start', 'stop', 'reset', 'skip']),
        thread: z.enum(['io', 'sql', 'both']).optional(),
        channel: z.string().optional(),
        count: z.number().int().positive().optional(),
      })
      .parse(req.body);
    await my.replicationAction(conn, b.action, b);
    res.json({ ok: true });
  });

  r.post(`${base}/replication/replica`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'mysql') throw unsupported();
    const b = z
      .object({
        host: z.string().min(1),
        port: z.number().int().positive().default(3306),
        user: z.string().min(1),
        password: z.string(),
        channel: z.string().optional(),
        autoPosition: z.boolean().optional(),
        logFile: z.string().optional(),
        logPos: z.number().int().optional(),
      })
      .parse(req.body);
    res.json({ sql: [await my.configureReplica(conn, b)], executed: true });
  });

  r.post(`${base}/replication/primary-config`, async (req, res) => {
    const { server } = await use(req);
    if (server.engine !== 'mysql') throw unsupported();
    const b = z
      .object({
        serverId: z.number().int().positive(),
        mode: z.enum(['all', 'only', 'except']),
        databases: z.array(z.string()),
      })
      .parse(req.body);
    res.json({ config: my.primaryConfig(b) });
  });

  r.post(`${base}/replication/publications`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'postgres') throw unsupported();
    const b = z
      .object({
        db: z.string().min(1),
        action: z.enum(['create', 'drop']),
        name: z.string().min(1),
        allTables: z.boolean().optional(),
        tables: z.array(z.string()).optional(),
        operations: z.array(z.enum(['insert', 'update', 'delete', 'truncate'])).optional(),
      })
      .parse(req.body);
    assertDbAllowed(server, b.db);
    res.json({ sql: await pg.publication(conn, b.db, b), executed: true });
  });

  r.post(`${base}/replication/subscriptions`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'postgres') throw unsupported();
    const b = z
      .object({
        db: z.string().min(1),
        action: z.enum(['create', 'drop', 'enable', 'disable', 'refresh']),
        name: z.string().min(1),
        conninfo: z.string().optional(),
        publications: z.array(z.string()).optional(),
      })
      .parse(req.body);
    assertDbAllowed(server, b.db);
    res.json({ sql: await pg.subscription(conn, b.db, b), executed: true });
  });

  // ---------------------------------------------------------------- Comptes (MySQL) / rôles (PostgreSQL)

  const acct = z.object({ user: z.string(), host: z.string() });

  r.get(`${base}/users`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') {
      res.json({
        engine: 'mysql',
        accounts: await my.accounts(conn),
        plugins: await my.authPlugins(conn),
        catalog: await my.privilegeCatalog(conn),
      });
    } else if (server.engine === 'postgres') {
      res.json({ engine: 'postgres', roles: await pg.roles(conn), catalog: pg.PG_PRIVILEGES });
    } else throw unsupported();
  });

  r.get(`${base}/users/detail`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') {
      const { user, host } = acct.parse(req.query);
      res.json(await my.accountDetail(conn, user, host));
    } else if (server.engine === 'postgres') {
      const role = z.object({ role: z.string().min(1) }).parse(req.query).role;
      const db = dbParam(req, false) || server.database || 'postgres';
      assertDbAllowed(server, db);
      const all = await pg.roles(conn);
      const info = all.find((x) => x.name === role);
      if (!info) throw new HttpError(404, 'UNKNOWN_ROLE', `Rôle inconnu : ${role}`);
      res.json({ role: info, database: db, privileges: await pg.privileges(conn, db, { role }) });
    } else throw unsupported();
  });

  r.post(`${base}/users`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') {
      const b = z
        .object({
          user: z.string().max(80),
          host: z.string().min(1).max(255),
          password: z.string().optional(),
          plugin: z.string().optional(),
          database: z.enum(['none', 'same', 'wildcard']).optional(),
          role: z.boolean().optional(),
          privileges: z.array(z.string()).optional(),
        })
        .parse(req.body);
      const sql = await my.createAccount(conn, b);
      if (b.privileges?.length)
        sql.push(
          ...(await my.setPrivileges(conn, b.user, b.host, { level: 'global', privileges: b.privileges })),
        );
      res.json({ sql, executed: true });
    } else if (server.engine === 'postgres') {
      const b = z
        .object({
          name: z.string().min(1).max(63),
          login: z.boolean().optional(),
          superuser: z.boolean().optional(),
          createdb: z.boolean().optional(),
          createrole: z.boolean().optional(),
          inherit: z.boolean().optional(),
          replication: z.boolean().optional(),
          bypassrls: z.boolean().optional(),
          password: z.string().nullable().optional(),
          connectionLimit: z.number().int().optional(),
          validUntil: z.string().nullable().optional(),
          memberOf: z.array(z.string()).optional(),
          comment: z.string().optional(),
          createDatabase: z.boolean().optional(),
        })
        .parse(req.body);
      res.json({ sql: await pg.createRole(conn, b), executed: true });
    } else throw unsupported();
  });

  r.patch(`${base}/users`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') {
      const b = acct
        .extend({
          password: z.string().optional(),
          plugin: z.string().optional(),
          lock: z.boolean().optional(),
          expire: z.union([z.enum(['now', 'never', 'default']), z.number().int().positive()]).optional(),
          limits: z
            .object({
              maxQueries: z.number(),
              maxUpdates: z.number(),
              maxConnections: z.number(),
              maxUserConnections: z.number(),
            })
            .optional(),
          ssl: z
            .object({
              type: z.enum(['NONE', 'SSL', 'X509', 'SPECIFIED']),
              cipher: z.string().optional(),
              issuer: z.string().optional(),
              subject: z.string().optional(),
            })
            .optional(),
          roles: z.array(z.string()).optional(),
          defaultRoles: z.array(z.string()).optional(),
          copyTo: acct.extend({ mode: z.enum(['keep', 'delete', 'revoke', 'rename']) }).optional(),
        })
        .parse(req.body);
      const sql = await my.alterAccount(conn, b.user, b.host, b);
      if (b.roles) sql.push(...(await my.setRoles(conn, b.user, b.host, b.roles, b.defaultRoles ?? [])));
      if (b.copyTo) sql.push(...(await my.copyAccount(conn, b, b.copyTo, b.copyTo.mode)));
      res.json({ sql, executed: true });
    } else if (server.engine === 'postgres') {
      const b = z
        .object({
          name: z.string().min(1),
          rename: z.string().optional(),
          login: z.boolean().optional(),
          superuser: z.boolean().optional(),
          createdb: z.boolean().optional(),
          createrole: z.boolean().optional(),
          inherit: z.boolean().optional(),
          replication: z.boolean().optional(),
          bypassrls: z.boolean().optional(),
          password: z.string().nullable().optional(),
          connectionLimit: z.number().int().optional(),
          validUntil: z.string().nullable().optional(),
          memberOf: z.array(z.string()).optional(),
          comment: z.string().optional(),
        })
        .parse(req.body);
      res.json({ sql: await pg.alterRole(conn, b.name, b), executed: true });
    } else throw unsupported();
  });

  r.delete(`${base}/users`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') {
      const b = z
        .object({ accounts: z.array(acct).min(1), dropDatabases: z.boolean().optional() })
        .parse(req.body);
      res.json({ sql: await my.dropAccounts(conn, b.accounts, Boolean(b.dropDatabases)), executed: true });
    } else if (server.engine === 'postgres') {
      const b = z
        .object({
          roles: z.array(z.string().min(1)).min(1),
          reassignTo: z.string().optional(),
          db: z.string().optional(),
        })
        .parse(req.body);
      if (b.db) assertDbAllowed(server, b.db);
      res.json({ sql: await pg.dropRoles(conn, b.roles, b.reassignTo, b.db), executed: true });
    } else throw unsupported();
  });

  r.post(`${base}/users/privileges`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine === 'mysql') {
      const b = acct
        .extend({
          level: z.enum(['global', 'database', 'table', 'routine']),
          db: z.string().optional(),
          table: z.string().optional(),
          routineType: z.enum(['PROCEDURE', 'FUNCTION']).optional(),
          privileges: z.array(z.string()),
          columns: z.record(z.string(), z.array(z.string())).optional(),
        })
        .parse(req.body);
      if (b.level !== 'global' && !b.db) throw new HttpError(400, 'DB_REQUIRED', 'Base de données requise.');
      res.json({ sql: await my.setPrivileges(conn, b.user, b.host, b), executed: true });
    } else if (server.engine === 'postgres') {
      const b = z
        .object({
          db: z.string().min(1),
          role: z.string().min(1),
          level: z.enum(['database', 'schema', 'table', 'sequence', 'function']),
          object: z.string().optional(),
          schema: z.string().optional(),
          table: z.string().optional(),
          all: z.boolean().optional(),
          privileges: z.array(z.string()),
          grantOption: z.boolean().optional(),
          columns: z.record(z.string(), z.array(z.string())).optional(),
        })
        .parse(req.body);
      assertDbAllowed(server, b.db);
      res.json({ sql: await pg.setPrivileges(conn, b.db, b), executed: true });
    } else throw unsupported();
  });

  r.post(`${base}/users/export`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'mysql') throw unsupported();
    const b = z.object({ accounts: z.array(acct).min(1) }).parse(req.body);
    res.json({ text: await my.exportGrants(conn, b.accounts) });
  });

  r.post(`${base}/users/flush`, async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'mysql') throw unsupported();
    await my.flushPrivileges(conn);
    res.json({ sql: ['FLUSH PRIVILEGES'], executed: true });
  });

  // ---------------------------------------------------------------- Privilèges d'une base / d'une table

  r.get('/srv/:srv/db/:db/privileges', async (req, res) => {
    const { conn, server } = await use(req);
    const db = String(req.params.db);
    assertDbAllowed(server, db);
    const table = typeof req.query.table === 'string' ? req.query.table : undefined;
    const schema = typeof req.query.schema === 'string' ? req.query.schema : undefined;
    if (server.engine === 'mysql') res.json({ engine: 'mysql', holders: await my.holders(conn, db, table) });
    else if (server.engine === 'postgres') {
      const privileges = await pg.privileges(conn, db, { schema, table });
      const rls = table ? await pg.rls(conn, db, schema ?? 'public', table) : null;
      res.json({
        engine: 'postgres',
        privileges,
        rls,
        roles: (await pg.roles(conn)).filter((x) => !x.builtin).map((x) => x.name),
      });
    } else throw unsupported();
  });

  r.post('/srv/:srv/db/:db/table/:table/rls', async (req, res) => {
    const { conn, server } = await use(req);
    if (server.engine !== 'postgres') throw unsupported();
    const db = String(req.params.db);
    assertDbAllowed(server, db);
    const b = z
      .object({
        schema: z.string().default('public'),
        enabled: z.boolean().optional(),
        forced: z.boolean().optional(),
        policy: z
          .object({
            action: z.enum(['create', 'drop']),
            name: z.string().min(1),
            permissive: z.boolean().optional(),
            command: z.string().optional(),
            roles: z.array(z.string()).optional(),
            using: z.string().optional(),
            check: z.string().optional(),
          })
          .optional(),
      })
      .parse(req.body);
    const table = String(req.params.table);
    const sql = await pg.setRls(conn, db, b.schema, table, b);
    if (b.policy) sql.push(...(await pg.policy(conn, db, b.schema, table, b.policy)));
    res.json({ sql, executed: true });
  });

  return r;
}
