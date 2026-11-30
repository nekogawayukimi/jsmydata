import type { Engine } from '@jsmydata/shared';
import { lit, q, tableSql, type Connection } from '@jsmydata/sql';
import { HttpError } from './errors.js';

/**
 * Routines, événements, déclencheurs et partitions (lot 5).
 * Chaque moteur expose ce qu'il sait faire : MySQL/MariaDB a les trois, PostgreSQL des fonctions,
 * procédures et déclencheurs, SQLite des déclencheurs seulement.
 * Le SQL est construit ici (identifiants échappés) ; le corps saisi par l'utilisateur est repris tel quel.
 */

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Type SQL saisi dans un formulaire : lettres, chiffres, espaces, parenthèses, virgules, crochets, guillemets simples. */
const TYPE_RE = /^[A-Za-z][A-Za-z0-9_ ,.()[\]'"-]{0,200}$/;
function checkType(t: string, label = 'type') {
  if (!TYPE_RE.test(t.trim())) throw new HttpError(400, 'BAD_TYPE', `Type invalide (${label}) : ${t}`);
  return t.trim();
}
const DEFINER_RE = /^`?[^`@]+`?@`?[^`@]+`?$/;
function definerSql(definer?: string) {
  if (!definer?.trim()) return '';
  const d = definer.trim();
  if (d.toUpperCase() === 'CURRENT_USER') return 'DEFINER=CURRENT_USER ';
  if (!DEFINER_RE.test(d)) throw new HttpError(400, 'BAD_DEFINER', 'Définisseur attendu : utilisateur@hôte');
  const [u, h] = d.replaceAll('`', '').split('@');
  return `DEFINER=${q('mysql', u!)}@${q('mysql', h!)} `;
}

// =================================================================== Routines

export interface RoutineParam {
  mode: 'IN' | 'OUT' | 'INOUT' | 'VARIADIC';
  name: string;
  type: string;
}

export interface RoutineForm {
  name: string;
  kind: 'PROCEDURE' | 'FUNCTION';
  params: RoutineParam[];
  returns?: string;
  body: string;
  /** MySQL */
  definer?: string;
  deterministic?: boolean;
  security?: 'DEFINER' | 'INVOKER';
  dataAccess?: 'CONTAINS SQL' | 'NO SQL' | 'READS SQL DATA' | 'MODIFIES SQL DATA';
  /** PostgreSQL */
  language?: string;
  volatility?: 'VOLATILE' | 'STABLE' | 'IMMUTABLE';
  comment?: string;
}

export interface RoutineInfo {
  /** Identifiant stable : nom (MySQL) ou nom(arguments) (PostgreSQL, surcharge possible). */
  id: string;
  name: string;
  kind: string;
  returns: string;
  args: string;
  definer: string;
  security: string;
  comment: string;
  language?: string;
  created?: string | null;
  altered?: string | null;
}

export async function listRoutines(
  conn: Connection,
  e: Engine,
  db: string,
  schema?: string,
): Promise<RoutineInfo[]> {
  if (e === 'mysql') {
    const r = await conn.query(
      `SELECT ROUTINE_NAME AS name, ROUTINE_TYPE AS kind, DTD_IDENTIFIER AS returns, DEFINER AS definer,
              SECURITY_TYPE AS security, ROUTINE_COMMENT AS comment, CREATED AS created, LAST_ALTERED AS altered
         FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME`,
      [db],
    );
    const params = await conn.query(
      `SELECT SPECIFIC_NAME AS name, PARAMETER_MODE AS mode, PARAMETER_NAME AS pname, DTD_IDENTIFIER AS type
         FROM information_schema.PARAMETERS WHERE SPECIFIC_SCHEMA = ? AND ORDINAL_POSITION > 0
        ORDER BY SPECIFIC_NAME, ORDINAL_POSITION`,
      [db],
    );
    const args = new Map<string, string[]>();
    for (const p of params.rows) {
      const list = args.get(s(p.name)) ?? [];
      list.push([s(p.mode), s(p.pname), s(p.type)].filter(Boolean).join(' '));
      args.set(s(p.name), list);
    }
    return r.rows.map((x) => ({
      id: s(x.name),
      name: s(x.name),
      kind: s(x.kind),
      returns: s(x.returns),
      args: (args.get(s(x.name)) ?? [])
        .map((a) => (s(x.kind) === 'FUNCTION' ? a.replace(/^IN /, '') : a))
        .join(', '),
      definer: s(x.definer),
      security: s(x.security),
      comment: s(x.comment),
      created: x.created ? s(x.created) : null,
      altered: x.altered ? s(x.altered) : null,
    }));
  }
  if (e === 'postgres') {
    const r = await conn.query(
      `SELECT p.proname AS name, CASE p.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE'
              WHEN 'w' THEN 'WINDOW' ELSE 'FUNCTION' END AS kind,
              pg_get_function_identity_arguments(p.oid) AS ident, pg_get_function_arguments(p.oid) AS args,
              CASE WHEN p.prokind = 'p' THEN '' ELSE pg_get_function_result(p.oid) END AS returns,
              pg_get_userbyid(p.proowner) AS definer, CASE WHEN p.prosecdef THEN 'DEFINER' ELSE 'INVOKER' END AS security,
              COALESCE(obj_description(p.oid, 'pg_proc'), '') AS comment, l.lanname AS language
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
         LEFT JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
        WHERE n.nspname = $1 AND d.objid IS NULL
        ORDER BY p.proname, ident`,
      [schema ?? 'public'],
      db,
    );
    return r.rows.map((x) => ({
      id: `${s(x.name)}(${s(x.ident)})`,
      name: s(x.name),
      kind: s(x.kind),
      returns: s(x.returns),
      args: s(x.args),
      definer: s(x.definer),
      security: s(x.security),
      comment: s(x.comment),
      language: s(x.language),
    }));
  }
  return [];
}

/** Découpe un identifiant PostgreSQL nom(arguments). */
function pgSignature(id: string) {
  const i = id.indexOf('(');
  if (i < 1 || !id.endsWith(')')) throw new HttpError(400, 'BAD_ROUTINE', 'Routine invalide.');
  return { name: id.slice(0, i), args: id.slice(i + 1, -1) };
}

async function pgRoutineOid(conn: Connection, db: string, schema: string, id: string) {
  const { name, args } = pgSignature(id);
  const r = await conn.query(
    `SELECT p.oid, p.prokind FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = $1 AND p.proname = $2 AND pg_get_function_identity_arguments(p.oid) = $3`,
    [schema, name, args],
    db,
  );
  const row = r.rows[0];
  if (!row) throw new HttpError(404, 'UNKNOWN_ROUTINE', `Routine introuvable : ${id}`);
  return { oid: Number(row.oid), kind: s(row.prokind), name, args };
}

/** Définition complète et valeurs du formulaire d'édition. */
export async function routineDetail(
  conn: Connection,
  e: Engine,
  db: string,
  id: string,
  kind: string,
  schema?: string,
): Promise<{ create: string; form: RoutineForm }> {
  if (e === 'mysql') {
    const k = kind.toUpperCase() === 'FUNCTION' ? 'FUNCTION' : 'PROCEDURE';
    const sc = await conn.query(`SHOW CREATE ${k} ${q(e, db)}.${q(e, id)}`, [], db);
    const create = s(sc.rows[0]?.[k === 'FUNCTION' ? 'Create Function' : 'Create Procedure']);
    const info = (
      await conn.query(
        `SELECT ROUTINE_DEFINITION AS body, DTD_IDENTIFIER AS returns, DEFINER AS definer, IS_DETERMINISTIC AS det,
                SECURITY_TYPE AS sec, SQL_DATA_ACCESS AS access, ROUTINE_COMMENT AS comment
           FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_NAME = ? AND ROUTINE_TYPE = ?`,
        [db, id, k],
      )
    ).rows[0];
    if (!info) throw new HttpError(404, 'UNKNOWN_ROUTINE', `Routine introuvable : ${id}`);
    const params = (
      await conn.query(
        `SELECT PARAMETER_MODE AS mode, PARAMETER_NAME AS name, DTD_IDENTIFIER AS type
           FROM information_schema.PARAMETERS WHERE SPECIFIC_SCHEMA = ? AND SPECIFIC_NAME = ? AND ROUTINE_TYPE = ?
            AND ORDINAL_POSITION > 0 ORDER BY ORDINAL_POSITION`,
        [db, id, k],
      )
    ).rows.map((p) => ({
      mode: (s(p.mode) || 'IN') as RoutineParam['mode'],
      name: s(p.name),
      type: s(p.type),
    }));
    // Le corps d'information_schema peut être NULL sans privilège : on le reprend de SHOW CREATE.
    let body = s(info.body);
    if (!body && create) {
      const m =
        /\)\s*(?:RETURNS[\s\S]*?)?(?:\s+(?:COMMENT\s+'(?:[^']|'')*'|LANGUAGE SQL|NOT DETERMINISTIC|DETERMINISTIC|CONTAINS SQL|NO SQL|READS SQL DATA|MODIFIES SQL DATA|SQL SECURITY (?:DEFINER|INVOKER)))*\s+([\s\S]*)$/i.exec(
          create,
        );
      body = m?.[1] ?? '';
    }
    return {
      create,
      form: {
        name: id,
        kind: k,
        params,
        returns: k === 'FUNCTION' ? s(info.returns) : undefined,
        body,
        definer: s(info.definer),
        deterministic: s(info.det) === 'YES',
        security: s(info.sec) === 'INVOKER' ? 'INVOKER' : 'DEFINER',
        dataAccess: (s(info.access) || 'CONTAINS SQL') as RoutineForm['dataAccess'],
        comment: s(info.comment),
      },
    };
  }
  if (e === 'postgres') {
    const sch = schema ?? 'public';
    const { oid, kind: pk, name } = await pgRoutineOid(conn, db, sch, id);
    const r = (
      await conn.query(
        `SELECT pg_get_functiondef($1::oid) AS def, p.prosrc AS body, l.lanname AS language, p.provolatile AS vol,
                p.prosecdef AS secdef, CASE WHEN p.prokind = 'p' THEN '' ELSE pg_get_function_result(p.oid) END AS returns,
                COALESCE(obj_description(p.oid, 'pg_proc'), '') AS comment,
                COALESCE(p.proargnames, ARRAY[]::text[])::text[] AS names,
                COALESCE(p.proargmodes::text[], ARRAY[]::text[]) AS modes,
                ARRAY(SELECT format_type(t, NULL) FROM unnest(COALESCE(p.proallargtypes, p.proargtypes::oid[])) t) AS types
           FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = $1::oid`,
        [oid],
        db,
      )
    ).rows[0]!;
    const names = (r.names as string[]) ?? [];
    const types = (r.types as string[]) ?? [];
    const modes = (r.modes as string[]) ?? [];
    const modeName: Record<string, RoutineParam['mode']> = { i: 'IN', o: 'OUT', b: 'INOUT', v: 'VARIADIC' };
    const params: RoutineParam[] = types
      .map((type, i) => ({ mode: modeName[modes[i] ?? 'i'] ?? 'IN', name: names[i] ?? '', type }))
      // Les colonnes de RETURNS TABLE (mode t) ne sont pas des paramètres.
      .filter((_, i) => modes[i] !== 't');
    const vol = s(r.vol);
    return {
      create: s(r.def),
      form: {
        name,
        kind: pk === 'p' ? 'PROCEDURE' : 'FUNCTION',
        params,
        returns: s(r.returns) || undefined,
        body: s(r.body),
        language: s(r.language),
        volatility: vol === 'i' ? 'IMMUTABLE' : vol === 's' ? 'STABLE' : 'VOLATILE',
        security: r.secdef ? 'DEFINER' : 'INVOKER',
        comment: s(r.comment),
      },
    };
  }
  throw new HttpError(404, 'NOT_SUPPORTED', 'Routines non disponibles pour ce moteur.');
}

