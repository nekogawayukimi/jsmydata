import type { ColumnInfo, Engine } from '@jsmydata/shared';
import {
  getDialect,
  quoteAnsiIdent,
  quoteAnsiLiteral,
  quoteMysqlIdent,
  type Connection,
} from '@jsmydata/sql';
import { APP_VERSION } from '../version.js';
import { insertableColumns, readRows, sqlLiteral, type Cell, type TableMeta } from './data.js';
import type { Sink } from './sink.js';

export type SqlOptions = Record<string, string | number | boolean>;

type Lang = 'fr' | 'en';

const TXT = {
  fr: {
    dump: 'Dump SQL JsMyData',
    host: 'Hôte',
    generated: 'Généré le',
    server: 'Version du serveur',
    db: 'Base de données',
    structure: 'Structure de la table',
    view: 'Structure de la vue',
    data: 'Déchargement des données de la table',
    triggers: 'Déclencheurs',
    routines: 'Procédures et fonctions',
    events: 'Événements',
    fks: 'Contraintes de clés étrangères',
    sequences: 'Séquences',
    types: 'Types énumérés',
  },
  en: {
    dump: 'JsMyData SQL Dump',
    host: 'Host',
    generated: 'Generation Time',
    server: 'Server version',
    db: 'Database',
    structure: 'Table structure for table',
    view: 'Structure for view',
    data: 'Dumping data for table',
    triggers: 'Triggers',
    routines: 'Procedures and functions',
    events: 'Events',
    fks: 'Foreign key constraints',
    sequences: 'Sequences',
    types: 'Enumerated types',
  },
} as const;

interface PgSequence {
  schema: string;
  name: string;
  dataType: string;
  start: string;
  min: string;
  max: string;
  increment: string;
  cycle: boolean;
  cache: string;
  lastValue: string | null;
  /** 'i' : identité (créée avec la table), 'a' : serial (OWNED BY), null : indépendante. */
  dep: string | null;
  ownerTable: string | null;
  ownerColumn: string | null;
}

/**
 * Dump SQL natif par moteur, au format de phpMyAdmin pour MySQL (en-têtes, SET, DELIMITER),
 * et rejouable par psql / sqlite3 / l'import de JsMyData pour PostgreSQL et SQLite.
 */
export class SqlDump {
  readonly engine: Engine;
  private readonly t: Record<keyof (typeof TXT)['fr'], string>;
  private readonly q: (name: string) => string;
  /** Clés étrangères PostgreSQL retirées des CREATE TABLE, ajoutées après les données. */
  private pgForeignKeys: string[] = [];
  private pgSequences: PgSequence[] = [];

  constructor(
    private readonly conn: Connection,
    private readonly o: SqlOptions,
    private readonly out: Sink,
    private readonly meta: { host: string; lang: Lang },
  ) {
    this.engine = conn.engine;
    this.t = TXT[meta.lang] ?? TXT.fr;
    const backquotes = this.engine !== 'mysql' || o.backquotes !== false;
    this.q =
      this.engine === 'mysql'
        ? (n) => (backquotes || !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(n) ? quoteMysqlIdent(n) : n)
        : quoteAnsiIdent;
  }

  private w(s: string) {
    return this.out.write(s);
  }

  private comment(lines: string[]) {
    if (!this.o.comments) return Promise.resolve();
    return this.w(`\n--\n${lines.map((l) => `-- ${l}`).join('\n')}\n--\n\n`);
  }

  private qualified(t: { db: string; schema?: string; name: string }) {
    if (this.engine === 'postgres') return `${this.q(t.schema ?? 'public')}.${this.q(t.name)}`;
    return this.q(t.name);
  }

