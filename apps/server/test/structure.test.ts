import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { ColumnDef } from '@jsmydata/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApp, server } from './helpers.js';

const col = (over: Partial<ColumnDef>): ColumnDef => ({
  name: 'c',
  type: 'TEXT',
  nullable: true,
  default: { kind: 'none' },
  ...over,
});

describe('Lot 2 — structure (SQLite)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  const T = '/srv/lite/db/main/tables';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-struct-'));
    new Database(join(dir, 'app.sqlite')).close();
    ctx = makeApp(dir, [server({ id: 'lite', engine: 'sqlite' })]);
    api = await login(ctx.app, { server: 'lite', file: 'app.sqlite' });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  it('crée une table (aperçu puis exécution)', async () => {
    const body = {
      name: 'categorie',
      columns: [
        col({ name: 'id', type: 'INTEGER', nullable: false, autoIncrement: true }),
        col({ name: 'nom', nullable: false }),
      ],
      indexes: [
        { kind: 'PRIMARY', columns: ['id'] },
        { kind: 'UNIQUE', columns: ['nom'] },
      ],
    };
    const prev = await api.post(T, { ...body, preview: true });
    expect(prev.body).toEqual({
      executed: false,
      sql: [
        'CREATE TABLE "main"."categorie" (\n  "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,\n  "nom" TEXT NOT NULL,\n  UNIQUE ("nom")\n)',
      ],
    });
    expect((await api.get('/srv/lite/db/main/tables')).body.tables).toEqual([]);
    const res = await api.post(T, body);
    expect(res.body.executed).toBe(true);
    const res2 = await api.post(T, {
      name: 'produit',
      columns: [
        col({ name: 'id', type: 'INTEGER', nullable: false }),
        col({ name: 'ref', type: 'TEXT', nullable: false }),
        col({ name: 'prix', type: 'REAL', default: { kind: 'value', value: '0' } }),
        col({ name: 'cat_id', type: 'INTEGER' }),
      ],
      indexes: [
        { kind: 'PRIMARY', columns: ['id'] },
        { kind: 'INDEX', columns: ['ref'] },
      ],
    });
    expect(res2.status).toBe(200);
    await api.post('/srv/lite/sql', {
      sql: "INSERT INTO categorie (nom) VALUES ('livres'); INSERT INTO produit (ref, prix, cat_id) VALUES ('A1', 10, 1), ('B2', 20, NULL)",
    });
  });

  it('renvoie la structure complète d’une table', async () => {
    const res = await api.get(`${T}/produit/structure`);
    expect(res.status).toBe(200);
    expect(res.body.detail).toMatchObject({ name: 'produit', kind: 'table', rows: 2 });
    expect(res.body.columns.map((c: { name: string }) => c.name)).toEqual(['id', 'ref', 'prix', 'cat_id']);
    expect(res.body.indexes.map((i: { kind: string }) => i.kind)).toEqual(['PRIMARY', 'INDEX']);
  });

  it('ajoute et renomme une colonne sans reconstruction', async () => {
    const add = await api.post(`${T}/produit/columns`, { columns: [col({ name: 'note' })] });
    expect(add.body.sql).toEqual(['ALTER TABLE "main"."produit" ADD COLUMN "note" TEXT']);
    const ren = await api.patch(`${T}/produit/columns`, {
      changes: [{ oldName: 'note', def: col({ name: 'remarque' }) }],
    });
    expect(ren.body.sql).toEqual(['ALTER TABLE "main"."produit" RENAME COLUMN "note" TO "remarque"']);
  });

  it('modifie un type et ajoute une clé étrangère par reconstruction, données et index conservés', async () => {
    const ch = await api.patch(`${T}/produit/columns`, {
      changes: [
        {
          oldName: 'prix',
          def: col({
            name: 'prix',
            type: 'NUMERIC',
            nullable: false,
            default: { kind: 'value', value: '1' },
          }),
        },
      ],
    });
    expect(ch.status).toBe(200);
    expect(ch.body.sql[0]).toBe('PRAGMA foreign_keys = OFF');
    expect(ch.body.sql).toContain('ALTER TABLE "main"."jmd_new_produit" RENAME TO "produit"');
    const fk = await api.post(`${T}/produit/foreign-keys`, {
      columns: ['cat_id'],
      refTable: 'categorie',
      refColumns: ['id'],
      onDelete: 'SET NULL',
    });
    expect(fk.status).toBe(200);
    const s = await api.get(`${T}/produit/structure`);
    expect(s.body.columns.find((c: { name: string }) => c.name === 'prix')).toMatchObject({
      type: 'NUMERIC',
      nullable: false,
      defaultSql: "'1'",
    });
    expect(s.body.foreignKeys).toEqual([
      {
        name: 'fk_0',
        columns: ['cat_id'],
        refTable: 'categorie',
        refColumns: ['id'],
        onDelete: 'SET NULL',
        onUpdate: 'NO ACTION',
      },
    ]);
    expect(s.body.indexes.find((i: { kind: string }) => i.kind === 'INDEX')).toBeTruthy();
    const rows = await api.post('/srv/lite/sql', {
      sql: 'SELECT ref, prix, cat_id FROM produit ORDER BY id',
    });
    expect(rows.body.results[0].rows).toEqual([
      ['A1', 10, 1],
      ['B2', 20, null],
    ]);
  });

  it('reconstruit une table référencée par une vue et un déclencheur', async () => {
    await api.post('/srv/lite/sql', {
      sql: "CREATE TABLE note (id INTEGER PRIMARY KEY, txt TEXT); INSERT INTO note (txt) VALUES ('a'); CREATE VIEW v_note AS SELECT txt FROM note; CREATE TRIGGER tr_note AFTER INSERT ON note BEGIN UPDATE note SET txt = upper(txt) WHERE id = new.id; END",
    });
    const ch = await api.patch(`${T}/note/columns`, {
      changes: [{ oldName: 'txt', def: col({ name: 'txt', type: 'BLOB' }) }],
    });
    expect(ch.status).toBe(200);
    expect(ch.body.sql).toContain('PRAGMA legacy_alter_table = ON');
    const r = await api.post('/srv/lite/sql', {
      sql: "INSERT INTO note (txt) VALUES ('b'); SELECT txt FROM v_note ORDER BY txt",
    });
    expect(r.body.results.at(-1).rows).toEqual([['B'], ['a']]);
    await api.post('/srv/lite/sql', { sql: 'DROP VIEW v_note; DROP TABLE note' });
  });

  it('refuse une reconstruction qui violerait une clé étrangère, sans rien modifier', async () => {
    await api.post('/srv/lite/sql', {
      sql: "PRAGMA foreign_keys = OFF; UPDATE produit SET cat_id = 99 WHERE ref = 'B2'; PRAGMA foreign_keys = ON",
    });
    const res = await api.patch(`${T}/produit/columns`, {
      changes: [{ oldName: 'ref', def: col({ name: 'ref', type: 'TEXT', nullable: true }) }],
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('FK_VIOLATION');
    const s = await api.get(`${T}/produit/structure`);
    expect(s.body.columns.find((c: { name: string }) => c.name === 'ref').nullable).toBe(false);
    await api.post('/srv/lite/sql', { sql: "UPDATE produit SET cat_id = NULL WHERE ref = 'B2'" });
  });

  it('index : création, suppression ; clé étrangère : suppression', async () => {
    const add = await api.post(`${T}/produit/indexes`, {
      kind: 'UNIQUE',
      name: 'produit_ref_u',
      columns: [{ name: 'ref' }],
    });
    expect(add.body.sql).toEqual(['CREATE UNIQUE INDEX "main"."produit_ref_u" ON "produit" ("ref")']);
    const del = await api.del(`${T}/produit/indexes`, { name: 'produit_ref_u' });
    expect(del.body.sql).toEqual(['DROP INDEX "main"."produit_ref_u"']);
    const dfk = await api.del(`${T}/produit/foreign-keys`, { name: 'fk_0' });
    expect(dfk.status).toBe(200);
    expect((await api.get(`${T}/produit/structure`)).body.foreignKeys).toEqual([]);
  });

  it('opérations : copie, renommage, maintenance, vider, vue, actions groupées', async () => {
    const copy = await api.post(`${T}/produit/operations`, {
      action: 'copy',
      table: 'produit_copie',
      mode: 'both',
    });
    expect(copy.status).toBe(200);
    expect(
      (await api.post('/srv/lite/sql', { sql: 'SELECT COUNT(*) FROM produit_copie' })).body.results[0].rows,
    ).toEqual([[2]]);
    const ren = await api.post(`${T}/produit_copie/operations`, { action: 'rename', table: 'archive' });
    expect(ren.body.sql).toEqual(['ALTER TABLE "main"."produit_copie" RENAME TO "archive"']);
    const integ = await api.post(`${T}/archive/operations`, { action: 'maintenance', op: 'INTEGRITY' });
    expect(integ.body.reports[0].rows).toEqual([['ok']]);
    const view = await api.post('/srv/lite/db/main/views', {
      name: 'v_chers',
      select: 'SELECT ref FROM produit WHERE prix > 15',
    });
    expect(view.status).toBe(200);
    const create = await api.post(`${T}/bulk`, { action: 'showCreate', tables: ['v_chers'] });
    expect(create.body.sql[0]).toContain('CREATE VIEW "v_chers" AS SELECT ref FROM produit WHERE prix > 15');
    const trunc = await api.post(`${T}/bulk`, { action: 'truncate', tables: ['archive'] });
    expect(trunc.body.sql).toEqual(['DELETE FROM "main"."archive"']);
    const drop = await api.post(`${T}/bulk`, { action: 'drop', tables: ['archive', 'v_chers'] });
    expect(drop.body.sql).toEqual(['DROP TABLE "main"."archive"', 'DROP VIEW "main"."v_chers"']);
    const names = (await api.get('/srv/lite/db/main/tables')).body.tables.map(
      (t: { name: string }) => t.name,
    );
    expect(names).toEqual(['categorie', 'produit']);
  });

  it('erreur SQL : l’instruction fautive est renvoyée', async () => {
    const res = await api.post(`${T}/produit/columns`, { columns: [col({ name: 'ref' })] });
    expect(res.status).toBe(400);
    expect(res.body.sql).toBe('ALTER TABLE "main"."produit" ADD COLUMN "ref" TEXT');
    expect(res.body.message).toMatch(/duplicate column/);
  });

  it('refuse les entrées invalides avant toute exécution', async () => {
    const bad = await api.post(`${T}/produit/columns`, {
      columns: [col({ name: 'x', type: 'TEXT); DROP TABLE produit; --' })],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('DDL');
    expect(
      (await api.get('/srv/lite/db/main/tables')).body.tables.map((t: { name: string }) => t.name),
    ).toContain('produit');
  });
});
