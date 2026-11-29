import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mysqlDialect, type Connection } from '@jsmydata/sql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApp, server } from './helpers.js';

const url = process.env.JSMYDATA_TEST_MYSQL;

describe.skipIf(!url)('Lot 4 — administration MySQL / MariaDB', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  let admin: Connection;
  let maria = false;
  const u = url ? new URL(url) : null;
  const params = () => ({
    host: u!.hostname,
    port: Number(u!.port || 3306),
    user: decodeURIComponent(u!.username),
    password: decodeURIComponent(u!.password),
  });
  const P = '/srv/my/admin';

  beforeAll(async () => {
    admin = await mysqlDialect.connect(params());
    maria = (await admin.serverVersion()).product === 'MariaDB';
    for (const q of [
      "DROP USER IF EXISTS 'jmd_lot4'@'localhost', 'jmd_lot4'@'%', 'jmd_copie'@'%', 'jmd_role'",
      'DROP DATABASE IF EXISTS jmd_lot4',
      'DROP DATABASE IF EXISTS jmd_lot4_data',
    ])
      await admin.execute(q).catch(() => undefined);
    await admin.execute("DROP ROLE IF EXISTS 'jmd_role'").catch(() => undefined);
    await admin.execute('CREATE DATABASE jmd_lot4_data');
    await admin.execute(
      'CREATE TABLE jmd_lot4_data.t (id INT PRIMARY KEY, nom VARCHAR(20), secret VARCHAR(20))',
    );
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-admin-my-'));
    ctx = makeApp(dir, [
      server({ id: 'my', engine: 'mysql', host: u!.hostname, port: Number(u!.port || 3306) }),
    ]);
    api = await login(ctx.app, { server: 'my', user: params().user, password: params().password });
  });
  afterAll(async () => {
    await admin.execute("DROP USER IF EXISTS 'jmd_lot4'@'%', 'jmd_copie'@'%'").catch(() => undefined);
    await admin.execute("DROP ROLE IF EXISTS 'jmd_role'").catch(() => undefined);
    await admin.execute('DROP DATABASE IF EXISTS jmd_lot4').catch(() => undefined);
    await admin.execute('DROP DATABASE IF EXISTS jmd_lot4_data').catch(() => undefined);
    await ctx.manager.closeAll();
    await admin.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('état, échantillon, statistiques des requêtes, conseiller, variables d’état', async () => {
    const st = (await api.get(`${P}/status`)).body;
    expect(st.uptime).toBeGreaterThan(0);
    expect(Number(st.status.Questions)).toBeGreaterThan(0);
    const s1 = (await api.get(`${P}/status/sample`)).body;
    expect(s1.values.Questions).toBeGreaterThan(0);
    const q = (await api.get(`${P}/status/queries`)).body;
    expect(q.commands.some((c: { name: string }) => c.name === 'select')).toBe(true);
    const adv = (await api.get(`${P}/advisor`)).body as { id: string; triggered: boolean }[];
    expect(adv.map((a) => a.id)).toContain('slowLog');
    expect(Object.keys((await api.get(`${P}/status/variables`)).body)).toContain('Uptime');
  });

  it('processus : liste et arrêt d’une connexion', async () => {
    const victim = await mysqlDialect.connect(params());
    const id = victim.backendId();
    const list = (await api.get(`${P}/processes`)).body;
    expect(list.rows.some((r: Record<string, unknown>) => Number(r.Id) === id)).toBe(true);
    expect((await api.post(`${P}/processes/${id}/kill`, { mode: 'connection' })).status).toBe(200);
    await expect(victim.query('SELECT 1')).rejects.toThrow();
    await victim.close().catch(() => undefined);
  });

  it('variables : liste, modification de session et globale', async () => {
    const vars = (await api.get(`${P}/variables`)).body as { name: string; value: string }[];
    const old = vars.find((v) => v.name === 'max_connections')!.value;
    expect(
      (await api.put(`${P}/variables/max_connections`, { value: String(Number(old) + 1), scope: 'global' }))
        .status,
    ).toBe(200);
    expect(Number((await admin.query('SELECT @@GLOBAL.max_connections AS v')).rows[0]!.v)).toBe(
      Number(old) + 1,
    );
    await api.put(`${P}/variables/max_connections`, { value: old, scope: 'global' });
    expect((await api.put(`${P}/variables/bad name`, { value: '1' })).status).toBe(400);
  });

  it('jeux de caractères, moteurs, détail InnoDB, extensions, journaux binaires, réplication', async () => {
    const cs = (await api.get(`${P}/charsets`)).body;
    expect(cs.charsets.some((c: { name: string }) => c.name === 'utf8mb4')).toBe(true);
    expect(cs.collations.some((c: { isDefault: boolean }) => c.isDefault)).toBe(true);
    const eng = (await api.get(`${P}/engines`)).body as { name: string }[];
    expect(eng.map((e) => e.name)).toContain('InnoDB');
    const inno = (await api.get(`${P}/engines/InnoDB`)).body;
    expect(inno.variables.some((v: { name: string }) => v.name === 'innodb_buffer_pool_size')).toBe(true);
    expect(
      (await api.get(`${P}/plugins`)).body.plugins.some((p: { name: string }) => p.name === 'InnoDB'),
    ).toBe(true);
    const bl = (await api.get(`${P}/binlog`)).body;
    if (bl.logs.length) {
      expect(bl.events.length).toBeGreaterThan(0);
      expect(bl.events[0]).toHaveProperty('Event_type');
    }
    const rep = (await api.get(`${P}/replication`)).body;
    expect(rep).toHaveProperty('serverId');
    const cfg = (
      await api.post(`${P}/replication/primary-config`, { serverId: 7, mode: 'only', databases: ['a', 'b'] })
    ).body;
    expect(cfg.config).toContain('binlog-do-db = b');
  });

  it('comptes : création avec base du même nom, privilèges globaux, base, table et colonnes', async () => {
    const created = await api.post(`${P}/users`, {
      user: 'jmd_lot4',
      host: '%',
      password: 'Secret#123',
      database: 'same',
      privileges: ['SELECT', 'PROCESS'],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.sql.join('\n')).not.toContain('Secret#123');
    const list = (await api.get(`${P}/users`)).body;
    const a = list.accounts.find(
      (x: { user: string; host: string }) => x.user === 'jmd_lot4' && x.host === '%',
    );
    expect(a.global.sort()).toEqual(['PROCESS', 'SELECT']);
    expect(a.hasPassword).toBe(true);
    expect(
      a.grants.some((g: { level: string; db: string }) => g.level === 'database' && g.db === 'jmd_lot4'),
    ).toBe(true);

    const ok = (b: Record<string, unknown>) =>
      api.post(`${P}/users/privileges`, { user: 'jmd_lot4', host: '%', ...b });
    expect(
      (await ok({ level: 'database', db: 'jmd_lot4_data', privileges: ['SELECT', 'INSERT', 'GRANT'] }))
        .status,
    ).toBe(200);
    expect(
      (
        await ok({
          level: 'table',
          db: 'jmd_lot4_data',
          table: 't',
          privileges: ['DELETE'],
          columns: { UPDATE: ['nom'], SELECT: ['id', 'nom'] },
        })
      ).status,
    ).toBe(200);
    const d = (await api.get(`${P}/users/detail?user=jmd_lot4&host=%25`)).body;
    const dbg = d.grants.find(
      (g: { level: string; db: string }) => g.level === 'database' && g.db === 'jmd_lot4_data',
    );
    expect(dbg.privileges.sort()).toEqual(['GRANT', 'INSERT', 'SELECT']);
    expect(dbg.grantOption).toBe(true);
    const tg = d.grants.find((g: { level: string }) => g.level === 'table');
    expect(tg.privileges).toEqual(['DELETE']);
    expect(tg.columns).toEqual({ SELECT: ['id', 'nom'], UPDATE: ['nom'] });
    // Retrait complet au niveau global.
    await ok({ level: 'global', privileges: [] });
    expect(
      (await api.get(`${P}/users/detail?user=jmd_lot4&host=%25`)).body.grants.find(
        (g: { level: string }) => g.level === 'global',
      )?.privileges ?? [],
    ).toEqual([]);

    const holders = (await api.get('/srv/my/db/jmd_lot4_data/privileges')).body.holders as {
      user: string;
      level: string;
    }[];
    expect(
      holders
        .filter((h) => h.user === 'jmd_lot4')
        .map((h) => h.level)
        .sort(),
    ).toEqual(['database', 'table']);
    const th = (await api.get('/srv/my/db/jmd_lot4_data/privileges?table=t')).body.holders as {
      user: string;
      level: string;
    }[];
    expect(th.some((h) => h.user === 'jmd_lot4' && h.level === 'table')).toBe(true);
  });

  it('comptes : verrouillage, limites, SSL, mot de passe, rôles, copie, export, suppression', async () => {
    const patch = (b: Record<string, unknown>) =>
      api.patch(`${P}/users`, { user: 'jmd_lot4', host: '%', ...b });
    expect(
      (
        await patch({
          lock: true,
          limits: { maxQueries: 100, maxUpdates: 0, maxConnections: 5, maxUserConnections: 2 },
          ssl: { type: 'SSL' },
        })
      ).status,
    ).toBe(200);
    let d = (await api.get(`${P}/users/detail?user=jmd_lot4&host=%25`)).body;
    expect(d.locked).toBe(true);
    expect(d.limits).toMatchObject({ maxQueries: 100, maxConnections: 5, maxUserConnections: 2 });
    expect(d.ssl.type).toBe('SSL');
    await patch({ lock: false, ssl: { type: 'NONE' }, password: 'Autre#456' });
    d = (await api.get(`${P}/users/detail?user=jmd_lot4&host=%25`)).body;
    expect(d.locked).toBe(false);

    const role = await api.post(`${P}/users`, { user: 'jmd_role', host: '%', role: true });
    expect(role.status, JSON.stringify(role.body)).toBe(200);
    const roleName = maria ? 'jmd_role' : 'jmd_role@%';
    const r = await patch({ roles: [roleName], defaultRoles: [roleName] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    d = (await api.get(`${P}/users/detail?user=jmd_lot4&host=%25`)).body;
    expect(d.roles.map((x: { name: string }) => x.name)).toContain('jmd_role');
    expect(d.defaultRoles.join()).toContain('jmd_role');

    const copy = await patch({ copyTo: { user: 'jmd_copie', host: '%', mode: 'keep' } });
    expect(copy.status, JSON.stringify(copy.body)).toBe(200);
    const c = (await api.get(`${P}/users/detail?user=jmd_copie&host=%25`)).body;
    expect(
      c.grants
        .find((g: { level: string; db: string }) => g.level === 'database' && g.db === 'jmd_lot4_data')
        .privileges.sort(),
    ).toEqual(['GRANT', 'INSERT', 'SELECT']);

    const exp = (await api.post(`${P}/users/export`, { accounts: [{ user: 'jmd_lot4', host: '%' }] })).body
      .text as string;
    expect(exp).toMatch(/CREATE USER .*jmd_lot4/);
    expect(exp).toContain('GRANT SELECT, INSERT ON `jmd_lot4_data`.*');
    expect((await api.post(`${P}/users/flush`, {})).status).toBe(200);

    const del = await api.del(`${P}/users`, {
      accounts: [
        { user: 'jmd_lot4', host: '%' },
        { user: 'jmd_copie', host: '%' },
      ],
      dropDatabases: true,
    });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(
      Number(
        (await admin.query("SELECT COUNT(*) AS n FROM mysql.user WHERE User IN ('jmd_lot4', 'jmd_copie')"))
          .rows[0]!.n,
      ),
    ).toBe(0);
    expect(
      Number(
        (
          await admin.query(
            "SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'jmd_lot4'",
          )
        ).rows[0]!.n,
      ),
    ).toBe(0);
  });
});