  async header(): Promise<void> {
    const v = await this.conn.serverVersion().catch(() => ({ product: '', version: '' }));
    const now = new Date();
    if (this.o.comments) {
      await this.w(
        [
          `-- ${this.t.dump}`,
          `-- version ${APP_VERSION}`,
          '-- https://github.com/nekogawayukimi/jsmydata',
          '--',
          `-- ${this.t.host} : ${this.meta.host}`,
          `-- ${this.t.generated} : ${now.toISOString().replace('T', ' ').slice(0, 19)} UTC`,
          `-- ${this.t.server} : ${[v.product, v.version].filter(Boolean).join(' ')}`,
          '',
          '',
        ].join('\n'),
      );
    }
    if (this.engine === 'mysql') {
      const compat = String(this.o.compatibility ?? 'NONE');
      await this.w(`SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO${compat !== 'NONE' ? `,${compat}` : ''}";\n`);
      if (this.o.disableForeignKeys) await this.w('SET FOREIGN_KEY_CHECKS = 0;\n');
      if (this.o.transaction) await this.w('START TRANSACTION;\n');
      if (this.o.utcTime) {
        // TIMESTAMP lus en UTC, comme ils seront réinjectés.
        await this.conn.execute("SET time_zone = '+00:00'");
        await this.w('SET time_zone = "+00:00";\n');
      }
      await this.w(
        '\n/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;\n' +
          '/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;\n' +
          '/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;\n' +
          '/*!40101 SET NAMES utf8mb4 */;\n',
      );
    } else if (this.engine === 'postgres') {
      // Les clés étrangères sont ajoutées après les données : pas besoin de les désactiver.
      await this.w("SET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\n");
      if (this.o.transaction) await this.w('BEGIN;\n');
    } else {
      // Sans effet dans une transaction : placé avant BEGIN.
      if (this.o.disableForeignKeys) await this.w('PRAGMA foreign_keys = OFF;\n');
      if (this.o.transaction) await this.w('BEGIN TRANSACTION;\n');
    }
  }

  async footer(): Promise<void> {
    if (this.engine === 'mysql') {
      if (this.o.transaction) await this.w('COMMIT;\n');
      if (this.o.disableForeignKeys) await this.w('SET FOREIGN_KEY_CHECKS = 1;\n');
      await this.w(
        '\n/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;\n' +
          '/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;\n' +
          '/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;\n',
      );
    } else if (this.engine === 'postgres') {
      if (this.o.transaction) await this.w('COMMIT;\n');
    } else {
      if (this.o.transaction) await this.w('COMMIT;\n');
      if (this.o.disableForeignKeys) await this.w('PRAGMA foreign_keys = ON;\n');
    }
  }

  /** Début d'une base (ou d'un schéma PostgreSQL). */
  async database(db: string, schema: string | undefined, tables: TableMeta[], all: boolean): Promise<void> {
    await this.comment([`${this.t.db} : ${this.q(schema ? `${db}.${schema}` : db)}`]);
    if (this.engine === 'mysql') {
      if (this.o.createDatabase) {
        const { rows } = await this.conn.query(
          'SELECT DEFAULT_CHARACTER_SET_NAME AS cs, DEFAULT_COLLATION_NAME AS co FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
          [db],
        );
        const r = rows[0];
        await this.w(
          `CREATE DATABASE IF NOT EXISTS ${this.q(db)}${r ? ` DEFAULT CHARACTER SET ${String(r.cs)} COLLATE ${String(r.co)}` : ''};\nUSE ${this.q(db)};\n`,
        );
      }
      return;
    }
    if (this.engine === 'postgres') {
      const s = schema ?? 'public';
      if (s !== 'public' || this.o.createDatabase)
        await this.w(`CREATE SCHEMA IF NOT EXISTS ${this.q(s)};\n`);
      // Définitions de vues et corps de fonctions non qualifiés : résolus dans le schéma exporté.
      await this.w(`SET search_path TO ${this.q(s)}${s === 'public' ? '' : ', public'};\n`);
      await this.pgTypes(db, s);
      await this.pgSequencesBefore(db, s, tables, all);
    }
  }

  /** PostgreSQL : types énumérés du schéma, avant les tables qui les utilisent. */
  private async pgTypes(db: string, schema: string) {
    const { rows } = await this.conn.query(
      `SELECT t.typname AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
         FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = $1 GROUP BY t.typname ORDER BY t.typname`,
      [schema],
      db,
    );
    if (!rows.length) return;
    await this.comment([this.t.types]);
    for (const r of rows) {
      const labels = (r.labels as string[]).map(quoteAnsiLiteral).join(', ');
      const create = `CREATE TYPE ${this.q(schema)}.${this.q(String(r.name))} AS ENUM (${labels});`;
      await this.w(
        this.o.ifNotExists
          ? `DO $jmd$ BEGIN ${create} EXCEPTION WHEN duplicate_object THEN NULL; END $jmd$;\n`
          : `${create}\n`,
      );
    }
  }