/** Instructions de création (et de remplacement) d'une routine. */
export function routineSql(
  e: Engine,
  db: string,
  f: RoutineForm,
  opts: { replace?: { id: string; kind: string }; schema?: string } = {},
): string[] {
  if (!f.name.trim()) throw new HttpError(400, 'NAME_REQUIRED', 'Nom de la routine requis.');
  if (!f.body.trim()) throw new HttpError(400, 'BODY_REQUIRED', 'Définition requise.');
  if (e === 'mysql') {
    const params = f.params
      .filter((p) => p.name.trim())
      .map((p) =>
        [
          f.kind === 'PROCEDURE' ? (p.mode === 'VARIADIC' ? 'IN' : p.mode) : '',
          q(e, p.name.trim()),
          checkType(p.type, p.name),
        ]
          .filter(Boolean)
          .join(' '),
      )
      .join(', ');
    const parts = [
      `CREATE ${definerSql(f.definer)}${f.kind} ${q(e, f.name.trim())}(${params})`,
      f.kind === 'FUNCTION' ? `RETURNS ${checkType(f.returns || 'INT', 'RETURNS')}` : '',
      f.comment ? `COMMENT ${lit(e, f.comment)}` : '',
      f.deterministic ? 'DETERMINISTIC' : 'NOT DETERMINISTIC',
      f.dataAccess ?? 'CONTAINS SQL',
      `SQL SECURITY ${f.security ?? 'DEFINER'}`,
      f.body.trim(),
    ].filter(Boolean);
    const out: string[] = [];
    if (opts.replace)
      out.push(
        `DROP ${opts.replace.kind === 'FUNCTION' ? 'FUNCTION' : 'PROCEDURE'} IF EXISTS ${q(e, opts.replace.id)}`,
      );
    out.push(parts.join('\n'));
    return out;
  }
  if (e === 'postgres') {
    const sch = opts.schema ?? 'public';
    const target = `${q(e, sch)}.${q(e, f.name.trim())}`;
    const params = f.params
      .filter((p) => p.type.trim())
      .map((p) =>
        [p.mode === 'IN' ? '' : p.mode, p.name.trim() ? q(e, p.name.trim()) : '', checkType(p.type, p.name)]
          .filter(Boolean)
          .join(' '),
      )
      .join(', ');
    const lang = (f.language || 'plpgsql').trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(lang)) throw new HttpError(400, 'BAD_LANGUAGE', 'Langage invalide.');
    // Délimiteur dollar absent du corps.
    let tag = '$jmd$';
    for (let i = 1; f.body.includes(tag); i++) tag = `$jmd${i}$`;
    const parts = [
      `CREATE OR REPLACE ${f.kind} ${target}(${params})`,
      f.kind === 'FUNCTION' ? `RETURNS ${checkType(f.returns || 'void', 'RETURNS')}` : '',
      `LANGUAGE ${lang}`,
      f.kind === 'FUNCTION' ? (f.volatility ?? 'VOLATILE') : '',
      `SECURITY ${f.security ?? 'INVOKER'}`,
      `AS ${tag}\n${f.body.trim()}\n${tag}`,
    ].filter(Boolean);
    const out: string[] = [];
    if (opts.replace) {
      const old = pgSignature(opts.replace.id);
      // Même signature : CREATE OR REPLACE suffit (les droits sont conservés).
      const sameSig = old.name === f.name.trim() && opts.replace.kind === f.kind;
      if (!sameSig || f.kind === 'FUNCTION')
        out.push(
          `DROP ${opts.replace.kind === 'PROCEDURE' ? 'PROCEDURE' : 'FUNCTION'} IF EXISTS ${q(e, sch)}.${q(e, old.name)}(${old.args})`,
        );
    }
    out.push(parts.join('\n'));
    if (f.comment !== undefined && f.comment !== '')
      out.push(`COMMENT ON ${f.kind} ${target}(${params}) IS ${lit(e, f.comment)}`);
    return out;
  }
  throw new HttpError(404, 'NOT_SUPPORTED', 'Routines non disponibles pour ce moteur.');
}

