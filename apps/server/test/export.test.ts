import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { EXPORT_FORMAT_ORDER } from '@jsmydata/shared';
import { unzipSync, strFromU8 } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApp, server } from './helpers.js';

export const binary = (res: unknown, cb: (err: Error | null, body: Buffer) => void) => {
  const r = res as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  r.on('data', (c: Buffer) => chunks.push(c));
  r.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('Lot 3 — export (SQLite)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-export-'));
    const db = new Database(join(dir, 'app.sqlite'));
    db.exec(`
      CREATE TABLE auteur (id INTEGER PRIMARY KEY AUTOINCREMENT, nom TEXT NOT NULL, note REAL, photo BLOB, grand INTEGER);
      CREATE TABLE livre (id INTEGER PRIMARY KEY, auteur_id INTEGER REFERENCES auteur(id), titre TEXT, prix NUMERIC);
      CREATE INDEX livre_titre ON livre (titre);
      CREATE VIEW v_livres AS SELECT titre, nom FROM livre JOIN auteur ON auteur.id = livre.auteur_id;
      CREATE TRIGGER tr_livre AFTER INSERT ON livre BEGIN UPDATE livre SET titre = trim(titre) WHERE id = new.id; END;
      INSERT INTO auteur (nom, note, photo, grand) VALUES ('Zola', 4.5, X'00FF10', 9007199254740993), ('L''Été « Ünicode »', NULL, NULL, -1);
      INSERT INTO livre VALUES (1, 1, 'Germinal', 12.5), (2, 2, 'Ligne 1
ligne 2, "guillemets"', NULL);
    `);
    db.close();
    ctx = makeApp(dir, [server({ id: 'lite', engine: 'sqlite' })], { SaveDir: join(dir, 'save') });
    api = await login(ctx.app, { server: 'lite', file: 'app.sqlite' });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  const text = async (body: Record<string, unknown>) => {
    const res = await api.post('/srv/lite/export', {
      scope: 'database',
      db: 'main',
      ...body,
      output: { mode: 'text', ...(body.output as object) },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.text as string;
  };

  it('SQL : structure, données, index, déclencheurs, vues, valeurs exactes', async () => {
    const sql = await text({ format: 'sql' });
    expect(sql).toContain('-- Dump SQL JsMyData');
    expect(sql).toContain('PRAGMA foreign_keys = OFF;\nBEGIN TRANSACTION;');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS auteur');
    expect(sql).toContain("(1, 'Zola', 4.5, X'00ff10', 9007199254740993)");
    expect(sql).toContain("(2, 'L''Été « Ünicode »', NULL, NULL, -1)");
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS livre_titre');
    expect(sql).toContain('CREATE TRIGGER IF NOT EXISTS tr_livre');
    expect(sql.indexOf('CREATE VIEW IF NOT EXISTS v_livres')).toBeGreaterThan(
      sql.indexOf('INSERT INTO "livre"'),
    );
    expect(sql.trimEnd().endsWith('PRAGMA foreign_keys = ON;')).toBe(true);
    // Rejoué dans une base vide : contenu identique.
    const copy = new Database(':memory:');
    copy.exec(sql);
    expect(copy.prepare('SELECT * FROM auteur ORDER BY id').safeIntegers(true).raw(true).all()).toEqual([
      [1n, 'Zola', 4.5, Buffer.from([0, 255, 16]), 9007199254740993n],
      [2n, 'L’Été « Ünicode »'.replace('’', "'"), null, null, -1n],
    ]);
    expect(copy.prepare('SELECT count(*) FROM v_livres').pluck().get()).toBe(2);
    copy.close();
  });

  it('SQL : options (structure seule, INSERT OR REPLACE, syntaxe sans colonnes, une ligne par requête)', async () => {
    const s = await text({ format: 'sql', what: 'structure' });
    expect(s).not.toContain('INSERT INTO');
    const d = await text({
      format: 'sql',
      what: 'data',
      tables: [{ name: 'auteur', structure: false, data: true }],
      options: { insertType: 'replace', syntax: 'none', comments: false, transaction: false },
    });
    expect(d).toContain('INSERT OR REPLACE INTO "auteur" VALUES (1,');
    expect(d).not.toContain('CREATE TABLE');
    expect(d).not.toContain('--');
  });

  it('tous les formats produisent une sortie', async () => {
    for (const format of EXPORT_FORMAT_ORDER) {
      const res = await api.post('/srv/lite/export', { scope: 'database', db: 'main', format });
      expect(res.status, format).toBe(200);
      const dl = await api.agent.get(res.body.url).buffer(true).parse(binary);
      expect(dl.status, format).toBe(200);
      expect((dl.body as Buffer).length, format).toBeGreaterThan(20);
      expect(dl.headers['content-disposition']).toContain(`main.`);
    }
  });

  it('CSV, JSON, XML : contenu et échappements', async () => {
    const csv = await text({
      format: 'csv',
      tables: [{ name: 'livre', structure: false, data: true }],
      options: { header: true },
    });
    expect(csv).toBe(
      '"id","auteur_id","titre","prix"\n"1","1","Germinal","12.5"\n"2","2","Ligne 1\nligne 2, ""guillemets""",NULL\n',
    );
    const json = JSON.parse(
      await text({ format: 'json', tables: [{ name: 'auteur', structure: false, data: true }] }),
    );
    expect(json[2]).toMatchObject({
      type: 'table',
      name: 'auteur',
      data: [{ id: 1, nom: 'Zola', note: 4.5, grand: '9007199254740993' }, { note: null }],
    });
    const xml = await text({ format: 'xml', tables: [{ name: 'livre', structure: true, data: true }] });
    expect(xml).toContain('<pma:table name="livre">');
    expect(xml).toContain('<column name="titre">Ligne 1\nligne 2, &quot;guillemets&quot;</column>');
    expect(xml).toContain('<column name="prix" null="true" />');
  });

  it('compression gzip et zip, un fichier par table, ODS lisible', async () => {
    const gz = await api.post('/srv/lite/export', {
      scope: 'database',
      db: 'main',
      format: 'sql',
      output: { compression: 'gzip' },
    });
    expect(gz.body.filename).toBe('main.sql.gz');
    const g = await api.agent.get(gz.body.url).buffer(true).parse(binary);
    expect(gunzipSync(g.body as Buffer).toString()).toContain('INSERT INTO "auteur"');

    const per = await api.post('/srv/lite/export', {
      scope: 'database',
      db: 'main',
      format: 'csv',
      output: { perTable: true, filenameTemplate: '@DATABASE@-@TABLE@' },
    });
    const z = unzipSync(
      new Uint8Array((await api.agent.get(per.body.url).buffer(true).parse(binary)).body as Buffer),
    );
    expect(Object.keys(z).sort()).toEqual(['main-auteur.csv', 'main-livre.csv', 'main-v_livres.csv']);

    const ods = await api.post('/srv/lite/export', { scope: 'database', db: 'main', format: 'ods' });
    const o = unzipSync(
      new Uint8Array((await api.agent.get(ods.body.url).buffer(true).parse(binary)).body as Buffer),
    );
    expect(strFromU8(o['mimetype']!)).toBe('application/vnd.oasis.opendocument.spreadsheet');
    expect(strFromU8(o['content.xml']!)).toContain('<table:table table:name="auteur">');
    expect(strFromU8(o['content.xml']!)).toContain('office:value-type="float" office:value="4.5"');
  });

  it('niveau table : plage de lignes, export d’une requête, enregistrement sur le serveur', async () => {
    const part = await text({
      scope: 'table',
      format: 'csv',
      tables: [{ name: 'livre', structure: false, data: true }],
      rows: { start: 1, count: 1 },
    });
    expect(part.split('\n')[0]).toBe('"2","2","Ligne 1');
    const q = await text({
      scope: 'table',
      format: 'json',
      sql: 'SELECT nom FROM auteur WHERE id = 1',
      tables: [{ name: 'auteur', structure: false, data: true }],
    });
    expect(JSON.parse(q)[2].data).toEqual([{ nom: 'Zola' }]);
    const saved = await api.post('/srv/lite/export', {
      scope: 'database',
      db: 'main',
      format: 'sql',
      output: { mode: 'server', filenameTemplate: 'sauvegarde-%Y' },
    });
    expect(saved.status).toBe(200);
    expect(readFileSync(join(dir, 'save', saved.body.path), 'utf8')).toContain('CREATE TABLE');
  });

  it('refuse un téléchargement d’une autre session et une table inconnue', async () => {
    const res = await api.post('/srv/lite/export', { scope: 'database', db: 'main', format: 'sql' });
    const other = await login(ctx.app, { server: 'lite', file: 'app.sqlite' });
    expect((await other.agent.get(res.body.url)).status).toBe(404);
    const bad = await api.post('/srv/lite/export', {
      scope: 'database',
      db: 'main',
      format: 'sql',
      tables: [{ name: 'absente', structure: true, data: true }],
    });
    expect(bad.status).toBe(400);
  });
});
