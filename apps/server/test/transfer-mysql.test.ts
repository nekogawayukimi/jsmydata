import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobStatus } from '@jsmydata/shared';
import { mysqlDialect, type Connection } from '@jsmydata/sql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { binary } from './export.test.js';
import { login, makeApp, server } from './helpers.js';

const url = process.env.JSMYDATA_TEST_MYSQL;

const FIXTURE = [
  `CREATE TABLE auteur (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    nom VARCHAR(100) NOT NULL UNIQUE,
    grand BIGINT, prix DECIMAL(12,4), taux DOUBLE, petit FLOAT,
    ne DATE, vu DATETIME(3), maj TIMESTAMP NULL DEFAULT NULL, duree TIME, annee YEAR,
    humeur ENUM('triste','neutre','joyeux') DEFAULT 'neutre', options SET('a','b','c'),
    photo BLOB, empreinte BINARY(4), drapeaux BIT(8), meta JSON, bio TEXT,
    nom_maj VARCHAR(100) AS (UPPER(nom)) VIRTUAL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Auteurs'`,
  `CREATE TABLE livre (
    id INT AUTO_INCREMENT PRIMARY KEY,
    auteur_id INT UNSIGNED NOT NULL,
    titre VARCHAR(200) NOT NULL,
    suite_de INT NULL,
    KEY titre_idx (titre(20)),
    CONSTRAINT livre_auteur FOREIGN KEY (auteur_id) REFERENCES auteur (id) ON DELETE CASCADE,
    CONSTRAINT livre_suite FOREIGN KEY (suite_de) REFERENCES livre (id)
  ) ENGINE=InnoDB`,
  `CREATE VIEW v_livres AS SELECT a.nom, l.titre FROM livre l JOIN auteur a ON a.id = l.auteur_id`,
  `CREATE VIEW v_compte AS SELECT COUNT(*) AS n FROM v_livres`,
  `CREATE TRIGGER livre_trim BEFORE INSERT ON livre FOR EACH ROW SET NEW.titre = TRIM(NEW.titre)`,
  `CREATE PROCEDURE compte_livres(OUT n INT) BEGIN SELECT COUNT(*) INTO n FROM livre; END`,
  `INSERT INTO auteur (nom, grand, prix, taux, petit, ne, vu, maj, duree, annee, humeur, options, photo, empreinte, drapeaux, meta, bio) VALUES
    ('Zola', 9007199254740993, 1234.5678, 0.1, 1.5, '1840-04-02', '2026-11-28 10:00:00.123', '2026-11-28 10:00:00', '-12:30:00', 1901, 'joyeux', 'a,c',
     0x00FF105C27, 0x61626364, b'10100101', '{"k": [1, 2.5, "é"]}', 'Ligne 1\\nligne 2 \\\\ « Ünicode » ; fin'),
    ('L''Été', NULL, -0.0001, 1e300, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '', '', NULL, NULL, NULL, '')`,
  `INSERT INTO livre (auteur_id, titre) VALUES (1, '  Germinal '), (2, 'Nana')`,
  `UPDATE livre SET suite_de = 1 WHERE id = 2`,
];

const SNAP = [
  `SELECT id, nom, grand, prix, taux, petit, ne, vu, maj, duree, annee, humeur, options, HEX(photo) AS photo, HEX(empreinte) AS e, drapeaux + 0 AS d, meta, bio, nom_maj FROM auteur ORDER BY id`,
  `SELECT * FROM livre ORDER BY id`,
  `SELECT * FROM v_compte`,
  `SELECT AUTO_INCREMENT AS ai FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'livre'`,
  `SELECT TABLE_COMMENT AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'auteur'`,
  `SELECT COUNT(*) AS n FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE()`,
];

