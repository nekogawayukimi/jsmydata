import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mysqlDialect } from '@jsmydata/sql';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totp } from '../src/twofactor.js';
import { login, makeApp, server } from './helpers.js';

const url = process.env.JSMYDATA_TEST_MYSQL;

describe.skipIf(!url)('Lot 5 — routines, événements, déclencheurs, partitions (MySQL / MariaDB)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  const u = url ? new URL(url) : null;
  const db = 'jsmydata_lot5';
  const D = `/srv/my/db/${db}`;
  const params = () => ({
    host: u!.hostname,
    port: Number(u!.port || 3306),
    user: decodeURIComponent(u!.username),
    password: decodeURIComponent(u!.password),
  });

  beforeAll(async () => {
    const admin = await mysqlDialect.connect(params());
    await admin.query(`DROP DATABASE IF EXISTS ${db}`);
    await admin.query(`CREATE DATABASE ${db}`);
    await admin.query(
      `CREATE TABLE ${db}.produit (id INT PRIMARY KEY, prix DECIMAL(8,2), maj INT DEFAULT 0)`,
    );
    await admin.query(
      `CREATE TABLE ${db}.mesure (id INT NOT NULL, annee INT NOT NULL, v INT, PRIMARY KEY (id, annee))`,
    );
    await admin.query(`INSERT INTO ${db}.produit VALUES (1, 10, 0), (2, 25, 0)`);
    await admin.close();
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-my5-'));
    ctx = makeApp(dir, [
      server({ id: 'my', engine: 'mysql', host: u!.hostname, port: Number(u!.port || 3306) }),
    ]);
    api = await login(ctx.app, { server: 'my', ...params() });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  it('crée, exécute, modifie et supprime une procédure et une fonction', async () => {
    const proc = {
      name: 'augmenter',
      kind: 'PROCEDURE',
      params: [
        { mode: 'IN', name: 'taux', type: 'DECIMAL(5,2)' },
        { mode: 'OUT', name: 'n', type: 'INT' },
      ],
      body: 'BEGIN\n  UPDATE produit SET prix = prix * (1 + taux / 100);\n  SELECT COUNT(*) INTO n FROM produit;\nEND',
      deterministic: false,
      security: 'DEFINER',
      dataAccess: 'MODIFIES SQL DATA',
      comment: 'Hausse des prix',
    };
    const prev = await api.post(`${D}/routines`, { form: proc, preview: true });
    expect(prev.body.sql[0]).toBe(
      "CREATE PROCEDURE `augmenter`(IN `taux` DECIMAL(5,2), OUT `n` INT)\nCOMMENT 'Hausse des prix'\nNOT DETERMINISTIC\nMODIFIES SQL DATA\nSQL SECURITY DEFINER\nBEGIN\n  UPDATE produit SET prix = prix * (1 + taux / 100);\n  SELECT COUNT(*) INTO n FROM produit;\nEND",
    );
    expect((await api.post(`${D}/routines`, { form: proc })).status).toBe(200);
    const fn = {
      name: 'ttc',
      kind: 'FUNCTION',
      params: [{ mode: 'IN', name: 'ht', type: 'DECIMAL(8,2)' }],
      returns: 'DECIMAL(8,2)',
      body: 'RETURN ht * 1.2',
      deterministic: true,
      dataAccess: 'NO SQL',
    };
    expect((await api.post(`${D}/routines`, { form: fn })).status).toBe(200);

    const list = await api.get(`${D}/routines`);
    expect(list.body.map((r: { name: string; kind: string }) => [r.name, r.kind])).toEqual([
      ['augmenter', 'PROCEDURE'],
      ['ttc', 'FUNCTION'],
    ]);
    expect(list.body[0].args).toMatch(/^IN taux decimal\(5,2\), OUT n int/);
    expect(list.body[1]).toMatchObject({ args: 'ht decimal(8,2)', returns: 'decimal(8,2)' });

    const exec = await api.post(`${D}/routines/execute`, {
      id: 'augmenter',
      kind: 'PROCEDURE',
      values: { taux: '10' },
    });
    expect(exec.status).toBe(200);
    const out = exec.body.results.at(-1);
    expect(String(out.rows[0][0])).toBe('2');
    const f = await api.post(`${D}/routines/execute`, { id: 'ttc', kind: 'FUNCTION', values: { ht: '10' } });
    expect(f.body.results[0].rows[0][0]).toBe('12.00');

    const detail = await api.get(`${D}/routines/detail?id=augmenter&kind=PROCEDURE`);
    expect(detail.body.form).toMatchObject({
      name: 'augmenter',
      kind: 'PROCEDURE',
      dataAccess: 'MODIFIES SQL DATA',
      comment: 'Hausse des prix',
    });
    expect(detail.body.form.params).toHaveLength(2);
    expect(detail.body.form.body).toContain('UPDATE produit');

    // Modification en erreur : l'ancienne procédure est restaurée.
    const broken = await api.post(`${D}/routines`, {
      form: { ...detail.body.form, body: 'BEGIN SELEC 1; END' },
      replace: { id: 'augmenter', kind: 'PROCEDURE' },
    });
    expect(broken.status).toBe(400);
    expect((await api.get(`${D}/routines`)).body.map((r: { name: string }) => r.name)).toContain('augmenter');

    const drop = await api.post(`${D}/routines/drop`, {
      items: [
        { id: 'augmenter', kind: 'PROCEDURE' },
        { id: 'ttc', kind: 'FUNCTION' },
      ],
    });
    expect(drop.body.sql).toEqual(['DROP PROCEDURE `augmenter`', 'DROP FUNCTION `ttc`']);
    expect((await api.get(`${D}/routines`)).body).toEqual([]);
  });

  it('crée et modifie un événement', async () => {
    const form = {
      name: 'purge',
      status: 'DISABLED',
      type: 'RECURRING',
      intervalValue: '1',
      intervalField: 'DAY',
      starts: '2030-01-01 03:00:00',
      body: 'DELETE FROM produit WHERE prix < 0',
      preserve: true,
      comment: 'nettoyage',
    };
    const prev = await api.post(`${D}/events`, { form, preview: true });
    expect(prev.body.sql[0]).toBe(
      "CREATE EVENT `purge`\nON SCHEDULE EVERY 1 DAY STARTS '2030-01-01 03:00:00'\nON COMPLETION PRESERVE\nDISABLE\nCOMMENT 'nettoyage'\nDO DELETE FROM produit WHERE prix < 0",
    );
    expect((await api.post(`${D}/events`, { form })).status).toBe(200);
    const list = await api.get(`${D}/events`);
    expect(list.body.events).toMatchObject([{ name: 'purge', status: 'DISABLED', type: 'RECURRING' }]);
    expect(['ON', 'OFF', 'DISABLED']).toContain(list.body.scheduler);
    const detail = await api.get(`${D}/events/detail?name=purge`);
    expect(detail.body.form).toMatchObject({
      type: 'RECURRING',
      intervalValue: '1',
      intervalField: 'DAY',
      preserve: true,
    });
    const edit = await api.post(`${D}/events`, {
      form: { ...detail.body.form, type: 'ONE TIME', executeAt: '2031-05-01 10:00:00' },
      replace: 'purge',
    });
    expect(edit.status).toBe(200);
    expect((await api.get(`${D}/events`)).body.events[0].type).toBe('ONE TIME');
    await api.post(`${D}/events/drop`, { names: ['purge'] });
  });

  it('crée un déclencheur et le retrouve depuis la table', async () => {
    const form = {
      name: 'trg_prix',
      table: 'produit',
      timing: 'BEFORE',
      events: ['UPDATE'],
      body: 'SET NEW.maj = OLD.maj + 1',
    };
    expect((await api.post(`${D}/triggers`, { form })).status).toBe(200);
    const t = await api.get(`${D}/triggers?table=produit`);
    expect(t.body.triggers).toMatchObject([
      { name: 'trg_prix', table: 'produit', timing: 'BEFORE', event: 'UPDATE' },
    ]);
    await api.post('/srv/my/sql', { sql: 'UPDATE produit SET prix = 1 WHERE id = 1', db });
    const r = await api.post('/srv/my/sql', { sql: 'SELECT maj FROM produit WHERE id = 1', db });
    expect(r.body.results[0].rows[0][0]).toBe(1);
    const bad = await api.post(`${D}/triggers`, { form: { ...form, events: ['INSERT', 'UPDATE'] } });
    expect(bad.status).toBe(400);
    await api.post(`${D}/triggers/drop`, { items: [{ name: 'trg_prix', table: 'produit' }] });
  });

  it('partitionne une table, agit sur une partition puis retire le partitionnement', async () => {
    const T = `${D}/tables/mesure/partitions`;
    const create = await api.post(T, {
      action: 'PARTITION',
      form: {
        method: 'RANGE',
        expression: 'annee',
        partitions: [
          { name: 'p2023', values: '2024' },
          { name: 'pmax', values: 'MAXVALUE' },
        ],
      },
    });
    expect(create.body.sql).toEqual([
      'ALTER TABLE `jsmydata_lot5`.`mesure` PARTITION BY RANGE (annee) (PARTITION `p2023` VALUES LESS THAN (2024), PARTITION `pmax` VALUES LESS THAN MAXVALUE)',
    ]);
    const list = await api.get(T);
    expect(list.body.partitioned).toBe(true);
    expect(list.body.parts.map((p: { name: string }) => p.name)).toEqual(['p2023', 'pmax']);
    const an = await api.post(T, { action: 'ANALYZE', partitions: ['p2023'] });
    expect(an.body.result.rows.length).toBeGreaterThan(0);
    expect((await api.post(T, { action: 'TRUNCATE', partitions: ['pmax'] })).status).toBe(200);
    expect((await api.post(T, { action: 'REMOVE' })).body.sql).toEqual([
      'ALTER TABLE `jsmydata_lot5`.`mesure` REMOVE PARTITIONING',
    ]);
    expect((await api.get(T)).body.partitioned).toBe(false);
  });

  it('double authentification : activation puis code exigé à la connexion', async () => {
    const setup = await api.post('/srv/my/twofactor/setup', {});
    expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\/JsMyData:/);
    expect(setup.body.qr).toContain('<svg');
    expect((await api.post('/srv/my/twofactor/enable', { code: '000000' })).status).toBe(400);
    expect((await api.post('/srv/my/twofactor/enable', { code: totp(setup.body.secret) })).body.enabled).toBe(
      true,
    );

    const agent = request.agent(ctx.app);
    const me = await agent.get('/api/v1/auth/me');
    const csrf = me.body.csrfToken;
    const first = await agent
      .post('/api/v1/auth/login')
      .set('x-csrf-token', csrf)
      .send({ server: 'my', ...params() });
    expect(first.status).toBe(401);
    expect(first.body.code).toBe('TWOFACTOR_REQUIRED');
    const wrong = await agent
      .post('/api/v1/auth/login')
      .set('x-csrf-token', csrf)
      .send({ server: 'my', ...params(), otp: '123456' });
    expect(wrong.body.code).toBe('TWOFACTOR_INVALID');
    const ok = await agent
      .post('/api/v1/auth/login')
      .set('x-csrf-token', csrf)
      .send({ server: 'my', ...params(), otp: totp(setup.body.secret) });
    expect(ok.status).toBe(200);
    expect(
      (await api.post('/srv/my/twofactor/disable', { code: totp(setup.body.secret) })).body.enabled,
    ).toBe(false);
  });
});
