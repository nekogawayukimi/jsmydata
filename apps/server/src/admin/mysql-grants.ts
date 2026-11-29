/**
 * Privilèges MySQL / MariaDB : lecture des lignes SHOW GRANTS (identiques sur les deux moteurs,
 * contrairement aux tables mysql.*) et regroupement par niveau, comme l'écran de phpMyAdmin.
 */

export type GrantLevel = 'global' | 'database' | 'table' | 'routine';

export interface ParsedGrant {
  level: GrantLevel;
  /** Base (motif possible : nom\_%) ; vide au niveau global. */
  db: string;
  table: string;
  routineType?: 'PROCEDURE' | 'FUNCTION';
  privileges: string[];
  /** Privilège → colonnes (GRANT SELECT (a, b) …). */
  columns: Record<string, string[]>;
  grantOption: boolean;
}

export interface ParsedGrants {
  grants: ParsedGrant[];
  /** Rôles accordés (MySQL 8, MariaDB). */
  roles: { name: string; host: string | null; admin: boolean }[];
  proxy: boolean;
}

/** Privilèges par niveau et par groupe (Données, Structure, Administration). */
export const MYSQL_PRIVILEGES = {
  global: {
    data: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'FILE'],
    structure: [
      'CREATE',
      'ALTER',
      'INDEX',
      'DROP',
      'CREATE TEMPORARY TABLES',
      'SHOW VIEW',
      'CREATE ROUTINE',
      'ALTER ROUTINE',
      'EXECUTE',
      'CREATE VIEW',
      'EVENT',
      'TRIGGER',
    ],
    admin: [
      'GRANT',
      'SUPER',
      'PROCESS',
      'RELOAD',
      'SHUTDOWN',
      'SHOW DATABASES',
      'LOCK TABLES',
      'REFERENCES',
      'REPLICATION CLIENT',
      'REPLICATION SLAVE',
      'CREATE USER',
      'CREATE TABLESPACE',
      'CREATE ROLE',
      'DROP ROLE',
    ],
  },
  database: {
    data: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    structure: [
      'CREATE',
      'ALTER',
      'INDEX',
      'DROP',
      'CREATE TEMPORARY TABLES',
      'SHOW VIEW',
      'CREATE ROUTINE',
      'ALTER ROUTINE',
      'EXECUTE',
      'CREATE VIEW',
      'EVENT',
      'TRIGGER',
    ],
    admin: ['GRANT', 'LOCK TABLES', 'REFERENCES'],
  },
  table: {
    data: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    structure: ['CREATE', 'ALTER', 'INDEX', 'DROP', 'SHOW VIEW', 'TRIGGER'],
    admin: ['GRANT', 'REFERENCES'],
  },
  routine: { data: [], structure: ['ALTER ROUTINE', 'EXECUTE'], admin: ['GRANT'] },
} as const;

/** Privilèges pouvant porter sur des colonnes. */
export const COLUMN_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'];

/** Découpe une liste séparée par des virgules hors parenthèses et guillemets. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      cur += c;
      if (c === quote) {
        if (s[i + 1] === quote) cur += s[++i];
        else quote = null;
      }
      continue;
    }
    if (c === '`' || c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const unquote = (s: string) => {
  const t = s.trim();
  if (
    (t.startsWith('`') && t.endsWith('`')) ||
    (t.startsWith("'") && t.endsWith("'")) ||
    (t.startsWith('"') && t.endsWith('"'))
  ) {
    const q = t[0]!;
    return t
      .slice(1, -1)
      .split(q + q)
      .join(q);
  }
  return t;
};

/** Sépare « a.b » en respectant les guillemets inverses. */
function splitDot(s: string): [string, string] {
  let quote = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '`') quote = !quote;
    else if (s[i] === '.' && !quote) return [s.slice(0, i), s.slice(i + 1)];
  }
  return [s, ''];
}

/** Compte « user »@« host » : nom et hôte, quelle que soit la forme des guillemets. */
export function parseAccount(s: string): { name: string; host: string | null } {
  const m =
    /^((?:`(?:[^`]|``)*`)|(?:'(?:[^']|'')*')|[^@\s]+)(?:@((?:`(?:[^`]|``)*`)|(?:'(?:[^']|'')*')|\S+))?$/.exec(
      s.trim(),
    );
  if (!m) return { name: unquote(s), host: null };
  return { name: unquote(m[1]!), host: m[2] ? unquote(m[2]) : null };
}

