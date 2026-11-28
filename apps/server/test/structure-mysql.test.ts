import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ColumnDef } from '@jsmydata/shared';
import { mysqlDialect } from '@jsmydata/sql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApp, server } from './helpers.js';

const url = process.env.JSMYDATA_TEST_MYSQL;
const col = (over: Partial<ColumnDef>): ColumnDef => ({
  name: 'c',
  type: 'VARCHAR',
  length: '50',
  nullable: true,
  default: { kind: 'none' },
  ...over,
});

describe.skipIf(!url)('Lot 2 — structure (MySQL / MariaDB)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  const u = url ? new URL(url) : null;
  const db = 'jsmydata_lot2';
  const T = `/srv/my/db/${db}/tables`;
  const params = () => ({
    host: u!.hostname,
    port: Number(u!.port || 3306),
    user: decodeURIComponent(u!.username),
    password: decodeURIComponent(u!.password),
  });

  beforeAll(async () => {
    const admin = await mysqlDialect.connect(params());
    for (const d of [db, `${db}_copie`, `${db}_renomme`])
      await admin.query(`DROP DATABASE IF EXISTS \`${d}\``);
    await admin.close();
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-my2-'));
    ctx = makeApp(dir, [
      server({ id: 'my', engine: 'mysql', host: u!.hostname, port: Number(u!.port || 3306) }),
    ]);
    api = await login(ctx.app, { server: 'my', user: params().user, password: params().password });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  it('crée une base avec interclassement et des tables', async () => {
    const res = await api.post('/srv/my/databases', { name: db, collation: 'utf8mb4_unicode_ci' });
    expect(res.body.sql).toEqual([
      `CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    ]);
    expect((await api.get('/srv/my/collations')).body.collations.length).toBeGreaterThan(10);
    await api.post(T, {
      name: 'categorie',
      columns: [
        col({
          name: 'id',
          type: 'INT',
          length: undefined,
          unsigned: true,
          nullable: false,
          autoIncrement: true,
        }),
        col({ name: 'nom', nullable: false }),
      ],
      indexes: [{ kind: 'PRIMARY', columns: ['id'] }],
      engine: 'InnoDB',
    });
    const res2 = await api.post(T, {
      name: 'produit',
      columns: [
        col({
          name: 'id',
          type: 'INT',
          length: undefined,
          unsigned: true,
          nullable: false,
          autoIncrement: true,
        }),
        col({ name: 'nom', nullable: false, default: { kind: 'value', value: "l'objet" } }),
        col({ name: 'prix', type: 'DECIMAL', length: '8,2' }),
        col({ name: 'cat_id', type: 'INT', length: undefined, unsigned: true }),
        col({
          name: 'maj',
          type: 'TIMESTAMP',
          length: undefined,
          nullable: false,
          default: { kind: 'current_timestamp' },
          onUpdateCurrentTimestamp: true,
        }),
      ],
      indexes: [
        { kind: 'PRIMARY', columns: ['id'] },
        { kind: 'INDEX', columns: ['nom'] },
      ],
      comment: 'Catalogue',
    });
    expect(res2.status).toBe(200);
  });

  it('colonnes : modifier, déplacer, ajouter en position, relire sans perte', async () => {
    const s0 = (await api.get(`${T}/produit/structure`)).body;
    const nom = s0.columns.find((c: { name: string }) => c.name === 'nom');
    expect(nom.defaultSql).toMatch(/^'l(\\'|'')objet'$/);
    expect(s0.columns.find((c: { name: string }) => c.name === 'maj')).toMatchObject({
      onUpdateCurrentTimestamp: true,
    });
    const ch = await api.patch(`${T}/produit/columns`, {
      changes: [
        {
          oldName: 'prix',
          def: col({
            name: 'prix_ttc',
            type: 'DECIMAL',
            length: '10,2',
            nullable: false,
            default: { kind: 'value', value: '0' },
            comment: 'TTC',
          }),
        },
      ],
    });
    expect(ch.status).toBe(200);
    const add = await api.post(`${T}/produit/columns`, {
      columns: [col({ name: 'ref' })],
      position: { after: 'id' },
    });
    expect(add.body.sql[0]).toContain('AFTER `id`');
    const order = await api.post(`${T}/produit/columns/order`, {
      order: ['id', 'nom', 'ref', 'prix_ttc', 'cat_id', 'maj'],
    });
    expect(order.status).toBe(200);
    const s1 = (await api.get(`${T}/produit/structure`)).body;
    expect(s1.columns.map((c: { name: string }) => c.name)).toEqual([
      'id',
      'nom',
      'ref',
      'prix_ttc',
      'cat_id',
      'maj',
    ]);
    expect(s1.columns.find((c: { name: string }) => c.name === 'prix_ttc')).toMatchObject({
      comment: 'TTC',
      nullable: false,
    });
  });

  it('index, clé étrangère, options, opérations', async () => {
    expect(
      (
        await api.post(`${T}/produit/indexes`, {
          kind: 'UNIQUE',
          name: 'u_ref',
          columns: [{ name: 'ref', length: 10 }],
        })
      ).status,
    ).toBe(200);
    expect((await api.patch(`${T}/produit/indexes`, { name: 'u_ref', newName: 'unique_ref' })).status).toBe(
      200,
    );
    const fk = await api.post(`${T}/produit/foreign-keys`, {
      name: 'fk_cat',
      columns: ['cat_id'],
      refTable: 'categorie',
      refColumns: ['id'],
      onDelete: 'SET NULL',
    });
    expect(fk.status).toBe(200);
    const opt = await api.post(`${T}/produit/operations`, {
      action: 'options',
      comment: 'Produits',
      autoIncrement: 1000,
    });
    expect(opt.body.sql).toEqual([
      `ALTER TABLE \`${db}\`.\`produit\` COMMENT='Produits', AUTO_INCREMENT=1000`,
    ]);
    const s = (await api.get(`${T}/produit/structure`)).body;
    expect(s.indexes.map((i: { name: string }) => i.name)).toEqual(
      expect.arrayContaining(['PRIMARY', 'unique_ref']),
    );
    expect(s.foreignKeys[0]).toMatchObject({ name: 'fk_cat', onDelete: 'SET NULL' });
    expect(s.detail).toMatchObject({ comment: 'Produits', engine: 'InnoDB' });
    const check = await api.post(`${T}/bulk`, { action: 'CHECK', tables: ['produit', 'categorie'] });
    expect(check.body.reports).toHaveLength(2);
    expect((await api.del(`${T}/produit/foreign-keys`, { name: 'fk_cat' })).status).toBe(200);
    await api.post('/srv/my/sql', { sql: "INSERT INTO produit (nom, ref) VALUES ('a', 'r1')", db });
    const copy = await api.post(`${T}/produit/operations`, {
      action: 'copy',
      table: 'produit_copie',
      mode: 'both',
    });
    expect(copy.status).toBe(200);
    const view = await api.post(`/srv/my/db/${db}/views`, {
      name: 'v_noms',
      select: 'SELECT nom FROM produit',
      algorithm: 'MERGE',
    });
    expect(view.status).toBe(200);
  });

  it('base : copie, renommage (tables et vues), suppression', async () => {
    const copy = await api.post(`/srv/my/db/${db}/operations`, {
      action: 'copy',
      name: `${db}_copie`,
      mode: 'both',
    });
    expect(copy.status).toBe(200);
    const ren = await api.post(`/srv/my/db/${db}_copie/operations`, {
      action: 'rename',
      name: `${db}_renomme`,
    });
    expect(ren.status).toBe(200);
    const tables = (await api.get(`/srv/my/db/${db}_renomme/tables`)).body.tables.map(
      (t: { name: string; kind: string }) => `${t.name}:${t.kind}`,
    );
    expect(tables).toEqual(['categorie:table', 'produit:table', 'produit_copie:table', 'v_noms:view']);
    const rows = await api.post('/srv/my/sql', { sql: 'SELECT nom FROM v_noms', db: `${db}_renomme` });
    expect(rows.body.results[0].rows).toEqual([['a']]);
    const del = await api.del('/srv/my/databases', { names: [`${db}_renomme`, db] });
    expect(del.status).toBe(200);
  });
});
