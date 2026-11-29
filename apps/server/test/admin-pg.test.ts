import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { postgresDialect, type Connection } from '@jsmydata/sql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApp, server } from './helpers.js';

const url = process.env.JSMYDATA_TEST_PG;

describe.skipIf(!url)('Lot 4 — administration PostgreSQL', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  let admin: Connection;
  const u = url ? new URL(url) : null;
  const params = () => ({
    host: u!.hostname,
    port: Number(u!.port || 5432),
    user: decodeURIComponent(u!.username),
    password: decodeURIComponent(u!.password),
  });
  const P = '/srv/pg/admin';
  const db = 'jsmydata_lot4';

  beforeAll(async () => {
    admin = await postgresDialect.connect(params());
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    for (const r of ['jmd_lecteur', 'jmd_lecteur2', 'jmd_equipe'])
      await admin.query(`DROP ROLE IF EXISTS ${r}`);
    await admin.query(`CREATE DATABASE ${db}`);
    await admin.execute(
      'CREATE SCHEMA app; CREATE TABLE app.doc (id int PRIMARY KEY, auteur text, contenu text)',
      { database: db },
    );
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-admin-pg-'));
    ctx = makeApp(dir, [
      server({
        id: 'pg',
        engine: 'postgres',
        host: u!.hostname,
        port: Number(u!.port || 5432),
        database: 'postgres',
      }),
    ]);
    api = await login(ctx.app, { server: 'pg', user: params().user, password: params().password });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    for (const r of ['jmd_lecteur', 'jmd_lecteur2', 'jmd_equipe'])
      await admin.query(`DROP ROLE IF EXISTS ${r}`).catch(() => undefined);
    await admin.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('état, activité, statistiques, conseiller, réglages, jeux de caractères', async () => {
    const st = (await api.get(`${P}/status`)).body;
    expect(st.connections.max).toBeGreaterThan(0);
    expect(st.databases.some((d: { name: string }) => d.name === db)).toBe(true);
    expect((await api.get(`${P}/status/sample`)).body.values.backends).toBeGreaterThan(0);
    expect(
      (await api.get(`${P}/status/queries`)).body.commands.map((c: { name: string }) => c.name),
    ).toContain('inserted');
    expect(Object.keys((await api.get(`${P}/status/variables`)).body)).toContain('database.xact_commit');
    expect((await api.get(`${P}/advisor`)).body.map((a: { id: string }) => a.id)).toContain('pgCacheHit');
    const vars = (await api.get(`${P}/variables`)).body as {
      name: string;
      context: string;
      choices?: string[];
    }[];
    expect(vars.find((v) => v.name === 'work_mem')?.context).toBe('user');
    expect(vars.find((v) => v.name === 'wal_level')?.choices).toContain('logical');
    const cs = (await api.get(`${P}/charsets`)).body;
    expect(
      cs.charsets.some((c: { name: string; isDefault: boolean }) => c.name === 'UTF8' && c.isDefault),
    ).toBe(true);
  });

  it('processus : annulation et arrêt d’une session', async () => {
    const victim = await postgresDialect.connect(params());
    const pid = victim.backendId('postgres')!;
    const list = (await api.get(`${P}/processes`)).body;
    expect(list.rows.some((r: { pid: number }) => r.pid === pid)).toBe(true);
    expect((await api.post(`${P}/processes/${pid}/kill`, { mode: 'connection' })).status).toBe(200);
    await expect(victim.query('SELECT 1')).rejects.toThrow();
    await victim.close().catch(() => undefined);
  });

  it('réglages : ALTER SYSTEM puis réinitialisation', async () => {
    expect(
      (await api.put(`${P}/variables/log_min_duration_statement`, { value: '2500', scope: 'global' })).status,
    ).toBe(200);
    expect(
      (
        await admin.query(
          "SELECT setting FROM pg_file_settings WHERE name = 'log_min_duration_statement' AND applied",
        )
      ).rows.length,
    ).toBe(1);
    expect(
      (await api.put(`${P}/variables/log_min_duration_statement`, { value: '', scope: 'reset' })).status,
    ).toBe(200);
  });

  it('extensions par base', async () => {
    const ext = (await api.get(`${P}/plugins?db=${db}`)).body;
    expect(ext.extensions.find((e: { name: string }) => e.name === 'plpgsql').installedVersion).toBeTruthy();
    const avail = ext.extensions.find(
      (e: { name: string; installedVersion: string | null }) =>
        !e.installedVersion && ['pgcrypto', 'hstore', 'citext'].includes(e.name),
    );
    if (avail) {
      expect((await api.post(`${P}/extensions`, { db, name: avail.name, action: 'create' })).status).toBe(
        200,
      );
      expect(
        (await api.get(`${P}/plugins?db=${db}`)).body.extensions.find(
          (e: { name: string }) => e.name === avail.name,
        ).installedVersion,
      ).toBeTruthy();
      expect((await api.post(`${P}/extensions`, { db, name: avail.name, action: 'drop' })).status).toBe(200);
    }
  });

  it('rôles : création, appartenances, droits base / schéma / table / colonnes, RLS, suppression', async () => {
    expect((await api.post(`${P}/users`, { name: 'jmd_equipe' })).status).toBe(200);
    const c = await api.post(`${P}/users`, {
      name: 'jmd_lecteur',
      login: true,
      password: 'Secret#1',
      connectionLimit: 3,
      memberOf: ['jmd_equipe'],
      comment: 'Lecture seule',
    });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.sql.join()).not.toContain('Secret#1');
    const list = (await api.get(`${P}/users`)).body.roles as {
      name: string;
      login: boolean;
      memberOf: string[];
      connectionLimit: number;
      comment: string;
    }[];
    expect(list.find((r) => r.name === 'jmd_lecteur')).toMatchObject({
      login: true,
      memberOf: ['jmd_equipe'],
      connectionLimit: 3,
      comment: 'Lecture seule',
    });

    const grant = (b: Record<string, unknown>) =>
      api.post(`${P}/users/privileges`, { db, role: 'jmd_lecteur', ...b });
    expect(
      (await grant({ level: 'database', object: db, privileges: ['CONNECT', 'TEMPORARY'] })).status,
    ).toBe(200);
    expect((await grant({ level: 'schema', object: 'app', privileges: ['USAGE'] })).status).toBe(200);
    const t = await grant({
      level: 'table',
      schema: 'app',
      table: 'doc',
      privileges: ['SELECT'],
      grantOption: true,
      columns: { UPDATE: ['contenu'] },
    });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    const d = (await api.get(`${P}/users/detail?role=jmd_lecteur&db=${db}`)).body;
    expect(
      d.privileges.databases
        .filter((p: { object: string }) => p.object === db)
        .map((p: { privilege: string }) => p.privilege)
        .sort(),
    ).toEqual(['CONNECT', 'TEMPORARY']);
    expect(d.privileges.schemas).toEqual([expect.objectContaining({ object: 'app', privilege: 'USAGE' })]);
    expect(d.privileges.tables).toEqual([
      expect.objectContaining({ object: 'doc', privilege: 'SELECT', grantable: true }),
    ]);
    expect(d.privileges.columns).toEqual([
      expect.objectContaining({ column: 'contenu', privilege: 'UPDATE' }),
    ]);
    expect(
      (await admin.query("SELECT has_table_privilege('jmd_lecteur', 'app.doc', 'SELECT') AS ok", [], db))
        .rows[0]!.ok,
    ).toBe(true);

    // Onglet Privilèges de la table, et sécurité au niveau des lignes.
    const tp = (await api.get(`/srv/pg/db/${db}/privileges?schema=app&table=doc`)).body;
    expect(tp.privileges.owner).toBe(params().user);
    expect(tp.rls).toEqual({ enabled: false, forced: false, policies: [] });
    const pol = await api.post(`/srv/pg/db/${db}/table/doc/rls`, {
      schema: 'app',
      enabled: true,
      forced: true,
      policy: {
        action: 'create',
        name: 'mes_docs',
        command: 'SELECT',
        roles: ['jmd_lecteur'],
        using: 'auteur = current_user',
      },
    });
    expect(pol.status, JSON.stringify(pol.body)).toBe(200);
    const rls = (await api.get(`/srv/pg/db/${db}/privileges?schema=app&table=doc`)).body.rls;
    expect(rls).toMatchObject({
      enabled: true,
      forced: true,
      policies: [
        { name: 'mes_docs', command: 'SELECT', roles: ['jmd_lecteur'], using: '(auteur = CURRENT_USER)' },
      ],
    });
    await api.post(`/srv/pg/db/${db}/table/doc/rls`, {
      schema: 'app',
      enabled: false,
      policy: { action: 'drop', name: 'mes_docs' },
    });

    const alt = await api.patch(`${P}/users`, {
      name: 'jmd_lecteur',
      rename: 'jmd_lecteur2',
      createdb: true,
      memberOf: [],
      validUntil: '2030-01-01',
    });
    expect(alt.status, JSON.stringify(alt.body)).toBe(200);
    const after = (await api.get(`${P}/users`)).body.roles.find(
      (r: { name: string }) => r.name === 'jmd_lecteur2',
    );
    expect(after).toMatchObject({ createdb: true, memberOf: [] });
    expect(after.validUntil).toMatch(/^2030-01-01/);

    const drop = await api.del(`${P}/users`, {
      roles: ['jmd_lecteur2', 'jmd_equipe'],
      reassignTo: params().user,
      db,
    });
    expect(drop.status, JSON.stringify(drop.body)).toBe(200);
    expect(
      (await admin.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'jmd\\_%'")).rows[0]!.n,
    ).toBe(0);
  });

  it('réplication logique : publication et VACUUM de la base', async () => {
    const rep = (await api.get(`${P}/replication?db=${db}`)).body;
    expect(rep).toHaveProperty('walLevel');
    expect(
      (
        await api.post(`${P}/replication/publications`, {
          db,
          action: 'create',
          name: 'pub_docs',
          tables: ['app.doc'],
          operations: ['insert', 'update'],
        })
      ).status,
    ).toBe(200);
    const pubs = (await api.get(`${P}/replication?db=${db}`)).body.publications;
    expect(pubs).toEqual([
      expect.objectContaining({ pubname: 'pub_docs', tables: 'app.doc', pubinsert: true, pubdelete: false }),
    ]);
    await api.post(`${P}/replication/publications`, { db, action: 'drop', name: 'pub_docs' });
    const vac = await api.post(`${P}/maintenance`, { db, analyze: true });
    expect(vac.body.sql).toBe('VACUUM (ANALYZE, VERBOSE)');
  });
});