  private async pgSequencesBefore(db: string, schema: string, tables: TableMeta[], all: boolean) {
    const { rows } = await this.conn.query(
      `SELECT s.schemaname AS schema, s.sequencename AS name, s.data_type::text AS data_type,
              s.start_value::text AS start, s.min_value::text AS min, s.max_value::text AS max,
              s.increment_by::text AS increment, s.cycle, s.cache_size::text AS cache, s.last_value::text AS last_value,
              d.deptype AS dep, t.relname AS owner_table, a.attname AS owner_column
         FROM pg_sequences s
         JOIN pg_namespace n ON n.nspname = s.schemaname
         JOIN pg_class c ON c.relname = s.sequencename AND c.relnamespace = n.oid
         LEFT JOIN pg_depend d ON d.objid = c.oid AND d.classid = 'pg_class'::regclass
              AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
         LEFT JOIN pg_class t ON t.oid = d.refobjid
         LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
        WHERE s.schemaname = $1 ORDER BY s.sequencename`,
      [schema],
      db,
    );
    const names = new Set(tables.map((t) => t.name));
    this.pgSequences = rows
      .map((r) => ({
        schema: String(r.schema),
        name: String(r.name),
        dataType: String(r.data_type),
        start: String(r.start),
        min: String(r.min),
        max: String(r.max),
        increment: String(r.increment),
        cycle: Boolean(r.cycle),
        cache: String(r.cache),
        lastValue: r.last_value === null ? null : String(r.last_value),
        dep: r.dep ? String(r.dep) : null,
        ownerTable: r.owner_table ? String(r.owner_table) : null,
        ownerColumn: r.owner_column ? String(r.owner_column) : null,
      }))
      .filter((s) => (s.ownerTable ? names.has(s.ownerTable) : all));
    const standalone = this.pgSequences.filter((s) => s.dep !== 'i');
    if (!standalone.length) return;
    await this.comment([this.t.sequences]);
    for (const s of standalone) {
      await this.w(
        `CREATE SEQUENCE${this.o.ifNotExists ? ' IF NOT EXISTS' : ''} ${this.q(s.schema)}.${this.q(s.name)} AS ${s.dataType}` +
          ` INCREMENT BY ${s.increment} MINVALUE ${s.min} MAXVALUE ${s.max} START WITH ${s.start} CACHE ${s.cache}${s.cycle ? ' CYCLE' : ''};\n`,
      );
    }
  }

  /** CREATE TABLE / CREATE VIEW (avec DROP éventuel). */
  async structure(t: TableMeta): Promise<void> {
    const isView = t.kind !== 'table';
    await this.comment([`${isView ? this.t.view : this.t.structure} ${this.qualified(t)}`]);
    const name = this.qualified(t);
    if (this.o.dropTable) {
      const what = t.kind === 'materialized_view' ? 'MATERIALIZED VIEW' : isView ? 'VIEW' : 'TABLE';
      await this.w(`DROP ${what} IF EXISTS ${name}${this.engine === 'postgres' ? ' CASCADE' : ''};\n`);
    }
    if (this.engine === 'mysql')
      await this.w(this.mysqlCreate(await this.conn.showCreate(t.db, t.name), isView) + ';\n');
    else if (this.engine === 'postgres')
      await this.w(this.pgCreate(t, await this.conn.showCreate(t.db, t.name, t.schema)) + '\n');
    else await this.w(await this.sqliteCreate(t));
  }

  private mysqlCreate(sql: string, isView: boolean): string {
    let s = sql.replace(/\sDEFINER=`(?:[^`]|``)*`@`(?:[^`]|``)*`/, '');
    if (isView) {
      if (this.o.ifNotExists || this.o.dropTable) s = s.replace(/^CREATE\s/i, 'CREATE OR REPLACE ');
    } else {
      if (this.o.ifNotExists) s = s.replace(/^CREATE TABLE\s/i, 'CREATE TABLE IF NOT EXISTS ');
      if (this.o.autoIncrement === false) s = s.replace(/\sAUTO_INCREMENT=\d+/, '');
    }
    if (this.o.backquotes === false) s = s.replace(/`([A-Za-z_][A-Za-z0-9_$]*)`/g, '$1');
    return s;
  }

