import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import type { JobStatus } from '@jsmydata/shared';
import { zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { binary } from './export.test.js';
import { login, makeApp, server } from './helpers.js';

describe('Lot 3 — import (SQLite)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let src: Awaited<ReturnType<typeof login>>;
  let n = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-import-'));
    const db = new Database(join(dir, 'source.sqlite'));
    db.exec(`
      CREATE TABLE client (id INTEGER PRIMARY KEY AUTOINCREMENT, nom TEXT NOT NULL, solde NUMERIC, avatar BLOB, cree TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE commande (id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL REFERENCES client(id), total REAL, note TEXT);
      CREATE INDEX commande_client ON commande (client_id);
      CREATE VIEW v_totaux AS SELECT client_id, sum(total) AS total FROM commande GROUP BY client_id;
      INSERT INTO client (nom, solde, avatar, cree) VALUES ('Ana', 10.25, X'DEADBEEF', '2026-01-02 03:04:05'), ('Bo ''le grand''', -3, NULL, '2026-02-03 00:00:00');
      INSERT INTO commande VALUES (1, 1, 99.9, 'première; avec point-virgule'), (2, 2, 0.5, NULL), (3, 1, 12, 'multi
ligne');
    `);
    db.close();
    ctx = makeApp(dir, [server({ id: 'lite', engine: 'sqlite' })], { UploadDir: join(dir, 'uploads') });
    src = await login(ctx.app, { server: 'lite', file: 'source.sqlite' });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Nouvelle base vide et session connectée à celle-ci. */
  const fresh = async () => {
    const file = `cible${++n}.sqlite`;
    new Database(join(dir, file)).close();
    return { file, api: await login(ctx.app, { server: 'lite', file }) };
  };

  const exportBytes = async (body: Record<string, unknown>) => {
    const res = await src.post('/srv/lite/export', { scope: 'database', db: 'main', ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (await src.agent.get(res.body.url).buffer(true).parse(binary)).body as Buffer;
  };

  const upload = async (
    api: Awaited<ReturnType<typeof login>>,
    data: Buffer | string,
    name: string,
    options: Record<string, unknown>,
  ) => {
    const res = await api.agent
      .post('/api/v1/srv/lite/import')
      .set('x-csrf-token', api.csrf)
      .field('options', JSON.stringify({ scope: 'database', db: 'main', ...options }))
      .attach('file', Buffer.isBuffer(data) ? data : Buffer.from(data), name);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    return wait(api, res.body.id);
  };

  const wait = async (api: Awaited<ReturnType<typeof login>>, id: string): Promise<JobStatus> => {
    for (let i = 0; i < 200; i++) {
      const s = (await api.get(`/srv/lite/jobs/${id}`)).body as JobStatus;
      if (s.state !== 'running') return s;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('import trop long');
  };

  const dump = (file: string, sql: string) => {
    const db = new Database(join(dir, file), { readonly: true });
    try {
      return db.prepare(sql).raw(true).all();
    } finally {
      db.close();
    }
  };

  it('aller-retour SQL sans perte (tables, index, vue, BLOB, point-virgule dans les chaînes)', async () => {
    const sql = await exportBytes({ format: 'sql' });
    const { file, api } = await fresh();
    const job = await upload(api, sql, 'source.sql', { format: 'sql' });
    expect(job.state, JSON.stringify(job.error)).toBe('done');
    expect(job.rows).toBe(5);
    for (const q of [
      'SELECT * FROM client ORDER BY id',
      'SELECT * FROM commande ORDER BY id',
      'SELECT * FROM v_totaux ORDER BY 1',
    ]) {
      expect(dump(file, q)).toEqual(dump('source.sqlite', q));
    }
    expect(
      dump(file, "SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'commande_client'"),
    ).toHaveLength(1);
  });

  it('fichiers compressés gzip et zip, fichier du dossier serveur', async () => {
    const sql = await exportBytes({ format: 'sql' });
    const a = await fresh();
    expect((await upload(a.api, gzipSync(sql), 'dump.sql.gz', { format: 'sql' })).state).toBe('done');
    expect(dump(a.file, 'SELECT count(*) FROM commande')).toEqual([[3]]);
    const b = await fresh();
    expect(
      (
        await upload(b.api, Buffer.from(zipSync({ 'dump.sql': new Uint8Array(sql) })), 'dump.zip', {
          format: 'sql',
        })
      ).state,
    ).toBe('done');
    expect(dump(b.file, 'SELECT count(*) FROM client')).toEqual([[2]]);
    const c = await fresh();
    rmSync(join(dir, 'uploads'), { recursive: true, force: true });
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'uploads'));
    writeFileSync(join(dir, 'uploads', 'serveur.sql'), sql);
    expect((await c.api.get('/srv/lite/transfer/info')).body.uploadFiles).toEqual(['serveur.sql']);
    const res = await c.api.post('/srv/lite/import', {
      scope: 'database',
      db: 'main',
      format: 'sql',
      serverFile: 'serveur.sql',
    });
    expect((await wait(c.api, res.body.id)).state).toBe('done');
    expect(
      (
        await c.api.post('/srv/lite/import', {
          scope: 'database',
          db: 'main',
          format: 'sql',
          serverFile: '../source.sqlite',
        })
      ).status,
    ).toBe(403);
  });

  it('erreur : instruction fautive et position, puis reprise en ignorant les requêtes déjà passées', async () => {
    const { file, api } = await fresh();
    const script =
      'CREATE TABLE t (a INTEGER);\nINSERT INTO t VALUES (1);\nINSERT INTO nulle_part VALUES (2);\nINSERT INTO t VALUES (3);\n';
    const failed = await upload(api, script, 'a.sql', { format: 'sql' });
    expect(failed.state).toBe('error');
    expect(failed.error).toMatchObject({ position: 2, sql: 'INSERT INTO nulle_part VALUES (2)' });
    const fixed = script.replace('nulle_part', 't');
    const resumed = await upload(api, fixed, 'a.sql', { format: 'sql', skip: 2 });
    expect(resumed.state).toBe('done');
    expect(dump(file, 'SELECT a FROM t ORDER BY a')).toEqual([[1], [2], [3]]);
  });

  it('CSV : création de table avec détection des types, puis import dans une table existante', async () => {
    const { file, api } = await fresh();
    const csv =
      'code;libellé;prix;qte\n"A1";"Pomme; rouge";1.50;3\n"B2";"Poire ""Williams""\nsur deux lignes";12.25;\n';
    const job = await upload(api, csv, 'produits.csv', {
      format: 'csv',
      options: { separator: ';', firstRowHeaders: true },
    });
    expect(job.state, JSON.stringify(job.error)).toBe('done');
    expect(job.created).toEqual(['produits']);
    expect(dump(file, "SELECT name, type FROM pragma_table_info('produits')")).toEqual([
      ['code', 'TEXT'],
      ['libellé', 'TEXT'],
      ['prix', 'NUMERIC'],
      ['qte', 'INTEGER'],
    ]);
    expect(dump(file, 'SELECT * FROM produits')).toEqual([
      ['A1', 'Pomme; rouge', 1.5, 3],
      ['B2', 'Poire "Williams"\nsur deux lignes', 12.25, null],
    ]);
    // Niveau table : colonnes choisies, remplacement sur clé.
    const db = new Database(join(dir, file));
    db.exec('CREATE TABLE stock (code TEXT PRIMARY KEY, qte INTEGER)');
    db.exec("INSERT INTO stock VALUES ('A1', 0)");
    db.close();
    const t = await upload(api, 'A1,7\nC3,1\n', 'stock.csv', {
      scope: 'table',
      table: 'stock',
      format: 'csv',
      options: { replace: true, columns: 'code, qte' },
    });
    expect(t.state, JSON.stringify(t.error)).toBe('done');
    expect(dump(file, 'SELECT * FROM stock ORDER BY code')).toEqual([
      ['A1', 7],
      ['C3', 1],
    ]);
  });

  it('jeu de caractères du fichier (ISO-8859-1)', async () => {
    const { file, api } = await fresh();
    const latin1 = Buffer.from('nom\nÉlodie\nFrançois\n', 'latin1');
    const job = await upload(api, latin1, 'noms.csv', {
      format: 'csv',
      charset: 'iso-8859-1',
      options: { firstRowHeaders: true },
    });
    expect(job.state).toBe('done');
    expect(dump(file, 'SELECT nom FROM noms')).toEqual([['Élodie'], ['François']]);
  });

  it('aller-retour ODS, XML et MediaWiki', async () => {
    for (const format of ['ods', 'xml', 'mediawiki'] as const) {
      const data = await exportBytes({
        format,
        tables: [{ name: 'commande', structure: format === 'xml', data: true }],
      });
      const { file, api } = await fresh();
      const job = await upload(api, data, `commande.${format}`, {
        format,
        disableForeignKeys: true,
        options: format === 'ods' ? { firstRowHeaders: true } : {},
      });
      expect(job.state, `${format} ${JSON.stringify(job.error)}`).toBe('done');
      const rows = dump(file, 'SELECT id, client_id, total, note FROM commande ORDER BY id');
      expect(
        rows.map((r) => (r as unknown[]).slice(0, 3)),
        format,
      ).toEqual([
        [1, 1, 99.9],
        [2, 2, 0.5],
        [3, 1, 12],
      ]);
      expect((rows[2] as unknown[])[3], format).toBe('multi\nligne');
    }
  });

  it('refuse un format hors de son niveau et une tâche d’une autre session', async () => {
    const { api } = await fresh();
    const res = await api.agent
      .post('/api/v1/srv/lite/import')
      .set('x-csrf-token', api.csrf)
      .field('options', JSON.stringify({ scope: 'server', format: 'csv' }))
      .attach('file', Buffer.from('a\n'), 'a.csv');
    expect(res.status).toBe(400);
    const ok = await api.agent
      .post('/api/v1/srv/lite/import')
      .set('x-csrf-token', api.csrf)
      .field('options', JSON.stringify({ scope: 'database', db: 'main', format: 'sql' }))
      .attach('file', Buffer.from('SELECT 1;'), 'a.sql');
    expect((await src.get(`/srv/lite/jobs/${ok.body.id}`)).status).toBe(404);
  });
});