export function dropRoutineSql(e: Engine, id: string, kind: string, schema?: string): string {
  const k =
    kind.toUpperCase() === 'PROCEDURE'
      ? 'PROCEDURE'
      : kind.toUpperCase() === 'AGGREGATE'
        ? 'AGGREGATE'
        : 'FUNCTION';
  if (e === 'mysql') return `DROP ${k} ${q(e, id)}`;
  const { name, args } = pgSignature(id);
  return `DROP ${k} ${q(e, schema ?? 'public')}.${q(e, name)}(${args})`;
}

/** Exécution d'une routine avec des valeurs saisies (paramètres OUT récupérés en variables de session MySQL). */
export function executeRoutineSql(
  e: Engine,
  form: RoutineForm,
  values: Record<string, string | null>,
  schema?: string,
): { statements: string[]; params: unknown[][] } {
  const name = e === 'postgres' ? `${q(e, schema ?? 'public')}.${q(e, form.name)}` : q(e, form.name);
  const ins = form.params.filter((p) => p.mode !== 'OUT');
  if (e === 'mysql') {
    if (form.kind === 'FUNCTION') {
      return {
        statements: [`SELECT ${name}(${ins.map(() => '?').join(', ')}) AS ${q(e, form.name)}`],
        params: [ins.map((p) => values[p.name] ?? null)],
      };
    }
    const statements: string[] = [];
    const params: unknown[][] = [];
    const args = form.params.map((p, i) => {
      if (p.mode === 'IN') return '?';
      const v = `@jmd_p${i}`;
      if (p.mode === 'INOUT') {
        statements.push(`SET ${v} = ?`);
        params.push([values[p.name] ?? null]);
      }
      return v;
    });
    statements.push(`CALL ${name}(${args.join(', ')})`);
    params.push(form.params.filter((p) => p.mode === 'IN').map((p) => values[p.name] ?? null));
    const outs = form.params.map((p, i) => ({ p, i })).filter(({ p }) => p.mode !== 'IN');
    if (outs.length) {
      statements.push(`SELECT ${outs.map(({ p, i }) => `@jmd_p${i} AS ${q(e, p.name)}`).join(', ')}`);
      params.push([]);
    }
    return { statements, params };
  }
  const ph = ins.map((_, i) => `$${i + 1}`).join(', ');
  const vals = ins.map((p) => values[p.name] ?? null);
  if (form.kind === 'PROCEDURE') {
    // Les paramètres OUT d'une procédure se passent à NULL.
    let i = 0;
    const args = form.params.map((p) => (p.mode === 'OUT' ? 'NULL' : `$${++i}`)).join(', ');
    return { statements: [`CALL ${name}(${args})`], params: [vals] };
  }
  return { statements: [`SELECT * FROM ${name}(${ph})`], params: [vals] };
}

