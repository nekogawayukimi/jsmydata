import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { postgresDialect } from '@jsmydata/sql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApp, server } from './helpers.js';

const url = process.env.JSMYDATA_TEST_PG;

describe.skipIf(!url)('Lot 5 — fonctions, déclencheurs, partitions (PostgreSQL)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  const u = url ? new URL(url) : null;
  const db = 'jsmydata_lot5';
  const D = `/srv/pg/db/${db}`;
  const params = () => ({
    host: u!.hostname,
    port: Number(u!.port || 5432),
    user: decodeURIComponent(u!.username),
    password: decodeURIComponent(u!.password),
  });

  beforeAll(async () => {
    const admin = await postgresDialect.connect(params());
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${db}`);
    await admin.close();
    const c = await postgresDialect.connect({ ...params(), database: db });
    await c.query(`CREATE TABLE produit (id int PRIMARY KEY, prix numeric(8,2), maj int DEFAULT 0)`);
    await c.query(`INSERT INTO produit VALUES (1, 10, 0), (2, 25, 0)`);
    await c.query(`CREATE TABLE mesure (id int, annee int NOT NULL, v int) PARTITION BY RANGE (annee)`);
    await c.query(`CREATE TABLE client (id int PRIMARY KEY, nom text, ville text)`);
    await c.query(
      `CREATE TABLE commande (id int PRIMARY KEY, client_id int REFERENCES client(id), total numeric)`,
    );
    await c.close();
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-pg5-'));
    ctx = makeApp(dir, [
      server({
        id: 'pg',
        engine: 'postgres',
        host: u!.hostname,
        port: Number(u!.port || 5432),
        database: 'postgres',
      }),
    ]);
    api = await login(ctx.app, { server: 'pg', ...params() });
  });
  afterAll(async () => {
    await ctx?.manager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  it('crée une fonction, l’exécute, la modifie et la supprime', async () => {
    const form = {
      name: 'ttc',
      kind: 'FUNCTION',
      params: [{ mode: 'IN', name: 'ht', type: 'numeric' }],
      returns: 'numeric',
      body: 'SELECT ht * 1.2',
      language: 'sql',
      volatility: 'IMMUTABLE',
      comment: 'Prix TTC',
    };
    const prev = await api.post(`${D}/routines`, { form, preview: true });
    expect(prev.body.sql).toEqual([
      'CREATE OR REPLACE FUNCTION "public"."ttc"("ht" numeric)\nRETURNS numeric\nLANGUAGE sql\nIMMUTABLE\nSECURITY INVOKER\nAS $jmd$\nSELECT ht * 1.2\n$jmd$',
      `COMMENT ON FUNCTION "public"."ttc"("ht" numeric) IS 'Prix TTC'`,
    ]);
    expect((await api.post(`${D}/routines`, { form })).status).toBe(200);
    const list = await api.get(`${D}/routines`);
    expect(list.body).toMatchObject([
      {
        id: 'ttc(ht numeric)',
        name: 'ttc',
        kind: 'FUNCTION',
        returns: 'numeric',
        comment: 'Prix TTC',
        language: 'sql',
      },
    ]);
    const run = await api.post(`${D}/routines/execute`, {
      id: 'ttc(ht numeric)',
      kind: 'FUNCTION',
      values: { ht: '10' },
    });
    expect(Number(run.body.results[0].rows[0][0])).toBe(12);
    const detail = await api.get(
      `${D}/routines/detail?id=${encodeURIComponent('ttc(ht numeric)')}&kind=FUNCTION`,
    );
    expect(detail.body.form).toMatchObject({
      name: 'ttc',
      language: 'sql',
      volatility: 'IMMUTABLE',
      params: [{ mode: 'IN', name: 'ht', type: 'numeric' }],
    });
    // Changement de signature : DROP puis CREATE dans une transaction.
    const edit = await api.post(`${D}/routines`, {
      form: {
        ...detail.body.form,
        params: [
          { mode: 'IN', name: 'ht', type: 'numeric' },
          { mode: 'IN', name: 'taux', type: 'numeric' },
        ],
        body: 'SELECT ht * (1 + taux)',
      },
      replace: { id: 'ttc(ht numeric)', kind: 'FUNCTION' },
    });
    expect(edit.status).toBe(200);
    expect((await api.get(`${D}/routines`)).body.map((r: { id: string }) => r.id)).toEqual([
      'ttc(ht numeric, taux numeric)',
    ]);
    // Erreur pendant le remplacement : la transaction annule la suppression.
    const bad = await api.post(`${D}/routines`, {
      form: { ...detail.body.form, body: 'SELEC 1' },
      replace: { id: 'ttc(ht numeric, taux numeric)', kind: 'FUNCTION' },
    });
    expect(bad.status).toBe(400);
    expect((await api.get(`${D}/routines`)).body).toHaveLength(1);
    await api.post(`${D}/routines/drop`, {
      items: [{ id: 'ttc(ht numeric, taux numeric)', kind: 'FUNCTION' }],
    });
  });

  it('déclencheur avec fonction de déclencheur, désactivation', async () => {
    await api.post(`${D}/routines`, {
      form: {
        name: 'f_maj',
        kind: 'FUNCTION',
        params: [],
        returns: 'trigger',
        body: 'BEGIN NEW.maj := OLD.maj + 1; RETURN NEW; END;',
        language: 'plpgsql',
      },
    });
    const list0 = await api.get(`${D}/triggers`);
    expect(list0.body.functions).toContain('public.f_maj');
    const form = {
      name: 'trg_maj',
      table: 'produit',
      timing: 'BEFORE',
      events: ['UPDATE'],
      columns: ['prix'],
      forEach: 'ROW',
      when: 'OLD.prix IS DISTINCT FROM NEW.prix',
      body: 'public.f_maj',
    };
    const created = await api.post(`${D}/triggers`, { form });
    expect(created.body.sql).toEqual([
      'CREATE TRIGGER "trg_maj" BEFORE UPDATE OF "prix" ON "public"."produit"\nFOR EACH ROW\nWHEN (OLD.prix IS DISTINCT FROM NEW.prix)\nEXECUTE FUNCTION "public"."f_maj"()',
    ]);
    await api.post('/srv/pg/sql', { sql: 'UPDATE produit SET prix = 11 WHERE id = 1', db });
    expect(
      (await api.post('/srv/pg/sql', { sql: 'SELECT maj FROM produit WHERE id = 1', db })).body.results[0]
        .rows[0][0],
    ).toBe(1);
    const detail = await api.get(`${D}/triggers/detail?name=trg_maj`);
    expect(detail.body.form).toMatchObject({
      table: 'produit',
      timing: 'BEFORE',
      events: ['UPDATE'],
      columns: ['prix'],
      forEach: 'ROW',
      body: 'f_maj',
    });
    await api.post(`${D}/triggers/toggle`, { name: 'trg_maj', table: 'produit', enabled: false });
    expect((await api.get(`${D}/triggers?table=produit`)).body.triggers[0].enabled).toBe(false);
    await api.post(`${D}/triggers/drop`, { items: [{ name: 'trg_maj', table: 'produit' }] });
  });

  it('partitions déclaratives : création, liste, détachement', async () => {
    const T = `${D}/tables/mesure/partitions`;
    const add = await api.post(T, {
      action: 'ADD',
      form: {
        method: 'RANGE',
        expression: '',
        partitions: [
          { name: 'mesure_2024', values: 'FROM (2024) TO (2025)' },
          { name: 'mesure_def', values: 'DEFAULT' },
        ],
      },
    });
    expect(add.body.sql).toEqual([
      'CREATE TABLE "public"."mesure_2024" PARTITION OF "public"."mesure" FOR VALUES FROM (2024) TO (2025)',
      'CREATE TABLE "public"."mesure_def" PARTITION OF "public"."mesure" DEFAULT',
    ]);
    const list = await api.get(T);
    expect(list.body).toMatchObject({ partitioned: true, key: 'RANGE (annee)' });
    expect(
      list.body.parts.map((p: { name: string; description: string }) => [p.name, p.description]),
    ).toEqual([
      ['mesure_2024', 'FOR VALUES FROM (2024) TO (2025)'],
      ['mesure_def', 'DEFAULT'],
    ]);
    await api.post(T, { action: 'DETACH', partitions: ['mesure_def'] });
    expect((await api.get(T)).body.parts).toHaveLength(1);
    expect((await api.get(`${D}/tables/produit/partitions`)).body.partitioned).toBe(false);
  });

  it('requête par l’exemple et normalisation', async () => {
    await api.post('/srv/pg/sql', {
      sql: "INSERT INTO client VALUES (1,'Ana','Lyon'),(2,'Bo','Nice'); INSERT INTO commande VALUES (1,1,10),(2,1,5)",
      db,
    });
    const q = await api.post(`${D}/qbe/sql`, {
      spec: {
        columns: [
          { table: 'commande', column: 'total', show: true, aggregate: 'SUM', criteria: [] },
          { table: 'client', column: 'ville', show: true, criteria: ['Lyon'] },
        ],
      },
    });
    expect(q.body.sql).toBe(
      'SELECT SUM("commande"."total"), "client"."ville"\nFROM "public"."commande"\nLEFT JOIN "public"."client" ON "commande"."client_id" = "client"."id"\nWHERE "client"."ville" = \'Lyon\'\nGROUP BY "client"."ville"',
    );
    expect(Number((await api.post('/srv/pg/sql', { sql: q.body.sql, db })).body.results[0].rows[0][0])).toBe(
      15,
    );
    const dec = await api.post(`${D}/tables/client/normalize`, {
      action: 'decompose',
      newTable: 'ville',
      determinant: ['nom'],
      dependents: ['ville'],
      preview: true,
    });
    expect(dec.body.sql).toEqual([
      'CREATE TABLE "public"."ville" AS SELECT DISTINCT "nom", "ville" FROM "public"."client" WHERE "nom" IS NOT NULL',
      'ALTER TABLE "public"."ville" ADD PRIMARY KEY ("nom")',
      'ALTER TABLE "public"."client" DROP COLUMN "ville"',
      'ALTER TABLE "public"."client" ADD CONSTRAINT "fk_client_ville" FOREIGN KEY ("nom") REFERENCES "public"."ville" ("nom")',
    ]);
  });
});
