import type { ReactNode } from 'react';

/**
 * Transformations d'affichage (navigateur), équivalentes à celles de phpMyAdmin.
 * Les options suivent la même convention : valeurs séparées par des virgules,
 * entre apostrophes si elles contiennent une virgule.
 */

export interface TransformDef {
  id: string;
  /** Exemple d'options, affiché dans le formulaire. */
  options: string;
  render: (value: string, opts: string[]) => ReactNode;
}

export function parseOptions(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" && (cur === '' || quoted)) {
      if (quoted && text[i + 1] === "'") {
        cur += "'";
        i++;
      } else quoted = !quoted;
    } else if (c === ',' && !quoted) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim() || text.endsWith(',')) out.push(cur.trim());
  return out;
}

const safeUrl = (u: string) => (/^(https?:|mailto:|\/)/i.test(u) ? u : null);

const ipv4 = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');

export const TRANSFORMS: TransformDef[] = [
  {
    id: 'text_plain_link',
    options: "'https://exemple.fr/?id=', 'Titre'",
    render: (v, [prefix = '', title]) => {
      const href = safeUrl(prefix + v);
      return href ? (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {title || v}
        </a>
      ) : (
        v
      );
    },
  },
  {
    id: 'text_plain_imagelink',
    options: "'https://exemple.fr/images/', 100, 50",
    render: (v, [prefix = '', w, h]) => {
      const src = safeUrl(prefix + v);
      return src ? (
        <a href={src} target="_blank" rel="noreferrer noopener">
          <img
            src={src}
            alt={v}
            width={w ? Number(w) : 100}
            height={h ? Number(h) : undefined}
            loading="lazy"
          />
        </a>
      ) : (
        v
      );
    },
  },
  {
    id: 'text_plain_dateformat',
    options: "0, 'local'",
    render: (v, [offset = '0', mode = 'local']) => {
      const n = Number(v);
      const d =
        Number.isFinite(n) && /^\d+$/.test(v.trim()) ? new Date(n * 1000) : new Date(v.replace(' ', 'T'));
      if (Number.isNaN(d.getTime())) return v;
      d.setTime(d.getTime() + Number(offset) * 3600_000);
      return mode === 'utc' ? d.toUTCString() : d.toLocaleString();
    },
  },
  {
    id: 'text_plain_substring',
    options: "0, 10, '…'",
    render: (v, [start = '0', len, suffix = '…']) => {
      const s = v.slice(Number(start) || 0, len ? (Number(start) || 0) + Number(len) : undefined);
      return s.length < v.length ? s + suffix : s;
    },
  },
  {
    id: 'text_plain_preappend',
    options: "'avant ', ' après'",
    render: (v, [pre = '', post = '']) => pre + v + post,
  },
  {
    id: 'text_plain_bool2text',
    options: "'Oui', 'Non'",
    render: (v, [yes = 'T', no = 'F']) =>
      ['0', '', 'false', 'f', 'n', 'no'].includes(v.trim().toLowerCase()) ? no : yes,
  },
  {
    id: 'text_plain_json',
    options: '',
    render: (v) => {
      try {
        return <pre className="pre">{JSON.stringify(JSON.parse(v), null, 2)}</pre>;
      } catch {
        return v;
      }
    },
  },
  {
    id: 'text_plain_sql',
    options: '',
    render: (v) => <code className="sql-inline">{v}</code>,
  },
  {
    id: 'text_plain_longtoipv4',
    options: '',
    render: (v) => (/^\d+$/.test(v.trim()) ? ipv4(Number(v)) : v),
  },
  {
    id: 'text_plain_hex',
    options: '',
    render: (v) => [...new TextEncoder().encode(v)].map((b) => b.toString(16).padStart(2, '0')).join(' '),
  },
  {
    id: 'text_plain_mailto',
    options: '',
    render: (v) => (/^[^\s@]+@[^\s@]+$/.test(v) ? <a href={`mailto:${v}`}>{v}</a> : v),
  },
];

export function applyTransform(id: string, options: string, value: string): ReactNode {
  const def = TRANSFORMS.find((x) => x.id === id);
  return def ? def.render(value, parseOptions(options)) : value;
}
