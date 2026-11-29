import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApp, server } from './helpers.js';

describe('Lot 4 — administration SQLite', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  const P = '/srv/lite/admin';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-admin-lite-'));
    const db = new Database(join(dir, 'a.sqlite'));
    db.pragma('foreign_keys = OFF');
    db.exec(
      'CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE e (id INTEGER, p_id INTEGER REFERENCES p(id)); INSERT INTO e VALUES (1, 99)',
    );
    db.close();
    ctx = makeApp(dir, [server({ id: 'lite', engine: 'sqlite' })]);
    api = await login(ctx.app, { server: 'lite', file: 'a.sqlite' });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  it('état du fichier, PRAGMA lus et modifiés, persistance de user_version', async () => {
    const st = (await api.get(`${P}/status`)).body;
    expect(st.file).toContain('a.sqlite');
    expect(st.pageSize).toBeGreaterThan(0);
    const vars = (await api.get(`${P}/variables`)).body as {
      name: string;
      value: string;
      editable: boolean;
      persistent: boolean;
    }[];
    expect(vars.find((v) => v.name === 'encoding')).toMatchObject({ value: 'UTF-8', editable: false });
    expect((await api.put(`${P}/variables/user_version`, { value: '42' })).status).toBe(200);
    expect((await api.put(`${P}/variables/journal_mode`, { value: 'wal' })).status).toBe(200);
    expect((await api.put(`${P}/variables/encoding`, { value: 'UTF-16le' })).status).toBe(400);
    expect((await api.put(`${P}/variables/synchronous`, { value: '1; DROP TABLE p' })).status).toBe(400);
    const db = new Database(join(dir, 'a.sqlite'), { readonly: true });
    expect(db.pragma('user_version', { simple: true })).toBe(42);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  it('intégrité, clés étrangères, VACUUM, optimisation, jeux de caractères, options de compilation', async () => {
    expect((await api.post(`${P}/maintenance`, { action: 'integrity_check' })).body.rows).toEqual([
      { integrity_check: 'ok' },
    ]);
    const fk = (await api.post(`${P}/maintenance`, { action: 'foreign_key_check' })).body.rows;
    expect(fk).toEqual([expect.objectContaining({ table: 'e', parent: 'p' })]);
    for (const action of ['vacuum', 'optimize', 'analyze', 'wal_checkpoint', 'quick_check', 'reindex']) {
      expect((await api.post(`${P}/maintenance`, { action })).status, action).toBe(200);
    }
    expect((await api.get(`${P}/charsets`)).body.collations.map((c: { name: string }) => c.name)).toContain(
      'NOCASE',
    );
    const pl = (await api.get(`${P}/plugins`)).body;
    expect(pl.compileOptions.length).toBeGreaterThan(0);
    expect(pl.functions.some((f: { name: string }) => f.name === 'json_extract')).toBe(true);
    expect((await api.get(`${P}/engines`)).status).toBe(404);
    expect((await api.get(`${P}/users`)).status).toBe(404);
  });
});