export function parseGrants(lines: string[], allPrivileges: Record<GrantLevel, string[]>): ParsedGrants {
  const out: ParsedGrants = { grants: [], roles: [], proxy: false };
  for (const raw of lines) {
    const line = raw.trim();
    if (/^GRANT PROXY ON /i.test(line)) {
      out.proxy = true;
      continue;
    }
    const m = /^GRANT\s+(.+?)\s+ON\s+(?:(PROCEDURE|FUNCTION)\s+)?(\S+)\s+TO\s+(.+)$/is.exec(line);
    if (!m) {
      // GRANT `role`@`%` TO `u`@`h` [WITH ADMIN OPTION]
      const r = /^GRANT\s+(.+?)\s+TO\s+\S+?(\s+WITH ADMIN OPTION)?$/is.exec(line);
      if (r)
        for (const role of splitTop(r[1]!)) out.roles.push({ ...parseAccount(role), admin: Boolean(r[2]) });
      continue;
    }
    const [, privText, routineType, target] = m;
    const rest = m[4]!;
    const grantOption = /\bWITH\b[\s\S]*\bGRANT OPTION\b/i.test(rest);
    let db = '';
    let table = '';
    let level: GrantLevel = 'global';
    if (target !== '*.*') {
      const [a, b] = splitDot(target!);
      db = unquote(a);
      if (routineType) {
        level = 'routine';
        table = unquote(b);
      } else if (b === '*') level = 'database';
      else {
        level = 'table';
        table = unquote(b);
      }
    }
    const privileges: string[] = [];
    const columns: Record<string, string[]> = {};
    for (const p of splitTop(privText!)) {
      const cm = /^([A-Z_ ]+?)\s*\((.*)\)$/i.exec(p);
      if (cm) {
        const name = cm[1]!.trim().toUpperCase();
        columns[name] = splitTop(cm[2]!).map(unquote);
        continue;
      }
      const name = p.trim().toUpperCase();
      if (name === 'USAGE') continue;
      if (name === 'ALL' || name === 'ALL PRIVILEGES') privileges.push(...allPrivileges[level]);
      else privileges.push(name);
    }
    if (grantOption && !privileges.includes('GRANT')) privileges.push('GRANT');
    // Plusieurs lignes peuvent viser la même cible (privilèges dynamiques MySQL 8) : fusion.
    const same = out.grants.find(
      (g) => g.level === level && g.db === db && g.table === table && g.routineType === routineType,
    );
    if (same) {
      for (const p of privileges) if (!same.privileges.includes(p)) same.privileges.push(p);
      Object.assign(same.columns, columns);
      same.grantOption ||= grantOption;
    } else {
      out.grants.push({
        level,
        db,
        table,
        routineType: routineType as ParsedGrant['routineType'],
        privileges,
        columns,
        grantOption,
      });
    }
  }
  return out;
}

/** Échappement d'un compte pour GRANT / ALTER USER. */
export const account = (user: string, host: string) => `${quoteStr(user)}@${quoteStr(host)}`;
export const quoteStr = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
export const quoteId = (s: string) => `\`${s.replace(/`/g, '``')}\``;

/** Cible d'un GRANT : *.*, `db`.*, `db`.`table`, PROCEDURE `db`.`p`. */
export function grantTarget(level: GrantLevel, db?: string, table?: string, routineType?: string): string {
  if (level === 'global') return '*.*';
  if (level === 'database') return `${quoteId(db!)}.*`;
  if (level === 'routine')
    return `${routineType === 'FUNCTION' ? 'FUNCTION' : 'PROCEDURE'} ${quoteId(db!)}.${quoteId(table!)}`;
  return `${quoteId(db!)}.${quoteId(table!)}`;
}

/** Le motif de base (avec _ et % de LIKE, \_ échappé) couvre-t-il cette base ? */
export function dbPatternMatches(pattern: string, db: string): boolean {
  if (!/[%_]/.test(pattern.replace(/\\[%_]/g, ''))) return pattern.replace(/\\([%_])/g, '$1') === db;
  let re = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '\\' && (pattern[i + 1] === '_' || pattern[i + 1] === '%')) {
      re += `\\${pattern[++i]}`;
    } else if (c === '%') re += '.*';
    else if (c === '_') re += '.';
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`${re}$`).test(db);
}