// =================================================================== Événements (MySQL / MariaDB)

export interface EventForm {
  name: string;
  status: 'ENABLED' | 'DISABLED' | 'SLAVESIDE_DISABLED';
  type: 'ONE TIME' | 'RECURRING';
  executeAt?: string;
  intervalValue?: string;
  intervalField?: string;
  starts?: string;
  ends?: string;
  body: string;
  preserve: boolean;
  definer?: string;
  comment?: string;
}

const INTERVAL_FIELDS = [
  'YEAR',
  'QUARTER',
  'MONTH',
  'DAY',
  'HOUR',
  'MINUTE',
  'WEEK',
  'SECOND',
  'YEAR_MONTH',
  'DAY_HOUR',
  'DAY_MINUTE',
  'DAY_SECOND',
  'HOUR_MINUTE',
  'HOUR_SECOND',
  'MINUTE_SECOND',
];
export const EVENT_INTERVALS = INTERVAL_FIELDS;

export async function listEvents(conn: Connection, db: string) {
  const r = await conn.query(
    `SELECT EVENT_NAME AS name, STATUS AS status, EVENT_TYPE AS type, EXECUTE_AT AS executeAt,
            INTERVAL_VALUE AS intervalValue, INTERVAL_FIELD AS intervalField, STARTS AS starts, ENDS AS ends,
            ON_COMPLETION AS completion, DEFINER AS definer, EVENT_COMMENT AS comment, LAST_EXECUTED AS lastExecuted
       FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME`,
    [db],
  );
  const sched = await conn
    .query('SELECT @@GLOBAL.event_scheduler AS v')
    .catch(() => ({ rows: [{ v: 'UNKNOWN' }] }));
  return {
    scheduler: s(sched.rows[0]?.v).toUpperCase(),
    events: r.rows.map((x) => ({
      name: s(x.name),
      status: s(x.status),
      type: s(x.type),
      schedule:
        s(x.type) === 'ONE TIME'
          ? `AT ${s(x.executeAt)}`
          : `EVERY ${s(x.intervalValue)} ${s(x.intervalField)}${x.starts ? ` STARTS ${s(x.starts)}` : ''}${x.ends ? ` ENDS ${s(x.ends)}` : ''}`,
      definer: s(x.definer),
      comment: s(x.comment),
      lastExecuted: x.lastExecuted ? s(x.lastExecuted) : null,
    })),
  };
}

export async function eventDetail(
  conn: Connection,
  db: string,
  name: string,
): Promise<{ create: string; form: EventForm }> {
  const e: Engine = 'mysql';
  const sc = await conn.query(`SHOW CREATE EVENT ${q(e, db)}.${q(e, name)}`, [], db);
  const x = (
    await conn.query(
      `SELECT STATUS AS status, EVENT_TYPE AS type, EXECUTE_AT AS executeAt, INTERVAL_VALUE AS iv, INTERVAL_FIELD AS iff,
              STARTS AS starts, ENDS AS ends, ON_COMPLETION AS completion, DEFINER AS definer, EVENT_COMMENT AS comment,
              EVENT_DEFINITION AS body
         FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? AND EVENT_NAME = ?`,
      [db, name],
    )
  ).rows[0];
  if (!x) throw new HttpError(404, 'UNKNOWN_EVENT', `Événement introuvable : ${name}`);
  const dt = (v: unknown) => (v ? s(v).slice(0, 19) : '');
  return {
    create: s(sc.rows[0]?.['Create Event']),
    form: {
      name,
      status: (s(x.status) || 'ENABLED') as EventForm['status'],
      type: s(x.type) === 'ONE TIME' ? 'ONE TIME' : 'RECURRING',
      executeAt: dt(x.executeAt),
      intervalValue: s(x.iv).replaceAll("'", ''),
      intervalField: s(x.iff),
      starts: dt(x.starts),
      ends: dt(x.ends),
      body: s(x.body),
      preserve: s(x.completion) === 'PRESERVE',
      definer: s(x.definer),
      comment: s(x.comment),
    },
  };
}

const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/;
function dateLit(v: string, label: string) {
  if (!DATETIME_RE.test(v.trim())) throw new HttpError(400, 'BAD_DATE', `Date invalide (${label}) : ${v}`);
  return lit('mysql', v.trim().replace('T', ' '));
}