  private pgCreate(t: TableMeta, sql: string): string {
    if (t.kind !== 'table') {
      if (!this.o.ifNotExists) return sql;
      return t.kind === 'view'
        ? sql.replace(/^CREATE VIEW\s/, 'CREATE OR REPLACE VIEW ')
        : sql.replace(/^CREATE MATERIALIZED VIEW\s/, 'CREATE MATERIALIZED VIEW IF NOT EXISTS ');
    }
    // Clés étrangères mises de côté : ajoutées après les données (ordre de chargement libre).
    const lines = sql.split('\n');
    const kept: string[] = [];
    for (const line of lines) {
      const m = /^ {2}CONSTRAINT ("(?:[^"]|"")+") (FOREIGN KEY .*?),?$/.exec(line);
      if (m) this.pgForeignKeys.push(`ALTER TABLE ONLY ${this.qualified(t)} ADD CONSTRAINT ${m[1]} ${m[2]};`);
      else kept.push(line);
    }
    let out = kept.join('\n').replace(/,\n\);/, '\n);');
    if (this.o.ifNotExists) {
      out = out
        .replace(/^CREATE TABLE\s/, 'CREATE TABLE IF NOT EXISTS ')
        .replace(/^CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/gm, 'CREATE $1INDEX IF NOT EXISTS ');
    }
    return out;
  }

  private async sqliteCreate(t: TableMeta): Promise<string> {
    const { rows } = await this.conn.query(
      `SELECT sql FROM ${quoteAnsiIdent(t.db)}.sqlite_schema WHERE name = ? AND type IN ('table', 'view') AND sql IS NOT NULL`,
      [t.name],
    );
    let s = String(rows[0]?.sql ?? '');
    if (this.o.ifNotExists)
      s = s.replace(/^CREATE (TABLE|VIEW)\s+(?!IF NOT EXISTS)/i, 'CREATE $1 IF NOT EXISTS ');
    return `${s};\n`;
  }

  /** INSERT (ou variante) des lignes d'une table. */
  async data(
    t: TableMeta,
    columns: ColumnInfo[],
    range?: { start: number; count: number },
    rows?: AsyncIterable<Cell[][]>,
  ): Promise<void> {
    if (t.kind !== 'table') return;
    const cols = insertableColumns(columns);
    if (!cols.length) return;
    const all = columns.filter((c) => cols.includes(c));
    const source = rows ?? readRows(this.conn, t, all, range);
    const name = this.qualified(t);
    const syntax = String(this.o.syntax ?? 'both');
    const identityAlways = this.engine === 'postgres' && cols.some((c) => c.identity === 'always');
    const complete = syntax === 'both' || syntax === 'complete' || identityAlways;
    const extended = syntax === 'both' || syntax === 'extended';
    const maxSize = Math.max(1024, Number(this.o.maxQuerySize ?? 50000));
    const hexBlob = this.o.hexBlob !== false;
    const colList = complete ? ` (${cols.map((c) => this.q(c.name)).join(', ')})` : '';
    const pk = columns.filter((c) => c.primaryKey).map((c) => c.name);
    let type = String(this.o.insertType ?? 'insert');
    if ((type === 'update' || (type === 'replace' && this.engine === 'postgres')) && !pk.length)
      type = 'insert';

    const verb =
      type === 'ignore'
        ? this.engine === 'mysql'
          ? 'INSERT IGNORE INTO'
          : this.engine === 'sqlite'
            ? 'INSERT OR IGNORE INTO'
            : 'INSERT INTO'
        : type === 'replace'
          ? this.engine === 'mysql'
            ? 'REPLACE INTO'
            : this.engine === 'sqlite'
              ? 'INSERT OR REPLACE INTO'
              : 'INSERT INTO'
          : 'INSERT INTO';
    const overriding = identityAlways ? ' OVERRIDING SYSTEM VALUE' : '';
    const suffix =
      this.engine === 'postgres' && type === 'ignore'
        ? ' ON CONFLICT DO NOTHING'
        : this.engine === 'postgres' && type === 'replace'
          ? ` ON CONFLICT (${pk.map((p) => this.q(p)).join(', ')}) DO UPDATE SET ${cols
              .filter((c) => !pk.includes(c.name))
              .map((c) => `${this.q(c.name)} = EXCLUDED.${this.q(c.name)}`)
              .join(', ')}`
          : '';
    const head = `${verb} ${name}${colList}${overriding} VALUES\n`;
    const idx = all.map((c) => cols.includes(c));

    let started = false;
    let buffer = '';
    const flush = async () => {
      if (buffer) {
        await this.w(`${buffer}${suffix};\n`);
        buffer = '';
      }
    };
    for await (const batch of source) {
      if (!started) {
        started = true;
        await this.comment([`${this.t.data} ${name}`]);
      }
      for (const row of batch) {
        const values = row.filter((_, i) => idx[i] !== false).map((v) => sqlLiteral(this.engine, v, hexBlob));
        if (type === 'update') {
          const set = cols
            .map((c, i) => ({ c, v: values[i]! }))
            .filter(({ c }) => !pk.includes(c.name))
            .map(({ c, v }) => `${this.q(c.name)} = ${v}`);
          const where = pk
            .map((p) => `${this.q(p)} = ${values[cols.findIndex((c) => c.name === p)]}`)
            .join(' AND ');
          if (set.length) await this.w(`UPDATE ${name} SET ${set.join(', ')} WHERE ${where};\n`);
          continue;
        }
        const tuple = `(${values.join(', ')})`;
        if (!extended) {
          await this.w(`${head.trimEnd()} ${tuple}${suffix};\n`);
          continue;
        }
        if (buffer && buffer.length + tuple.length + 3 > maxSize) await flush();
        buffer = buffer ? `${buffer},\n${tuple}` : `${head}${tuple}`;
      }
      if (buffer.length > maxSize) await flush();
    }
    await flush();
  }

  /** Après les tables d'une base : index SQLite, déclencheurs, routines, événements, clés étrangères, séquences. */
  async afterTables(db: string, schema: string | undefined, tables: TableMeta[]): Promise<void> {
    const names = tables.map((t) => t.name);
    if (this.engine === 'sqlite') {
      const { rows } = await this.conn.query(
        `SELECT type, sql FROM ${quoteAnsiIdent(db)}.sqlite_schema WHERE type IN ('index', 'trigger') AND sql IS NOT NULL
          AND tbl_name IN (SELECT value FROM json_each(?)) ORDER BY type = 'trigger', name`,
        [JSON.stringify(names)],
      );
      for (const r of rows) {
        if (r.type === 'trigger' && this.o.triggers === false) continue;
        let s = String(r.sql);
        if (this.o.ifNotExists)
          s = s.replace(
            /^CREATE (UNIQUE )?(INDEX|TRIGGER)\s+(?!IF NOT EXISTS)/i,
            'CREATE $1$2 IF NOT EXISTS ',
          );
        await this.w(`${s};\n`);
      }
      return;
    }
    if (this.engine === 'postgres') {
      const s = schema ?? 'public';
      if (this.pgForeignKeys.length) {
        await this.comment([this.t.fks]);
        for (const fk of this.pgForeignKeys) await this.w(`${fk}\n`);
        this.pgForeignKeys = [];
      }
      if (this.pgSequences.length) {
        for (const seq of this.pgSequences.filter((x) => x.dep === 'a' && x.ownerTable && x.ownerColumn)) {
          await this.w(
            `ALTER SEQUENCE ${this.q(seq.schema)}.${this.q(seq.name)} OWNED BY ${this.q(seq.schema)}.${this.q(seq.ownerTable!)}.${this.q(seq.ownerColumn!)};\n`,
          );
        }
        for (const seq of this.pgSequences) {
          // Séquence d'identité : son nom réel vient de la table (pg_get_serial_sequence) à l'import.
          const ref =
            seq.dep === 'i'
              ? `pg_get_serial_sequence(${quoteAnsiLiteral(`${this.q(seq.schema)}.${this.q(seq.ownerTable!)}`)}, ${quoteAnsiLiteral(seq.ownerColumn!)})`
              : quoteAnsiLiteral(`${this.q(seq.schema)}.${this.q(seq.name)}`);
          await this.w(
            seq.lastValue === null
              ? `SELECT pg_catalog.setval(${ref}, ${seq.start}, false);\n`
              : `SELECT pg_catalog.setval(${ref}, ${seq.lastValue}, true);\n`,
          );
        }
        this.pgSequences = [];
      }
      if (this.o.triggers !== false) await this.pgTriggers(db, s, names);
      return;
    }
    if (this.o.triggers !== false) await this.mysqlTriggers(db, names);
    if (this.o.routines) await this.mysqlRoutines(db);
    if (this.o.events) await this.mysqlEvents(db);
  }

  private async mysqlTriggers(db: string, tables: string[]) {
    const { rows } = await this.conn.query(
      `SELECT TRIGGER_NAME AS name, ACTION_TIMING AS timing, EVENT_MANIPULATION AS ev, EVENT_OBJECT_TABLE AS tbl,
              ACTION_STATEMENT AS body FROM information_schema.TRIGGERS
        WHERE EVENT_OBJECT_SCHEMA = ? ORDER BY EVENT_OBJECT_TABLE, ACTION_ORDER`,
      [db],
    );
    const list = rows.filter((r) => tables.includes(String(r.tbl)));
    if (!list.length) return;
    await this.comment([this.t.triggers]);
    for (const r of list) {
      if (this.o.dropTable) await this.w(`DROP TRIGGER IF EXISTS ${this.q(String(r.name))};\n`);
      await this.w(
        `DELIMITER $$\nCREATE TRIGGER ${this.q(String(r.name))} ${String(r.timing)} ${String(r.ev)} ON ${this.q(String(r.tbl))} FOR EACH ROW ${String(r.body)}\n$$\nDELIMITER ;\n`,
      );
    }
  }

  private async mysqlRoutines(db: string) {
    const { rows } = await this.conn.query(
      'SELECT ROUTINE_NAME AS name, ROUTINE_TYPE AS type FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_TYPE, ROUTINE_NAME',
      [db],
    );
    if (!rows.length) return;
    await this.comment([this.t.routines]);
    for (const r of rows) {
      const type = String(r.type);
      const res = await this.conn.query(
        `SHOW CREATE ${type} ${quoteMysqlIdent(db)}.${quoteMysqlIdent(String(r.name))}`,
      );
      const row = res.rows[0] ?? {};
      const body = row[type === 'PROCEDURE' ? 'Create Procedure' : 'Create Function'];
      if (body === null || body === undefined) continue;
      if (this.o.dropTable) await this.w(`DROP ${type} IF EXISTS ${this.q(String(r.name))};\n`);
      await this.w(`DELIMITER $$\n${this.stripDefiner(String(body))}$$\nDELIMITER ;\n`);
    }
  }

  private async mysqlEvents(db: string) {
    const { rows } = await this.conn.query(
      'SELECT EVENT_NAME AS name FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME',
      [db],
    );
    if (!rows.length) return;
    await this.comment([this.t.events]);
    for (const r of rows) {
      const res = await this.conn.query(
        `SHOW CREATE EVENT ${quoteMysqlIdent(db)}.${quoteMysqlIdent(String(r.name))}`,
      );
      const body = res.rows[0]?.['Create Event'];
      if (body === null || body === undefined) continue;
      if (this.o.dropTable) await this.w(`DROP EVENT IF EXISTS ${this.q(String(r.name))};\n`);
      await this.w(`DELIMITER $$\n${this.stripDefiner(String(body))}$$\nDELIMITER ;\n`);
    }
  }

  private stripDefiner(sql: string) {
    return sql.replace(/\sDEFINER=`(?:[^`]|``)*`@`(?:[^`]|``)*`/, '');
  }

  /** PostgreSQL : déclencheurs des tables exportées et leurs fonctions. */
  private async pgTriggers(db: string, schema: string, tables: string[]) {
    const { rows } = await this.conn.query(
      `SELECT c.relname AS tbl, pg_get_triggerdef(tg.oid) AS def, tg.tgfoid AS fn, pg_get_functiondef(tg.tgfoid) AS fndef
         FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND NOT tg.tgisinternal ORDER BY c.relname, tg.tgname`,
      [schema],
      db,
    );
    const list = rows.filter((r) => tables.includes(String(r.tbl)));
    if (!list.length) return;
    await this.comment([this.t.triggers]);
    const seen = new Set<string>();
    for (const r of list) {
      const fn = String(r.fn);
      if (!seen.has(fn)) {
        seen.add(fn);
        await this.w(`${String(r.fndef).trimEnd()};\n`);
      }
    }
    for (const r of list) await this.w(`${String(r.def)};\n`);
  }
}

/** Ordre des vues MySQL / SQLite : une vue après celles qu'elle mentionne (dépendances simples). */
export function orderViews(views: { name: string; definition: string }[]): string[] {
  const names = views.map((v) => v.name);
  const deps = new Map(
    views.map((v) => [
      v.name,
      names.filter(
        (n) =>
          n !== v.name && new RegExp(`[\`"\\s.(]${escapeRe(n)}[\`"\\s),;]`, 'i').test(` ${v.definition} `),
      ),
    ]),
  );
  const out: string[] = [];
  const visiting = new Set<string>();
  const visit = (n: string) => {
    if (out.includes(n) || visiting.has(n)) return;
    visiting.add(n);
    for (const d of deps.get(n) ?? []) visit(d);
    visiting.delete(n);
    out.push(n);
  };
  names.forEach(visit);
  return out;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function dialectQuote(engine: Engine, name: string) {
  return getDialect(engine).quoteIdent(name);
}