describe.skipIf(!url)('Lot 3 — aller-retour export / import (MySQL / MariaDB)', () => {
  let dir: string;
  let ctx: ReturnType<typeof makeApp>;
  let api: Awaited<ReturnType<typeof login>>;
  let admin: Connection;
  const u = url ? new URL(url) : null;
  const src = 'jsmydata_lot3';
  const dst = 'jsmydata_lot3_copie';
  const params = () => ({
    host: u!.hostname,
    port: Number(u!.port || 3306),
    user: decodeURIComponent(u!.username),
    password: decodeURIComponent(u!.password),
  });

  beforeAll(async () => {
    admin = await mysqlDialect.connect(params());
    for (const d of [src, dst, 'jsmydata_lot3_serveur'])
      await admin.query(`DROP DATABASE IF EXISTS \`${d}\``);
    await admin.query(`CREATE DATABASE ${src} CHARACTER SET utf8mb4`);
    await admin.query(`CREATE DATABASE ${dst} CHARACTER SET utf8mb4`);
    for (const stmt of FIXTURE) await admin.execute(stmt, { database: src });
    dir = mkdtempSync(join(tmpdir(), 'jsmydata-my3-'));
    ctx = makeApp(dir, [
      server({ id: 'my', engine: 'mysql', host: u!.hostname, port: Number(u!.port || 3306) }),
    ]);
    api = await login(ctx.app, { server: 'my', user: params().user, password: params().password });
  });
  afterAll(async () => {
    await ctx.manager.closeAll();
    await admin.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const snapshot = async (db: string) => {
    const out: unknown[] = [];
    for (const q of SNAP) out.push((await admin.query(q, [], db)).rows);
    return out;
  };

  const wait = async (id: string): Promise<JobStatus> => {
    for (let i = 0; i < 400; i++) {
      const s = (await api.get(`/srv/my/jobs/${id}`)).body as JobStatus;
      if (s.state !== 'running') return s;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('import trop long');
  };

  const importSql = async (sql: string, opts: Record<string, unknown>) => {
    const up = await api.agent
      .post('/api/v1/srv/my/import')
      .set('x-csrf-token', api.csrf)
      .field('options', JSON.stringify({ format: 'sql', ...opts }))
      .attach('file', Buffer.from(sql), 'dump.sql');
    expect(up.status, JSON.stringify(up.body)).toBe(202);
    return wait(up.body.id);
  };

  it('dump SQL (avec routines) rejoué dans une base vide : contenu identique', async () => {
    const res = await api.post('/srv/my/export', {
      scope: 'database',
      db: src,
      format: 'sql',
      options: { routines: true },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const sql = ((await api.agent.get(res.body.url).buffer(true).parse(binary)).body as Buffer).toString();
    expect(sql).toContain('SET FOREIGN_KEY_CHECKS = 0;');
    expect(sql).toContain('DELIMITER $$');
    expect(sql).not.toMatch(/DEFINER=/);
    const job = await importSql(sql, { scope: 'database', db: dst });
    expect(job.state, JSON.stringify(job.error)).toBe('done');
    expect(await snapshot(dst)).toEqual(await snapshot(src));
    await admin.execute("INSERT INTO livre (auteur_id, titre) VALUES (1, ' Nana 2 ')", { database: dst });
    expect((await admin.query("SELECT id FROM livre WHERE titre = 'Nana 2'", [], dst)).rows).toEqual([
      { id: 3 },
    ]);
  });

  it('niveau serveur : CREATE DATABASE / USE, rejoué ailleurs', async () => {
    const res = await api.post('/srv/my/export', {
      scope: 'server',
      databases: [src],
      format: 'sql',
      options: { routines: true },
      output: { mode: 'text' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const text = (res.body.text as string).replaceAll(`\`${src}\``, '`jsmydata_lot3_serveur`');
    expect(text).toContain('CREATE DATABASE IF NOT EXISTS `jsmydata_lot3_serveur`');
    const job = await importSql(text, { scope: 'server' });
    expect(job.state, JSON.stringify(job.error)).toBe('done');
    expect(await snapshot('jsmydata_lot3_serveur')).toEqual(await snapshot(src));
  });

  it('CSV : création de table typée puis INSERT IGNORE', async () => {
    const up = await api.agent
      .post('/api/v1/srv/my/import')
      .set('x-csrf-token', api.csrf)
      .field(
        'options',
        JSON.stringify({ scope: 'database', db: dst, format: 'csv', options: { firstRowHeaders: true } }),
      )
      .attach('file', Buffer.from('ref,qte,prix\nA,1,2.50\nB,,10.125\n'), 'stock.csv');
    const job = await wait(up.body.id);
    expect(job.state, JSON.stringify(job.error)).toBe('done');
    const cols = await admin.query(
      `SELECT COLUMN_NAME AS c, COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'stock' ORDER BY ORDINAL_POSITION`,
      [dst],
    );
    expect(cols.rows.map((r) => `${String(r.c)} ${String(r.t)}`)).toEqual([
      'ref varchar(1)',
      'qte int(11)'.replace('int(11)', cols.rows[1]!.t === 'int' ? 'int' : 'int(11)'),
      'prix decimal(5,3)',
    ]);
    expect((await admin.query('SELECT * FROM stock ORDER BY ref', [], dst)).rows).toEqual([
      { ref: 'A', qte: 1, prix: '2.500' },
      { ref: 'B', qte: null, prix: '10.125' },
    ]);
  });
});
