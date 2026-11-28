import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobStatus } from '@jsmydata/shared';
import { postgresDialect, type Connection } from '@jsmydata/sql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { binary } from './export.test.js';
import { login, makeApp, server } from './helpers.js';

const url = process.env.JSMYDATA_TEST_PG;

/** Jeu de données couvrant les types et objets délicats d'un dump PostgreSQL. */
const FIXTURE = `
CREATE SCHEMA app;
CREATE TYPE app.humeur AS ENUM ('triste', 'neutre', 'joyeux');
CREATE TABLE app.auteur (
  id serial PRIMARY KEY,
  nom text NOT NULL UNIQUE,
  humeur app.humeur DEFAULT 'neutre',
  ne date, vu timestamptz, duree interval, actif boolean,
  photo bytea, tags text[], meta jsonb, uid uuid, prix numeric(12,4), taux double precision
);
CREATE TABLE app.livre (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  auteur_id integer NOT NULL REFERENCES app.auteur(id) ON DELETE CASCADE,
  titre varchar(200) NOT NULL,
  titre_maj text GENERATED ALWAYS AS (upper(titre)) STORED,
  suite_de integer REFERENCES app.livre(id)
);
CREATE INDEX livre_titre_idx ON app.livre (lower(titre));
COMMENT ON TABLE app.livre IS 'Livres publiés';
CREATE VIEW app.v_livres AS SELECT a.nom, l.titre FROM app.livre l JOIN app.auteur a ON a.id = l.auteur_id;
CREATE VIEW app.v_compte AS SELECT count(*) AS n FROM app.v_livres;
CREATE MATERIALIZED VIEW app.mv_auteurs AS SELECT id, nom FROM app.auteur;
CREATE FUNCTION app.trim_titre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.titre := trim(NEW.titre); RETURN NEW; END $$;
CREATE TRIGGER livre_trim BEFORE INSERT ON app.livre FOR EACH ROW EXECUTE FUNCTION app.trim_titre();
INSERT INTO app.auteur (nom, humeur, ne, vu, duree, actif, photo, tags, meta, uid, prix, taux) VALUES
 ('Zola', 'joyeux', '1840-04-02', '2026-11-28 10:00:00+01', '1 day 02:03:04', true, '\\x00ff10', '{a,"b c",NULL}', '{"k": [1, 2.5, "é"]}', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', 1234.5678, 0.1),
 ('L''Été ; « Ünicode »', NULL, NULL, NULL, NULL, false, NULL, '{}', 'null', NULL, -0.0001, 1e300);
INSERT INTO app.livre (auteur_id, titre) VALUES (1, '  Germinal '), (2, 'Ligne 1
ligne 2');
UPDATE app.livre SET suite_de = 1 WHERE id = 2;
REFRESH MATERIALIZED VIEW app.mv_auteurs;
`;

const TABLES = ['app.auteur', 'app.livre'];