export function eventSql(db: string, f: EventForm, replace?: string): string[] {
  const e: Engine = 'mysql';
  if (!f.name.trim()) throw new HttpError(400, 'NAME_REQUIRED', "Nom de l'événement requis.");
  if (!f.body.trim()) throw new HttpError(400, 'BODY_REQUIRED', 'Définition requise.');
  let schedule: string;
  if (f.type === 'ONE TIME') {
    if (!f.executeAt) throw new HttpError(400, 'DATE_REQUIRED', "Date d'exécution requise.");
    schedule = `AT ${dateLit(f.executeAt, 'AT')}`;
  } else {
    const field = (f.intervalField ?? 'DAY').toUpperCase();
    if (!INTERVAL_FIELDS.includes(field)) throw new HttpError(400, 'BAD_INTERVAL', 'Intervalle invalide.');
    const value = (f.intervalValue ?? '').trim();
    if (!/^[\d :.-]+$/.test(value)) throw new HttpError(400, 'BAD_INTERVAL', 'Valeur d’intervalle invalide.');
    schedule = `EVERY ${/^\d+$/.test(value) ? value : lit(e, value)} ${field}`;
    if (f.starts) schedule += ` STARTS ${dateLit(f.starts, 'STARTS')}`;
    if (f.ends) schedule += ` ENDS ${dateLit(f.ends, 'ENDS')}`;
  }
  const status =
    f.status === 'DISABLED' ? 'DISABLE' : f.status === 'SLAVESIDE_DISABLED' ? 'DISABLE ON SLAVE' : 'ENABLE';
  const out: string[] = [];
  if (replace) out.push(`DROP EVENT IF EXISTS ${q(e, replace)}`);
  out.push(
    [
      `CREATE ${definerSql(f.definer)}EVENT ${q(e, f.name.trim())}`,
      `ON SCHEDULE ${schedule}`,
      `ON COMPLETION ${f.preserve ? '' : 'NOT '}PRESERVE`,
      status,
      f.comment ? `COMMENT ${lit(e, f.comment)}` : '',
      `DO ${f.body.trim()}`,
    ]
      .filter(Boolean)
      .join('\n'),
  );
  void db;
  return out;
}

// =================================================================== Déclencheurs

export interface TriggerForm {
  name: string;
  table: string;
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  events: ('INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE')[];
  /** PostgreSQL / SQLite : colonnes d'UPDATE OF. */
  columns?: string[];
  forEach?: 'ROW' | 'STATEMENT';
  when?: string;
  /** MySQL / SQLite : instructions ; PostgreSQL : fonction appelée (schéma.nom). */
  body: string;
  definer?: string;
}

export interface TriggerInfo {
  name: string;
  table: string;
  timing: string;
  event: string;
  enabled: boolean;
  definer: string;
}

export async function listTriggers(
  conn: Connection,
  e: Engine,
  db: string,
  opts: { schema?: string; table?: string } = {},
): Promise<TriggerInfo[]> {
  if (e === 'mysql') {
    const r = await conn.query(
      `SELECT TRIGGER_NAME AS name, EVENT_OBJECT_TABLE AS tbl, ACTION_TIMING AS timing, EVENT_MANIPULATION AS ev,
              DEFINER AS definer
         FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? ${opts.table ? 'AND EVENT_OBJECT_TABLE = ?' : ''}
        ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER`,
      opts.table ? [db, opts.table] : [db],
    );
    return r.rows.map((x) => ({
      name: s(x.name),
      table: s(x.tbl),
      timing: s(x.timing),
      event: s(x.ev),
      enabled: true,
      definer: s(x.definer),
    }));
  }
  if (e === 'postgres') {
    const r = await conn.query(
      `SELECT t.tgname AS name, c.relname AS tbl, t.tgenabled <> 'D' AS enabled, pg_get_triggerdef(t.oid) AS def,
              pg_get_userbyid(c.relowner) AS owner
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE NOT t.tgisinternal AND n.nspname = $1 ${opts.table ? 'AND c.relname = $2' : ''}
        ORDER BY c.relname, t.tgname`,
      opts.table ? [opts.schema ?? 'public', opts.table] : [opts.schema ?? 'public'],
      db,
    );
    return r.rows.map((x) => {
      const p = parsePgTriggerDef(s(x.def));
      return {
        name: s(x.name),
        table: s(x.tbl),
        timing: p.timing,
        event: p.events.join(' OR '),
        enabled: Boolean(x.enabled),
        definer: s(x.owner),
      };
    });
  }
  const r = await conn.query(
    `SELECT name, tbl_name AS tbl, sql FROM ${q(e, db)}.sqlite_master WHERE type = 'trigger' ${opts.table ? 'AND tbl_name = ?' : ''} ORDER BY tbl_name, name`,
    opts.table ? [opts.table] : [],
  );
  return r.rows.map((x) => {
    const p = parseSqliteTrigger(s(x.sql));
    return {
      name: s(x.name),
      table: s(x.tbl),
      timing: p.timing,
      event: p.events.join(' OR '),
      enabled: true,
      definer: '',
    };
  });
}

function parsePgTriggerDef(def: string) {
  const m = /\bTRIGGER\s+\S+\s+(BEFORE|AFTER|INSTEAD OF)\s+(.+?)\s+ON\s+/i.exec(def);
  const evText = m?.[2] ?? '';
  const events = evText
    .split(/\s+OR\s+/i)
    .map((x) => x.trim().split(/\s+/)[0]!.toUpperCase())
    .filter(Boolean) as TriggerForm['events'];
  const cols = /UPDATE OF (.+?)(?:\s+OR\s+|$)/i.exec(evText)?.[1];
  return {
    timing: (m?.[1]?.toUpperCase() ?? 'BEFORE') as TriggerForm['timing'],
    events,
    columns: cols ? cols.split(',').map((c) => c.trim().replace(/^"|"$/g, '')) : undefined,
    forEach: (/FOR EACH (ROW|STATEMENT)/i.exec(def)?.[1]?.toUpperCase() ??
      'STATEMENT') as TriggerForm['forEach'],
    when: /\bWHEN \(([\s\S]*)\) EXECUTE/i.exec(def)?.[1],
    fn: /EXECUTE (?:FUNCTION|PROCEDURE) ([\s\S]+?)\(\)\s*$/i.exec(def)?.[1] ?? '',
  };
}

