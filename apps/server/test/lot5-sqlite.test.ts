import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { statementTarget } from '../src/features.js';
import { parseSqliteTrigger } from '../src/programs.js';
import { base32Decode, base32Encode, hotp, totp, verifyTotp } from '../src/twofactor.js';
import { login, makeApp, server } from './helpers.js';

describe('Lot 5 — utilitaires', () => {
  it('TOTP conforme à la RFC 6238 (secret de test « 12345678901234567890 »)', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    // Vecteurs de la RFC 4226 (HOTP) : 755224, 287082…
    expect(hotp(secret, 0)).toBe('755224');
    expect(hotp(secret, 1)).toBe('287082');
    // RFC 6238 : T = 59 s → 94287082 (8 chiffres), soit 287082 sur 6 chiffres.
    expect(totp(secret, 59_000)).toBe('287082');
    expect(verifyTotp(secret, '287082', 59_000)).toBe(true);
    expect(verifyTotp(secret, '287082', 59_000 + 90_000)).toBe(false);
  });

  it('repère la table visée par une instruction', () => {
    expect(statementTarget('INSERT INTO `db`.`t` VALUES (1)')).toEqual({ kind: 'dml', db: 'db', table: 't' });
    expect(statementTarget('update "x" set a=1')).toEqual({ kind: 'dml', table: 'x' });
    expect(statementTarget('DELETE FROM t WHERE 1')).toEqual({ kind: 'dml', table: 't' });
    expect(statementTarget('ALTER TABLE t ADD c INT')).toEqual({ kind: 'ddl', table: 't' });
    expect(statementTarget('CREATE INDEX i ON t (a)')).toEqual({ kind: 'ddl', table: 't' });
    expect(statementTarget('SELECT * FROM t')).toBeNull();
  });

  it('analyse un déclencheur SQLite', () => {
    const p = parseSqliteTrigger(
      'CREATE TRIGGER "trg" AFTER UPDATE OF "a", b ON "t" FOR EACH ROW WHEN NEW.a > 0 BEGIN\n  UPDATE log SET n = n + 1;\nEND',
    );
    expect(p).toMatchObject({ timing: 'AFTER', events: ['UPDATE'], columns: ['a', 'b'], when: 'NEW.a > 0' });
    expect(p.body).toBe('UPDATE log SET n = n + 1;');
  });
});

