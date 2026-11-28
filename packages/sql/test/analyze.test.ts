import { describe, expect, it } from 'vitest';
import {
  appendLimit,
  canAppendLimit,
  firstKeyword,
  isDestructive,
  splitStatements,
  StatementStream,
  statementVerb,
} from '../src/analyze.js';

const texts = (sql: string, d: 'mysql' | 'postgres' | 'sqlite' = 'mysql') =>
  splitStatements(sql, d).map((s) => s.sql);

describe('découpage des instructions', () => {
  it('ignore les points-virgules dans les chaînes, identifiants et commentaires', () => {
    expect(
      texts('SELECT \'a;b\', `c;d` FROM t; -- fin; ici\nSELECT "x;y" /* ; */ FROM u; # dièse ;\nSELECT 3'),
    ).toEqual([
      "SELECT 'a;b', `c;d` FROM t",
      '-- fin; ici\nSELECT "x;y" /* ; */ FROM u',
      '# dièse ;\nSELECT 3',
    ]);
  });

  it('gère les apostrophes échappées (MySQL) et doublées', () => {
    expect(texts("SELECT 'l\\'été;'; SELECT 'l''hiver;'")).toEqual([
      "SELECT 'l\\'été;'",
      "SELECT 'l''hiver;'",
    ]);
  });

  it('gère DELIMITER pour les routines MySQL', () => {
    const sql = 'DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END$$\nDELIMITER ;\nCALL p();';
    expect(texts(sql)).toEqual(['CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END', 'CALL p()']);
  });

  it('gère les chaînes dollar de PostgreSQL', () => {
    const sql =
      'CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql; SELECT f()';
    expect(texts(sql, 'postgres')).toHaveLength(2);
    expect(texts('SELECT $$a;b$$; SELECT 2', 'postgres')).toEqual(['SELECT $$a;b$$', 'SELECT 2']);
  });

  it('gère les blocs BEGIN … END des déclencheurs SQLite', () => {
    const sql =
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE u SET n = n + 1; INSERT INTO log VALUES (1); END; SELECT 1';
    expect(texts(sql, 'sqlite')).toEqual([
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE u SET n = n + 1; INSERT INTO log VALUES (1); END',
      'SELECT 1',
    ]);
    expect(texts('BEGIN; INSERT INTO t VALUES (1); COMMIT', 'sqlite')).toHaveLength(3);
  });

  it('ignore les instructions vides et donne la position de départ', () => {
    const s = splitStatements(';; SELECT 1 ;\n\n SELECT 2;', 'mysql');
    expect(s.map((x) => x.sql)).toEqual(['SELECT 1', 'SELECT 2']);
    expect(s[1]!.start).toBe(16);
  });
});

describe('LIMIT automatique', () => {
  it('s’applique aux SELECT sans limite', () => {
    expect(canAppendLimit('SELECT * FROM t WHERE a IN (SELECT b FROM u LIMIT 3)', 'mysql')).toBe(true);
    expect(canAppendLimit('WITH x AS (SELECT 1) SELECT * FROM x', 'postgres')).toBe(true);
    expect(appendLimit('SELECT * FROM t;', 25, 50)).toBe('SELECT * FROM t\nLIMIT 25 OFFSET 50');
  });
  it('ne s’applique pas si la requête est déjà limitée ou ne s’y prête pas', () => {
    for (const sql of [
      'SELECT * FROM t LIMIT 5',
      'SELECT * FROM t FETCH FIRST 3 ROWS ONLY',
      'SELECT * INTO OUTFILE "/tmp/x" FROM t',
      'SELECT * FROM t FOR UPDATE',
      'SHOW TABLES',
      'INSERT INTO t SELECT * FROM u',
      'WITH x AS (SELECT 1) DELETE FROM t',
    ]) {
      expect(canAppendLimit(sql, 'mysql'), sql).toBe(false);
    }
  });
  it('ne confond pas « limit » dans une chaîne ou un commentaire', () => {
    expect(canAppendLimit("SELECT 'LIMIT 1' FROM t -- LIMIT 2", 'mysql')).toBe(true);
  });
});

describe('requêtes destructives', () => {
  it('repère DROP, TRUNCATE, DELETE/UPDATE sans WHERE', () => {
    expect(isDestructive('DROP TABLE t', 'mysql')).toBe(true);
    expect(isDestructive('truncate t', 'postgres')).toBe(true);
    expect(isDestructive('DELETE FROM t', 'sqlite')).toBe(true);
    expect(isDestructive('UPDATE t SET a = 1', 'mysql')).toBe(true);
    expect(isDestructive('ALTER TABLE t DROP COLUMN c', 'mysql')).toBe(true);
    expect(
      isDestructive("SELECT 1; DELETE FROM t WHERE id = 3; UPDATE t SET a = 'DROP' WHERE 1", 'mysql'),
    ).toBe(false);
  });
  it('donne le verbe de l’instruction', () => {
    expect(statementVerb('  select 1', 'mysql')).toBe('SELECT');
    expect(statementVerb('WITH x AS (SELECT 1) UPDATE t SET a = 1', 'postgres')).toBe('UPDATE');
    expect(firstKeyword('/* c */ show tables')).toBe('SHOW');
  });
});

describe('découpage au fil de l’eau (import)', () => {
  const script = [
    "-- en-tête\nSET NAMES utf8mb4;\nINSERT INTO t VALUES ('a;b', \"c\\\"d\"), ('é', 'x''y');",
    '/* bloc ; commentaire */ CREATE TABLE u (id INT);',
    '--\n-- Déclencheurs\n--\nDELIMITER $$\nCREATE TRIGGER tr BEFORE INSERT ON u FOR EACH ROW BEGIN SET NEW.id = 1; END\n$$\nDELIMITER ;',
    "SELECT 'fin' # commentaire ; final\n;",
    'SELECT 2',
  ].join('\n');

  it('donne les mêmes instructions quel que soit le découpage du texte', () => {
    const whole = splitStatements(script, 'mysql').map((s) => s.sql);
    expect(whole).toHaveLength(6);
    expect(whole[3]).toContain('CREATE TRIGGER tr');
    for (const size of [1, 2, 3, 7, 13, 64]) {
      const stream = new StatementStream('mysql', 1);
      const out: string[] = [];
      for (let i = 0; i < script.length; i += size)
        out.push(...stream.push(script.slice(i, i + size)).map((s) => s.sql));
      out.push(...stream.end().map((s) => s.sql));
      expect(out, `morceaux de ${size}`).toEqual(whole);
    }
  });

  it('chaînes dollar PostgreSQL coupées entre deux morceaux', () => {
    const pg = 'CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql;\nSELECT f();';
    const stream = new StatementStream('postgres', 1);
    const out = [...stream.push(pg.slice(0, 40)), ...stream.push(pg.slice(40)), ...stream.end()].map(
      (s) => s.sql,
    );
    expect(out).toEqual([
      'CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql',
      'SELECT f()',
    ]);
  });
});