export function parseSqliteTrigger(sql: string) {
  const head =
    /CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|\S+)\s+(BEFORE|AFTER|INSTEAD\s+OF)?\s*(INSERT|DELETE|UPDATE(?:\s+OF\s+([\s\S]+?))?)\s+ON\s+(?:"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|\S+)\s*(FOR\s+EACH\s+ROW)?\s*(?:WHEN\s+([\s\S]+?))?\s*BEGIN\s+([\s\S]*)END\s*;?\s*$/i.exec(
      sql,
    );
  const ev = (head?.[2] ?? 'INSERT').toUpperCase().startsWith('UPDATE')
    ? 'UPDATE'
    : (head?.[2] ?? 'INSERT').toUpperCase();
  return {
    timing: (head?.[1] ?? 'BEFORE').toUpperCase().replace(/\s+/, ' ') as TriggerForm['timing'],
    events: [ev as TriggerForm['events'][number]],
    columns: head?.[3]?.split(',').map((c) => c.trim().replace(/^["`[]|["`\]]$/g, '')),
    when: head?.[5]?.trim(),
    body: head?.[6]?.trim() ?? '',
  };
}

export async function triggerDetail(
  conn: Connection,
  e: Engine,
  db: string,
  name: string,
  schema?: string,
): Promise<{ create: string; form: TriggerForm }> {
  if (e === 'mysql') {
    const x = (
      await conn.query(
        `SELECT EVENT_OBJECT_TABLE AS tbl, ACTION_TIMING AS timing, EVENT_MANIPULATION AS ev, ACTION_STATEMENT AS body,
                DEFINER AS definer FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? AND TRIGGER_NAME = ?`,
        [db, name],
      )
    ).rows[0];
    if (!x) throw new HttpError(404, 'UNKNOWN_TRIGGER', `Déclencheur introuvable : ${name}`);
    const sc = await conn.query(`SHOW CREATE TRIGGER ${q(e, db)}.${q(e, name)}`, [], db);
    return {
      create: s(sc.rows[0]?.['SQL Original Statement']),
      form: {
        name,
        table: s(x.tbl),
        timing: s(x.timing) as TriggerForm['timing'],
        events: [s(x.ev) as TriggerForm['events'][number]],
        body: s(x.body),
        definer: s(x.definer),
        forEach: 'ROW',
      },
    };
  }
  if (e === 'postgres') {
    const x = (
      await conn.query(
        `SELECT c.relname AS tbl, pg_get_triggerdef(t.oid, true) AS def FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE NOT t.tgisinternal AND n.nspname = $1 AND t.tgname = $2`,
        [schema ?? 'public', name],
        db,
      )
    ).rows[0];
    if (!x) throw new HttpError(404, 'UNKNOWN_TRIGGER', `Déclencheur introuvable : ${name}`);
    const def = s(x.def);
    const p = parsePgTriggerDef(def);
    return {
      create: def,
      form: {
        name,
        table: s(x.tbl),
        timing: p.timing,
        events: p.events,
        columns: p.columns,
        forEach: p.forEach,
        when: p.when,
        body: p.fn,
      },
    };
  }
  const x = (
    await conn.query(
      `SELECT tbl_name AS tbl, sql FROM ${q(e, db)}.sqlite_master WHERE type = 'trigger' AND name = ?`,
      [name],
    )
  ).rows[0];
  if (!x) throw new HttpError(404, 'UNKNOWN_TRIGGER', `Déclencheur introuvable : ${name}`);
  const p = parseSqliteTrigger(s(x.sql));
  return {
    create: s(x.sql),
    form: {
      name,
      table: s(x.tbl),
      timing: p.timing,
      events: p.events,
      columns: p.columns,
      when: p.when,
      body: p.body,
      forEach: 'ROW',
    },
  };
}

export function triggerSql(
  e: Engine,
  db: string,
  f: TriggerForm,
  opts: { replace?: { name: string; table: string }; schema?: string } = {},
): string[] {
  if (!f.name.trim()) throw new HttpError(400, 'NAME_REQUIRED', 'Nom du déclencheur requis.');
  if (!f.table.trim()) throw new HttpError(400, 'TABLE_REQUIRED', 'Table requise.');
  if (!f.body.trim()) throw new HttpError(400, 'BODY_REQUIRED', 'Définition requise.');
  const events = [...new Set(f.events)];
  if (!events.length) throw new HttpError(400, 'EVENT_REQUIRED', 'Choisissez au moins un événement.');
  const out: string[] = [];
  const tref = tableSql(e, { db: e === 'sqlite' ? db : db, table: f.table.trim(), schema: opts.schema });
  if (e === 'mysql') {
    if (events.length !== 1 || events[0] === 'TRUNCATE')
      throw new HttpError(
        400,
        'BAD_EVENT',
        'MySQL : un seul événement INSERT, UPDATE ou DELETE par déclencheur.',
      );
    if (f.timing === 'INSTEAD OF')
      throw new HttpError(400, 'BAD_TIMING', 'MySQL : BEFORE ou AFTER uniquement.');
    if (opts.replace) out.push(`DROP TRIGGER IF EXISTS ${q(e, opts.replace.name)}`);
    out.push(
      `CREATE ${definerSql(f.definer)}TRIGGER ${q(e, f.name.trim())} ${f.timing} ${events[0]} ON ${q(e, f.table.trim())}\nFOR EACH ROW ${f.body.trim()}`,
    );
    return out;
  }
  const evSql = events
    .map((ev) =>
      ev === 'UPDATE' && f.columns?.length ? `UPDATE OF ${f.columns.map((c) => q(e, c)).join(', ')}` : ev,
    )
    .join(' OR ');
  if (e === 'postgres') {
    const sch = opts.schema ?? 'public';
    const fn = f.body.trim().replace(/\(\)\s*$/, '');
    const fnSql = fn
      .split('.')
      .map((p) => (/^"/.test(p) ? p : q(e, p)))
      .join('.');
    if (opts.replace)
      out.push(
        `DROP TRIGGER IF EXISTS ${q(e, opts.replace.name)} ON ${q(e, sch)}.${q(e, opts.replace.table)}`,
      );
    out.push(
      [
        `CREATE TRIGGER ${q(e, f.name.trim())} ${f.timing} ${evSql} ON ${q(e, sch)}.${q(e, f.table.trim())}`,
        `FOR EACH ${f.forEach ?? 'ROW'}`,
        f.when?.trim() ? `WHEN (${f.when.trim()})` : '',
        `EXECUTE FUNCTION ${fnSql}()`,
      ]
        .filter(Boolean)
        .join('\n'),
    );
    return out;
  }
  // SQLite
  if (opts.replace) out.push(`DROP TRIGGER IF EXISTS ${q(e, db)}.${q(e, opts.replace.name)}`);
  if (events.length !== 1 || events[0] === 'TRUNCATE')
    throw new HttpError(
      400,
      'BAD_EVENT',
      'SQLite : un seul événement INSERT, UPDATE ou DELETE par déclencheur.',
    );
  let body = f.body.trim();
  if (!body.endsWith(';')) body += ';';
  out.push(
    [
      `CREATE TRIGGER ${q(e, db)}.${q(e, f.name.trim())} ${f.timing} ${evSql} ON ${q(e, f.table.trim())}`,
      'FOR EACH ROW',
      f.when?.trim() ? `WHEN ${f.when.trim()}` : '',
      `BEGIN\n${body}\nEND`,
    ]
      .filter(Boolean)
      .join('\n'),
  );
  void tref;
  return out;
}

export function dropTriggerSql(e: Engine, db: string, name: string, table: string, schema?: string): string {
  if (e === 'mysql') return `DROP TRIGGER ${q(e, db)}.${q(e, name)}`;
  if (e === 'postgres') return `DROP TRIGGER ${q(e, name)} ON ${q(e, schema ?? 'public')}.${q(e, table)}`;
  return `DROP TRIGGER ${q(e, db)}.${q(e, name)}`;
}

/** Fonctions de déclencheur disponibles (PostgreSQL). */
export async function pgTriggerFunctions(conn: Connection, db: string): Promise<string[]> {
  const r = await conn.query(
    `SELECT quote_ident(n.nspname) || '.' || quote_ident(p.proname) AS name FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prorettype = 'trigger'::regtype AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY 1`,
    [],
    db,
  );
  return r.rows.map((x) => s(x.name));
}

// =================================================================== Partitions

export interface PartitionInfo {
  name: string;
  subpartition: string | null;
  method: string;
  expression: string;
  description: string;
  rows: number | null;
  dataLength: number | null;
  indexLength: number | null;
  comment: string;
}

export async function listPartitions(
  conn: Connection,
  e: Engine,
  db: string,
  table: string,
  schema?: string,
) {
  if (e === 'mysql') {
    const r = await conn.query(
      `SELECT PARTITION_NAME AS name, SUBPARTITION_NAME AS sub, PARTITION_METHOD AS method,
              PARTITION_EXPRESSION AS expr, PARTITION_DESCRIPTION AS descr, TABLE_ROWS AS nrows,
              DATA_LENGTH AS data, INDEX_LENGTH AS idx, PARTITION_COMMENT AS comment
         FROM information_schema.PARTITIONS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND PARTITION_NAME IS NOT NULL
        ORDER BY PARTITION_ORDINAL_POSITION, SUBPARTITION_ORDINAL_POSITION`,
      [db, table],
    );
    const parts: PartitionInfo[] = r.rows.map((x) => ({
      name: s(x.name),
      subpartition: x.sub ? s(x.sub) : null,
      method: s(x.method),
      expression: s(x.expr),
      description: s(x.descr),
      rows: n(x.nrows),
      dataLength: n(x.data),
      indexLength: n(x.idx),
      comment: s(x.comment),
    }));
    return {
      supported: true,
      partitioned: parts.length > 0,
      key: parts[0] ? `${parts[0].method} (${parts[0].expression})` : '',
      parts,
    };
  }
  if (e === 'postgres') {
    const sch = schema ?? 'public';
    const head = (
      await conn.query(
        `SELECT c.relkind = 'p' AS partitioned, CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END AS key
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`,
        [sch, table],
        db,
      )
    ).rows[0];
    if (!head?.partitioned)
      return { supported: true, partitioned: false, key: '', parts: [] as PartitionInfo[] };
    const r = await conn.query(
      `SELECT c.relname AS name, pg_get_expr(c.relpartbound, c.oid) AS bound, c.reltuples::bigint AS nrows,
              pg_table_size(c.oid) AS data, pg_indexes_size(c.oid) AS idx
         FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
         JOIN pg_namespace n ON n.oid = p.relnamespace
        WHERE n.nspname = $1 AND p.relname = $2 ORDER BY c.relname`,
      [sch, table],
      db,
    );
    const key = s(head.key);
    return {
      supported: true,
      partitioned: true,
      key,
      parts: r.rows.map((x) => ({
        name: s(x.name),
        subpartition: null,
        method: key.split(' ')[0] ?? '',
        expression: key,
        description: s(x.bound),
        rows: Math.max(0, n(x.nrows) ?? 0),
        dataLength: n(x.data),
        indexLength: n(x.idx),
        comment: '',
      })),
    };
  }
  return { supported: false, partitioned: false, key: '', parts: [] as PartitionInfo[] };
}

export const PARTITION_ACTIONS = [
  'ANALYZE',
  'CHECK',
  'OPTIMIZE',
  'REBUILD',
  'REPAIR',
  'TRUNCATE',
  'DROP',
  'COALESCE',
  'DETACH',
] as const;
export type PartitionAction = (typeof PARTITION_ACTIONS)[number];

export function partitionActionSql(
  e: Engine,
  ref: { db: string; table: string; schema?: string },
  action: PartitionAction | 'REMOVE',
  partitions: string[],
): string[] {
  const t = tableSql(e, ref);
  if (e === 'mysql') {
    if (action === 'REMOVE') return [`ALTER TABLE ${t} REMOVE PARTITIONING`];
    if (action === 'DETACH') throw new HttpError(400, 'NOT_SUPPORTED', 'DETACH : PostgreSQL uniquement.');
    if (action === 'COALESCE')
      return [`ALTER TABLE ${t} COALESCE PARTITION ${Math.max(1, partitions.length)}`];
    if (!partitions.length)
      throw new HttpError(400, 'PARTITION_REQUIRED', 'Choisissez au moins une partition.');
    return [`ALTER TABLE ${t} ${action} PARTITION ${partitions.map((p) => q(e, p)).join(', ')}`];
  }
  if (e === 'postgres') {
    const sch = ref.schema ?? 'public';
    if (action === 'DETACH')
      return partitions.map((p) => `ALTER TABLE ${t} DETACH PARTITION ${q(e, sch)}.${q(e, p)}`);
    if (action === 'DROP') return partitions.map((p) => `DROP TABLE ${q(e, sch)}.${q(e, p)}`);
    if (action === 'TRUNCATE')
      return [`TRUNCATE ${partitions.map((p) => `${q(e, sch)}.${q(e, p)}`).join(', ')}`];
    if (action === 'ANALYZE') return partitions.map((p) => `ANALYZE ${q(e, sch)}.${q(e, p)}`);
    if (action === 'REBUILD') return partitions.map((p) => `REINDEX TABLE ${q(e, sch)}.${q(e, p)}`);
    throw new HttpError(400, 'NOT_SUPPORTED', `${action} : non disponible pour PostgreSQL.`);
  }
  throw new HttpError(400, 'NOT_SUPPORTED', 'Partitions non disponibles pour SQLite.');
}

export interface PartitioningForm {
  method: 'RANGE' | 'LIST' | 'HASH' | 'KEY' | 'RANGE COLUMNS' | 'LIST COLUMNS' | 'LINEAR HASH' | 'LINEAR KEY';
  expression: string;
  count?: number;
  partitions: { name: string; values: string; comment?: string }[];
}

/** PARTITION BY (MySQL) ou ADD PARTITION. */
export function partitioningSql(
  e: Engine,
  ref: { db: string; table: string; schema?: string },
  f: PartitioningForm,
  add = false,
): string[] {
  const t = tableSql(e, ref);
  if (e === 'postgres') {
    // Création d'une partition : CREATE TABLE … PARTITION OF … FOR VALUES …
    const sch = ref.schema ?? 'public';
    return f.partitions
      .filter((p) => p.name.trim())
      .map(
        (p) =>
          `CREATE TABLE ${q(e, sch)}.${q(e, p.name.trim())} PARTITION OF ${t} ${/^\s*(FOR VALUES|DEFAULT)/i.test(p.values) ? p.values.trim() : `FOR VALUES ${p.values.trim()}`}`,
      );
  }
  if (e !== 'mysql') throw new HttpError(400, 'NOT_SUPPORTED', 'Partitions non disponibles pour SQLite.');
  const hashLike = /HASH|KEY/.test(f.method);
  const partDefs = f.partitions
    .filter((p) => p.name.trim())
    .map((p) => {
      const v = p.values.trim();
      const clause = hashLike
        ? ''
        : f.method.startsWith('RANGE')
          ? ` VALUES LESS THAN ${/^MAXVALUE$/i.test(v) ? 'MAXVALUE' : v.startsWith('(') ? v : `(${v})`}`
          : ` VALUES IN ${v.startsWith('(') ? v : `(${v})`}`;
      return `PARTITION ${q(e, p.name.trim())}${clause}${p.comment ? ` COMMENT = ${lit(e, p.comment)}` : ''}`;
    });
  if (add) {
    if (hashLike) return [`ALTER TABLE ${t} ADD PARTITION PARTITIONS ${Math.max(1, f.count ?? 1)}`];
    if (!partDefs.length) throw new HttpError(400, 'PARTITION_REQUIRED', 'Décrivez au moins une partition.');
    return [`ALTER TABLE ${t} ADD PARTITION (${partDefs.join(', ')})`];
  }
  if (!f.expression.trim() && f.method !== 'KEY' && f.method !== 'LINEAR KEY')
    throw new HttpError(400, 'EXPRESSION_REQUIRED', 'Expression de partitionnement requise.');
  let sql = `ALTER TABLE ${t} PARTITION BY ${f.method} (${f.expression.trim()})`;
  if (hashLike) sql += ` PARTITIONS ${Math.max(1, f.count ?? (partDefs.length || 2))}`;
  else {
    if (!partDefs.length) throw new HttpError(400, 'PARTITION_REQUIRED', 'Décrivez au moins une partition.');
    sql += ` (${partDefs.join(', ')})`;
  }
  return [sql];
}
