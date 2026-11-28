import { parseDefaultSql } from '@jsmydata/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mysqlDialect, type Connection } from '../src/index.js';

/**
 * Tests sur un vrai MySQL ou MariaDB, activés par JSMYDATA_TEST_MYSQL=mysql://user:mdp@hôte:port
 * (la CI les lance sur MySQL 8.4 et MariaDB 11.4).
 */
const url = process.env.JSMYDATA_TEST_MYSQL;

describe.skipIf(!url)('dialecte MySQL / MariaDB', () => {
  let conn: Connection;
  const db = 'jsmydata_test';

  beforeAll(async () => {
    const u = new URL(url!);
    conn = await mysqlDialect.connect({
      host: u.hostname,
      port: Number(u.port || 3306),
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
    });
    await conn.query(`DROP DATABASE IF EXISTS ${db}`);
    await conn.query(`CREATE DATABASE ${db} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(
      `CREATE TABLE ${db}.artist (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL DEFAULT 'inconnu' COMMENT 'Nom') ENGINE=InnoDB COMMENT='Artistes'`,
    );
    await conn.query(`CREATE VIEW ${db}.v_artist AS SELECT name FROM ${db}.artist`);
  });

  afterAll(async () => {
    await conn?.query(`DROP DATABASE IF EXISTS ${db}`).catch(() => undefined);
    await conn?.close();
  });

  it('identifie le produit', async () => {
    const v = await conn.serverVersion();
    expect(['MySQL', 'MariaDB', 'Percona Server']).toContain(v.product);
  });

  it('liste les bases et marque les bases système', async () => {
    const dbs = await conn.listDatabases();
    expect(dbs.find((d) => d.name === db)).toMatchObject({ system: false, collation: 'utf8mb4_unicode_ci' });
    expect(dbs.find((d) => d.name === 'information_schema')).toMatchObject({ system: true });
  });

  it('liste tables et vues', async () => {
    const tables = await conn.listTables(db);
    expect(tables.map((t) => [t.name, t.kind])).toEqual([
      ['artist', 'table'],
      ['v_artist', 'view'],
    ]);
    expect(tables[0]).toMatchObject({ engine: 'InnoDB', comment: 'Artistes', rowsEstimated: true });
  });

  it('décrit les colonnes', async () => {
    const cols = await conn.listColumns(db, 'artist');
    // MySQL 8 : « int unsigned » ; MariaDB : « int(10) unsigned ».
    expect(cols[0]).toMatchObject({ name: 'id', primaryKey: true, extra: 'auto_increment' });
    expect(cols[0]?.type).toMatch(/^int(\(\d+\))? unsigned$/);
    expect(cols[1]).toMatchObject({ name: 'name', nullable: false, comment: 'Nom' });
  });

  it('execute : origine des colonnes, CALL et clés uniques', async () => {
    await conn.query(`INSERT INTO ${db}.artist (name) VALUES ('Satie')`);
    const r = await conn.execute('SELECT a.id, a.name AS n, a.id, 1 AS one FROM artist a', { database: db });
    expect(r.fields.map((f) => [f.name, f.table, f.column, f.schema])).toEqual([
      ['id', 'artist', 'id', db],
      ['n', 'artist', 'name', db],
      ['id', 'artist', 'id', db],
      ['one', null, null, null],
    ]);
    // Littéral 1 : BIGINT (chaîne, sans perte de précision) sous MySQL, INT (nombre) sous MariaDB.
    expect(r.rows[0]?.slice(0, 3)).toEqual([1, 'Satie', 1]);
    expect(String(r.rows[0]?.[3])).toBe('1');
    const i = await conn.execute(`INSERT INTO artist (name) VALUES (?)`, { database: db, params: ['Ravel'] });
    expect(i).toMatchObject({ returnsRows: false, affectedRows: 1, insertId: 2 });
    expect(await conn.uniqueKeys(db, 'artist')).toEqual([['id']]);
    expect(conn.backendId()).toBeGreaterThan(0);
  });

  it('annule une requête en cours (KILL QUERY)', async () => {
    const u = new URL(url!);
    const params = {
      host: u.hostname,
      port: Number(u.port || 3306),
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
    };
    const t0 = Date.now();
    const running = conn.execute('SELECT SLEEP(10)').then(
      (r) => r,
      (e: unknown) => e,
    );
    await new Promise((r) => setTimeout(r, 300));
    await mysqlDialect.cancel(params, conn.backendId()!);
    // SLEEP interrompu renvoie 1 (MySQL) ou l'erreur 1317 (selon la version) : dans les deux cas, bien avant 10 s.
    const res = await running;
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(JSON.stringify(res)).toMatch(/1317|\[\["?1"?\]\]/);
  });

  it('introspection de structure : valeurs par défaut (MySQL et MariaDB), index, clés étrangères', async () => {
    await conn.query(
      `CREATE TABLE ${db}.label (id INT PRIMARY KEY, nom VARCHAR(50) NOT NULL, UNIQUE KEY nom_u (nom(20)))`,
    );
    await conn.query(
      `CREATE TABLE ${db}.disque (id INT AUTO_INCREMENT PRIMARY KEY, label_id INT, titre VARCHAR(80) NOT NULL DEFAULT 'l''été',
         note INT NULL, maj TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
         ttc DECIMAL(8,2) AS (note * 1.2) VIRTUAL,
         CONSTRAINT fk_label FOREIGN KEY (label_id) REFERENCES ${db}.label (id) ON DELETE CASCADE) ENGINE=InnoDB COMMENT='Disques'`,
    );
    const cols = await conn.listColumns(db, 'disque');
    expect(cols[0]).toMatchObject({ autoIncrement: true });
    // MySQL renvoie la valeur brute (requotée par le dialecte), MariaDB l'expression SQL telle que stockée.
    expect(["'l\\'été'", "'l''été'"]).toContain(cols[2]!.defaultSql);
    expect(parseDefaultSql(cols[2]!.defaultSql)).toEqual({ kind: 'value', value: "l'été" });
    expect(['NULL', null]).toContain(cols[3]!.defaultSql);
    expect(cols[4]).toMatchObject({ onUpdateCurrentTimestamp: true });
    expect(cols[4]!.defaultSql?.toLowerCase()).toMatch(/^current_timestamp/);
    expect(cols[5]!.generated?.stored).toBe(false);
    const idx = await conn.listIndexes(db, 'label');
    expect(idx.map((i) => [i.name, i.kind, i.columns])).toEqual([
      ['PRIMARY', 'PRIMARY', [{ name: 'id', length: null }]],
      ['nom_u', 'UNIQUE', [{ name: 'nom', length: 20 }]],
    ]);
    expect(await conn.listForeignKeys(db, 'disque')).toEqual([
      {
        name: 'fk_label',
        columns: ['label_id'],
        refDb: db,
        refTable: 'label',
        refColumns: ['id'],
        onDelete: 'CASCADE',
        // Par défaut : NO ACTION pour MySQL, RESTRICT pour MariaDB (équivalents sous InnoDB).
        onUpdate: expect.stringMatching(/^(NO ACTION|RESTRICT)$/),
      },
    ]);
    expect(await conn.tableDetail(db, 'disque')).toMatchObject({
      engine: 'InnoDB',
      comment: 'Disques',
      kind: 'table',
    });
    expect(await conn.showCreate(db, 'disque')).toMatch(/^CREATE TABLE `disque`/);
    expect((await conn.listCollations()).some((c) => c.collation === 'utf8mb4_unicode_ci')).toBe(true);
  });
});
