import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ColumnDef } from '@jsmydata/shared';
import { postgresDialect } from '@jsmydata/sql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApp, server } from './helpers.js';

const url = process.env.JSMYDATA_TEST_PG;
const col = (over: Partial<ColumnDef>): ColumnDef => ({
  name: 'c',
  type: 'text',
  nullable: true,
  default: { kind: 'none' },
  ...over,
});

describe.skipIf(!url)('Lot 2 — structure (PostgreSQL)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  const u = url ? new URL(url) : null;
  const db = 'jsmydata_lot2';
  const params = () => ({
    host: u!.hostname,
    port: Number(u!.port || 5432),
    user: decodeURIComponent(u!.username),
    password: decodeURIComponent(u!.password),
  });
  const T = `/srv/pg/db/${db}/tables`;

  beforeAll(async () => {
    const admin = await postgresDialect.connect(params());
    for (const d of [db, `${db}_copie`, `${db}_renomme`]) await admin.query(`DROP DATABASE IF EXISTS ${d}`);
    await admin.close();
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-pg2-'));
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
    rmSync(dir, { recursive: true, force: true });
  });

  it('bases et schémas', async () => {
    expect((await api.post('/srv/pg/databases', { name: db })).body.sql).toEqual([`CREATE DATABASE "${db}"`]);
    expect((await api.post(`/srv/pg/db/${db}/schemas`, { name: 'ventes' })).body.sql).toEqual([
      'CREATE SCHEMA "ventes"',
    ]);
    const schemas = (await api.get(`/srv/pg/db/${db}/schemas`)).body.schemas.map(
      (s: { name: string }) => s.name,
    );
    expect(schemas).toContain('ventes');
    expect((await api.get('/srv/pg/collations')).body.collations.length).toBeGreaterThan(1);
  });

  it('tables, colonnes (modifications ciblées), index GIN, clé étrangère', async () => {
    await api.post(`${T}?schema=ventes`, {
      name: 'categorie',
      columns: [
        col({ name: 'id', type: 'integer', nullable: false, autoIncrement: true }),
        col({ name: 'nom', nullable: false }),
      ],
      indexes: [{ kind: 'PRIMARY', columns: ['id'] }],
    });
    const res = await api.post(`${T}?schema=ventes`, {
      name: 'produit',
      columns: [
        col({ name: 'id', type: 'integer', nullable: false, identity: 'always' }),
        col({ name: 'nom', type: 'character varying', length: '50', nullable: false }),
        col({ name: 'tags', type: 'text[]' }),
        col({ name: 'cat_id', type: 'integer' }),
      ],
      indexes: [{ kind: 'PRIMARY', columns: ['id'] }],
      comment: 'Catalogue',
    });
    expect(res.status).toBe(200);
    const ch = await api.patch(`${T}/produit/columns?schema=ventes`, {
      changes: [
        {
          oldName: 'nom',
          def: col({
            name: 'libelle',
            type: 'character varying',
            length: '120',
            nullable: false,
            default: { kind: 'value', value: 'sans nom' },
            comment: 'Libellé',
          }),
        },
      ],
    });
    expect(ch.body.sql).toEqual([
      'ALTER TABLE "ventes"."produit" RENAME COLUMN "nom" TO "libelle"',
      'ALTER TABLE "ventes"."produit" ALTER COLUMN "libelle" TYPE character varying(120) USING "libelle"::character varying(120)',
      `ALTER TABLE "ventes"."produit" ALTER COLUMN "libelle" SET DEFAULT 'sans nom'`,
      `COMMENT ON COLUMN "ventes"."produit"."libelle" IS 'Libellé'`,
    ]);
    const gin = await api.post(`${T}/produit/indexes?schema=ventes`, {
      kind: 'INDEX',
      name: 'produit_tags',
      columns: [{ name: 'tags' }],
      method: 'gin',
    });
    expect(gin.status).toBe(200);
    const fk = await api.post(`${T}/produit/foreign-keys?schema=ventes`, {
      name: 'produit_cat',
      columns: ['cat_id'],
      refTable: 'categorie',
      refColumns: ['id'],
      onDelete: 'CASCADE',
    });
    expect(fk.status).toBe(200);
    const s = (await api.get(`${T}/produit/structure?schema=ventes`)).body;
    expect(s.detail).toMatchObject({ comment: 'Catalogue', kind: 'table' });
    expect(s.columns.find((c: { name: string }) => c.name === 'libelle')).toMatchObject({
      type: 'character varying(120)',
      comment: 'Libellé',
    });
    expect(s.indexes.map((i: { name: string; method: string }) => `${i.name}:${i.method}`)).toEqual([
      'produit_pkey:btree',
      'produit_tags:gin',
    ]);
    expect(s.foreignKeys[0]).toMatchObject({
      name: 'produit_cat',
      refTable: 'categorie',
      onDelete: 'CASCADE',
    });
    const pk = s.indexes[0];
    expect(pk.constraint).toBe(true);
  });

  it('opérations : déplacer de schéma, copier, maintenance, vue matérialisée', async () => {
    await api.post('/srv/pg/sql', {
      sql: "INSERT INTO ventes.categorie (nom) VALUES ('a'); INSERT INTO ventes.produit (libelle, cat_id) VALUES ('x', 1)",
      db,
    });
    const copy = await api.post(`${T}/produit/operations?schema=ventes`, {
      action: 'copy',
      table: 'produit_bis',
      mode: 'both',
    });
    expect(copy.status).toBe(200);
    const mv = await api.post(`/srv/pg/db/${db}/views?schema=ventes`, {
      name: 'mv',
      select: 'SELECT count(*) AS n FROM produit_bis',
      materialized: true,
    });
    expect(mv.status).toBe(200);
    const refresh = await api.post(`${T}/mv/operations?schema=ventes`, { action: 'refresh' });
    expect(refresh.body.sql).toEqual(['REFRESH MATERIALIZED VIEW "ventes"."mv"']);
    const move = await api.post(`${T}/produit_bis/operations?schema=ventes`, {
      action: 'rename',
      table: 'produit_archive',
      schema: 'public',
      preview: true,
    });
    expect(move.body).toEqual({
      executed: false,
      sql: [
        'ALTER TABLE "ventes"."produit_bis" RENAME TO "produit_archive"',
        'ALTER TABLE "ventes"."produit_archive" SET SCHEMA "public"',
      ],
    });
    const vac = await api.post(`${T}/bulk?schema=ventes`, {
      action: 'VACUUM',
      tables: ['produit', 'categorie'],
    });
    expect(vac.body.executed).toBe(true);
    const drop = await api.post(`${T}/bulk?schema=ventes`, { action: 'drop', tables: ['mv', 'produit_bis'] });
    expect(drop.body.sql).toEqual([
      'DROP MATERIALIZED VIEW "ventes"."mv"',
      'DROP TABLE "ventes"."produit_bis"',
    ]);
  });

  it('opérations de base : commentaire, copie par modèle, renommage, suppression', async () => {
    expect(
      (await api.post(`/srv/pg/db/${db}/operations`, { action: 'comment', comment: 'Lot 2' })).status,
    ).toBe(200);
    const copy = await api.post(`/srv/pg/db/${db}/operations`, {
      action: 'copy',
      name: `${db}_copie`,
      mode: 'both',
    });
    expect(copy.body.sql).toEqual([`CREATE DATABASE "${db}_copie" TEMPLATE "${db}"`]);
    const ren = await api.post(`/srv/pg/db/${db}_copie/operations`, {
      action: 'rename',
      name: `${db}_renomme`,
    });
    expect(ren.status).toBe(200);
    const names = (await api.get('/srv/pg/databases')).body.databases.map((d: { name: string }) => d.name);
    expect(names).toEqual(expect.arrayContaining([db, `${db}_renomme`]));
    const del = await api.del('/srv/pg/databases', { names: [`${db}_renomme`, db] });
    expect(del.status).toBe(200);
    const after = (await api.get('/srv/pg/databases')).body.databases.map((d: { name: string }) => d.name);
    expect(after).not.toContain(db);
  });
});