describe.skipIf(!url)('Lot 3 — aller-retour export / import (PostgreSQL)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  let admin: Connection;
  const u = url ? new URL(url) : null;
  const src = 'jsmydata_lot3';
  const dst = 'jsmydata_lot3_copie';
  const params = () => ({
    host: u!.hostname,
    port: Number(u!.port || 5432),
    user: decodeURIComponent(u!.username),
    password: decodeURIComponent(u!.password),
  });

  beforeAll(async () => {
    admin = await postgresDialect.connect(params());
    for (const d of [src, dst]) {
      await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${d}`);
    }
    for (const stmt of FIXTURE.split(/;\n(?=[A-Z])/)) await admin.execute(stmt, { database: src });
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-pg3-'));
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
    await admin.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const snapshot = async (db: string) => {
    const out: Record<string, unknown> = {};
    for (const t of TABLES)
      out[t] = (await admin.query(`SELECT row_to_json(x)::text AS r FROM ${t} x ORDER BY 1`, [], db)).rows;
    for (const v of ['app.v_compte', 'app.mv_auteurs'])
      out[v] = (await admin.query(`SELECT * FROM ${v} ORDER BY 1`, [], db)).rows;
    out.seq = (await admin.query(`SELECT last_value FROM app.auteur_id_seq`, [], db)).rows;
    out.ident = (
      await admin
        .query(
          `SELECT last_value FROM ${"pg_get_serial_sequence('app.livre', 'id')"}::regclass`.replace(
            'FROM ',
            'FROM ',
          ),
          [],
          db,
        )
        .catch(() => ({ rows: [] }))
    ).rows;
    out.comment = (await admin.query(`SELECT obj_description('app.livre'::regclass)`, [], db)).rows;
    return out;
  };

  const wait = async (id: string): Promise<JobStatus> => {
    for (let i = 0; i < 400; i++) {
      const s = (await api.get(`/srv/pg/jobs/${id}`)).body as JobStatus;
      if (s.state !== 'running') return s;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('import trop long');
  };

  it('dump SQL rejoué dans une base vide : données, séquences, vues, déclencheur identiques', async () => {
    const res = await api.post('/srv/pg/export', { scope: 'database', db: src, format: 'sql' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const sql = ((await api.agent.get(res.body.url).buffer(true).parse(binary)).body as Buffer).toString();
    expect(sql).toContain('CREATE TYPE "app"."humeur" AS ENUM');
    expect(sql).toContain('OVERRIDING SYSTEM VALUE');
    expect(sql.indexOf('ADD CONSTRAINT "livre_auteur_id_fkey"')).toBeGreaterThan(
      sql.indexOf('INSERT INTO "app"."livre"'),
    );
    const up = await api.agent
      .post('/api/v1/srv/pg/import')
      .set('x-csrf-token', api.csrf)
      .field('options', JSON.stringify({ scope: 'database', db: dst, format: 'sql' }))
      .attach('file', Buffer.from(sql), 'dump.sql');
    expect(up.status, JSON.stringify(up.body)).toBe(202);
    const job = await wait(up.body.id);
    expect(job.state, JSON.stringify(job.error)).toBe('done');
    expect(await snapshot(dst)).toEqual(await snapshot(src));
    // Déclencheur et identité opérationnels après import.
    await admin.execute("INSERT INTO app.livre (auteur_id, titre) VALUES (1, '  Nana ')", { database: dst });
    expect((await admin.query("SELECT id, titre FROM app.livre WHERE titre = 'Nana'", [], dst)).rows).toEqual(
      [{ id: 3, titre: 'Nana' }],
    );
  });

  it('CSV et JSON : valeurs canoniques du serveur', async () => {
    const csv = await api.post('/srv/pg/export', {
      scope: 'table',
      db: src,
      schema: 'app',
      format: 'csv',
      tables: [{ name: 'auteur', structure: false, data: true }],
      output: { mode: 'text' },
    });
    const line = csv.body.text.split('\n')[0] as string;
    // L'horodatage suit le fuseau du serveur : seul le reste est comparé.
    expect(line.startsWith('"1","Zola","joyeux","1840-04-02","2026-11-28 ')).toBe(true);
    expect(line.slice(line.indexOf('","1 day'))).toBe(
      '","1 day 02:03:04","true","\\x00ff10","{a,""b c"",NULL}","{""k"": [1, 2.5, ""é""]}","a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11","1234.5678","0.1"',
    );
    const json = await api.post('/srv/pg/export', {
      scope: 'database',
      db: src,
      schema: 'app',
      format: 'json',
      tables: [{ name: 'auteur', structure: false, data: true }],
      output: { mode: 'text' },
    });
    const rows = JSON.parse(json.body.text)[2].data;
    expect(rows[0]).toMatchObject({ id: 1, actif: true, prix: 1234.5678, taux: 0.1 });
    expect(rows[1]).toMatchObject({ actif: false, taux: 1e300, prix: -0.0001 });
  });
});