describe('Lot 5 — fonctions avancées (SQLite)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  const D = '/srv/lite/db/main';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-lot5-'));
    const db = new Database(join(dir, 'app.sqlite'));
    db.exec(`
      CREATE TABLE client (id INTEGER PRIMARY KEY, nom TEXT NOT NULL, ville TEXT, cp TEXT);
      CREATE TABLE commande (id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES client(id), total REAL);
      CREATE TABLE journal (n INTEGER);
      INSERT INTO journal VALUES (0);
      INSERT INTO client VALUES (1, 'Ana', 'Lyon', '69000'), (2, 'Bo', 'Lyon', '69000'), (3, 'Cy', 'Nice', '06000');
      INSERT INTO commande VALUES (1, 1, 10), (2, 1, 20), (3, 3, 5);
    `);
    db.close();
    ctx = makeApp(dir, [server({ id: 'lite', engine: 'sqlite' })]);
    api = await login(ctx.app, { server: 'lite', file: 'app.sqlite' });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  it('crée, lit, modifie et supprime un déclencheur', async () => {
    const form = {
      name: 'trg_cmd',
      table: 'commande',
      timing: 'AFTER',
      events: ['INSERT'],
      body: 'UPDATE journal SET n = n + 1',
    };
    const prev = await api.post(`${D}/triggers`, { form, preview: true });
    expect(prev.body.sql[0]).toBe(
      'CREATE TRIGGER "main"."trg_cmd" AFTER INSERT ON "commande"\nFOR EACH ROW\nBEGIN\nUPDATE journal SET n = n + 1;\nEND',
    );
    expect((await api.post(`${D}/triggers`, { form })).status).toBe(200);
    const list = await api.get(`${D}/triggers`);
    expect(list.body.triggers).toEqual([
      { name: 'trg_cmd', table: 'commande', timing: 'AFTER', event: 'INSERT', enabled: true, definer: '' },
    ]);
    const detail = await api.get(`${D}/triggers/detail?name=trg_cmd`);
    expect(detail.body.form).toMatchObject({ table: 'commande', timing: 'AFTER', events: ['INSERT'] });
    // Modification : remplacement dans une transaction.
    const edit = await api.post(`${D}/triggers`, {
      form: { ...detail.body.form, body: 'UPDATE journal SET n = n + 10;' },
      replace: { name: 'trg_cmd', table: 'commande' },
    });
    expect(edit.status).toBe(200);
    await api.post('/srv/lite/sql', { sql: 'INSERT INTO commande VALUES (4, 2, 1)', db: 'main' });
    const n = await api.post('/srv/lite/sql', { sql: 'SELECT n FROM journal', db: 'main' });
    expect(n.body.results[0].rows[0][0]).toBe(10);
    expect(
      (await api.post(`${D}/triggers/drop`, { items: [{ name: 'trg_cmd', table: 'commande' }] })).status,
    ).toBe(200);
    expect((await api.get(`${D}/triggers`)).body.triggers).toEqual([]);
  });

  it('routines et événements indisponibles sous SQLite', async () => {
    expect((await api.get(`${D}/routines`)).status).toBe(404);
    expect((await api.get(`${D}/events`)).status).toBe(404);
  });

  it('préférences, signets, favoris et récents', async () => {
    expect((await api.put('/srv/lite/prefs', { prefs: { MaxRows: 50, NaturalOrder: true } })).status).toBe(
      200,
    );
    expect((await api.get('/srv/lite/prefs')).body.prefs).toEqual({ MaxRows: 50, NaturalOrder: true });
    const b = await api.post('/srv/lite/bookmarks', {
      label: 'Clients lyonnais',
      sql: "SELECT * FROM client WHERE ville = 'Lyon'",
      db: 'main',
    });
    expect(b.body.id).toBeTruthy();
    const list = await api.get('/srv/lite/bookmarks?db=main');
    expect(list.body).toMatchObject([{ label: 'Clients lyonnais', mine: true, shared: false }]);
    expect((await api.del(`/srv/lite/bookmarks/${b.body.id}`, {})).status).toBe(200);
    await api.post('/srv/lite/favorites', { db: 'main', table: 'client', on: true });
    await api.post('/srv/lite/recent', { db: 'main', table: 'commande' });
    const fav = await api.get('/srv/lite/favorites');
    expect(fav.body.favorites).toEqual([{ db: 'main', table: 'client' }]);
    expect(fav.body.recent[0]).toMatchObject({ db: 'main', table: 'commande' });
  });

  it('concepteur : tables, relations et positions', async () => {
    const d = await api.get(`${D}/designer`);
    expect(d.body.tables.map((t: { name: string }) => t.name).sort()).toEqual([
      'client',
      'commande',
      'journal',
    ]);
    expect(d.body.relations).toMatchObject([
      { table: 'commande', columns: ['client_id'], refTable: 'client', refColumns: ['id'] },
    ]);
    await api.put(`${D}/designer`, { positions: { client: { x: 10, y: 20 } } });
    expect((await api.get(`${D}/designer`)).body.positions).toEqual({ client: { x: 10, y: 20 } });
  });

  it('colonnes centrales', async () => {
    const r = await api.post(`${D}/central/from-tables`, { tables: ['client'], columns: ['nom', 'ville'] });
    expect(r.body.added).toBe(2);
    expect(r.body.columns.map((c: { name: string }) => c.name)).toEqual(['nom', 'ville']);
    const put = await api.put(`${D}/central`, { columns: [{ name: 'nom', type: 'TEXT', nullable: false }] });
    expect(put.body).toHaveLength(1);
  });

  it('requête par l’exemple avec jointure déduite de la clé étrangère', async () => {
    const spec = {
      columns: [
        { table: 'client', column: 'nom', show: true, sort: 'ASC', criteria: ["LIKE 'A%'", ''] },
        {
          table: 'commande',
          column: 'total',
          show: true,
          aggregate: 'SUM',
          alias: 'somme',
          criteria: ['', '> 3'],
        },
      ],
    };
    const r = await api.post(`${D}/qbe/sql`, { spec });
    expect(r.body.sql).toBe(
      'SELECT "client"."nom", SUM("commande"."total") AS "somme"\nFROM "client"\nLEFT JOIN "commande" ON "commande"."client_id" = "client"."id"\nWHERE "client"."nom" LIKE \'A%\' OR "commande"."total" > 3\nGROUP BY "client"."nom"\nORDER BY "client"."nom" ASC',
    );
    const run = await api.post('/srv/lite/sql', { sql: r.body.sql, db: 'main' });
    expect(run.body.results[0].rows).toEqual([
      ['Ana', 30],
      ['Cy', 5],
    ]);
    await api.post(`${D}/qbe/searches`, { name: 'ventes', spec });
    expect((await api.get(`${D}/qbe/searches`)).body[0].name).toBe('ventes');
  });

  it('suivi : version, journal des modifications', async () => {
    const v = await api.post(`${D}/tracking/client`, { action: 'create', ddl: true, dml: true });
    expect(v.body).toMatchObject({ version: 1, active: true });
    expect(v.body.createSql).toContain('CREATE TABLE client');
    await api.post('/srv/lite/sql', { sql: "UPDATE client SET ville = 'Paris' WHERE id = 2", db: 'main' });
    await api.post('/srv/lite/db/main/tables/client/rows', {
      rows: [{ id: { value: '9' }, nom: { value: 'Zoé' } }],
    });
    const log = await api.get(`${D}/tracking/client`);
    const entries = log.body[0].log.map((e: { sql: string }) => e.sql);
    expect(entries[0]).toBe("UPDATE client SET ville = 'Paris' WHERE id = 2");
    expect(entries.some((s: string) => s.includes("'Zoé'"))).toBe(true);
    const all = await api.get(`${D}/tracking`);
    expect(all.body.tracked[0]).toMatchObject({ table: 'client', active: true });
    await api.post(`${D}/tracking/client`, { action: 'deactivate', version: 1 });
    await api.post('/srv/lite/sql', { sql: 'DELETE FROM client WHERE id = 9', db: 'main' });
    expect((await api.get(`${D}/tracking/client`)).body[0].log).toHaveLength(entries.length);
  });

  it('transformations par colonne', async () => {
    await api.put(`${D}/tables/client/transformations`, {
      columns: {
        nom: { transformation: 'text_plain_substring', options: '0,2' },
        ville: { transformation: '', options: '' },
      },
    });
    expect((await api.get(`${D}/tables/client/transformations`)).body).toEqual({
      nom: { transformation: 'text_plain_substring', options: '0,2' },
    });
  });

  it('normalisation : vérifie une dépendance puis décompose la table', async () => {
    const check = await api.post(`${D}/tables/client/normalize`, {
      action: 'check',
      determinant: ['cp'],
      dependents: ['ville'],
    });
    expect(check.body).toMatchObject({ holds: false, violations: 1 }); // 69000 → Lyon et Paris
    await api.post('/srv/lite/sql', {
      sql: "UPDATE client SET ville = 'Lyon' WHERE cp = '69000'",
      db: 'main',
    });
    expect(
      (
        await api.post(`${D}/tables/client/normalize`, {
          action: 'check',
          determinant: ['cp'],
          dependents: ['ville'],
        })
      ).body.holds,
    ).toBe(true);
    const dec = await api.post(`${D}/tables/client/normalize`, {
      action: 'decompose',
      newTable: 'code_postal',
      determinant: ['cp'],
      dependents: ['ville'],
    });
    expect(dec.status).toBe(200);
    const rows = await api.post('/srv/lite/sql', {
      sql: 'SELECT cp, ville FROM code_postal ORDER BY cp',
      db: 'main',
    });
    expect(rows.body.results[0].rows).toEqual([
      ['06000', 'Nice'],
      ['69000', 'Lyon'],
    ]);
    const cols = await api.get('/srv/lite/db/main/tables/client/columns');
    expect(cols.body.columns.map((c: { name: string }) => c.name)).toEqual(['id', 'nom', 'cp']);
  });

  it('assistant de configuration (configuration par défaut)', async () => {
    const s = await api.get('/setup');
    expect(s.body).toMatchObject({ allowed: true, defaultConfig: true });
    const p = await api.post('/setup/preview', {
      config: {
        listen: { host: '0.0.0.0', port: 8080 },
        Servers: [{ engine: 'mysql', host: 'db', auth_type: 'cookie' }],
      },
    });
    const parsed = JSON.parse(p.body.text);
    expect(parsed.blowfishSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed.Servers[0]).toEqual({ engine: 'mysql', host: 'db', auth_type: 'cookie' });
    const bad = await api.post('/setup/preview', { config: { listen: { port: 'x' } } });
    expect(bad.status).toBe(400);
  });
});
