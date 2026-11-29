import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import type { ActionResult } from '../api';
import { ErrorMessage, Message } from './Message';

// ------------------------------------------------------------------ Tableau triable et filtrable

export interface Column<R> {
  key: string;
  label: ReactNode;
  num?: boolean;
  render?: (row: R) => ReactNode;
  /** Valeur de tri et de filtre (par défaut : row[key]). */
  value?: (row: R) => string | number | null | undefined;
}

export function DataTable<R>({
  columns,
  rows,
  rowKey,
  filter = false,
  empty,
  rowClass,
  initialSort,
  caption,
}: {
  columns: Column<R>[];
  rows: R[];
  rowKey: (r: R, i: number) => string;
  filter?: boolean;
  empty?: ReactNode;
  rowClass?: (r: R) => string | undefined;
  initialSort?: { key: string; desc?: boolean };
  caption?: ReactNode;
}) {
  const { t } = useTranslation();
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(
    initialSort ? { key: initialSort.key, desc: Boolean(initialSort.desc) } : null,
  );
  const [q, setQ] = useState('');
  const val = (c: Column<R>, r: R) => (c.value ? c.value(r) : (r as Record<string, unknown>)[c.key]);
  const list = useMemo(() => {
    let out = rows;
    if (q) {
      const needle = q.toLowerCase();
      out = out.filter((r) =>
        columns.some((c) =>
          String(val(c, r) ?? '')
            .toLowerCase()
            .includes(needle),
        ),
      );
    }
    if (sort) {
      const c = columns.find((x) => x.key === sort.key);
      if (c) {
        out = [...out].sort((a, b) => {
          const x = val(c, a);
          const y = val(c, b);
          const cmp =
            typeof x === 'number' && typeof y === 'number'
              ? x - y
              : String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true });
          return sort.desc ? -cmp : cmp;
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, sort, columns]);

  return (
    <>
      {filter ? (
        <div className="form-row">
          <input
            type="search"
            aria-label={t('adm.filter')}
            placeholder={t('adm.filter')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <span className="help">{t('adm.count', { count: list.length })}</span>
        </div>
      ) : null}
      <table className="data admin-table">
        {caption ? <caption>{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                className={c.num ? 'num' : undefined}
                aria-sort={sort?.key === c.key ? (sort.desc ? 'descending' : 'ascending') : undefined}
              >
                <button
                  type="button"
                  className="link-button sort-button"
                  onClick={() =>
                    setSort(
                      sort?.key === c.key ? { key: c.key, desc: !sort.desc } : { key: c.key, desc: false },
                    )
                  }
                >
                  {c.label}
                  {sort?.key === c.key ? (sort.desc ? ' ▼' : ' ▲') : ''}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {list.map((r, i) => (
            <tr key={rowKey(r, i)} className={rowClass?.(r)}>
              {columns.map((c) => (
                <td key={c.key} className={c.num ? 'num' : undefined}>
                  {c.render ? c.render(r) : String(val(c, r) ?? '')}
                </td>
              ))}
            </tr>
          ))}
          {!list.length ? (
            <tr>
              <td colSpan={columns.length} className="muted">
                {empty ?? t('adm.none')}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </>
  );
}

// ------------------------------------------------------------------ Actions d'administration

/** Exécute une action (GRANT, SET GLOBAL…), affiche le SQL exécuté ou l'erreur, recharge l'écran. */
export function useAdminAction() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<{ sql: string[]; message?: string } | null>(null);

  const run = async (
    fn: () => Promise<ActionResult | { ok?: boolean } | unknown>,
    opts: { confirm?: string; message?: string; onDone?: () => void } = {},
  ) => {
    if (opts.confirm && !window.confirm(opts.confirm)) return false;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = (await fn()) as Partial<ActionResult> | undefined;
      setDone({ sql: r?.sql ?? [], message: opts.message ?? t('adm.done') });
      await qc.invalidateQueries({ queryKey: ['admin'] });
      opts.onDone?.();
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const feedback = (
    <>
      {error ? <ErrorMessage error={error} /> : null}
      {done ? (
        <Message kind="success">
          {done.message}
          {done.sql.length ? <pre className="sql-box">{done.sql.join(';\n')};</pre> : null}
        </Message>
      ) : null}
    </>
  );
  return { run, busy, feedback, clear: () => (setDone(null), setError(null)) };
}

// ------------------------------------------------------------------ Sous-onglets (?view=)

export function SubTabs<K extends string>({
  items,
  current,
}: {
  items: { key: K; label: string }[];
  current: K;
}) {
  const [search] = useSearchParams();
  return (
    <ul className="subtabs" role="tablist">
      {items.map((it) => {
        const p = new URLSearchParams(search);
        p.set('view', it.key);
        for (const k of ['user', 'host', 'role', 'engine', 'log', 'offset']) p.delete(k);
        return (
          <li key={it.key}>
            <Link
              to={`?${p.toString()}`}
              className={it.key === current ? 'active' : undefined}
              role="tab"
              aria-selected={it.key === current}
            >
              {it.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function useView<K extends string>(keys: readonly K[], def: K): K {
  const [search] = useSearchParams();
  const v = search.get('view') as K | null;
  return v && keys.includes(v) ? v : def;
}

// ------------------------------------------------------------------ Graphiques (SVG, sans bibliothèque)

const PALETTE = ['#2f6fb0', '#d9822b', '#3b9b5c', '#b03a5b', '#7a5cb8', '#3aa6a6', '#a5a03a', '#7d7d7d'];

/** Courbes temps réel : une série par clé, abscisse = temps. */
export function LineChart({
  title,
  series,
  height = 140,
  unit = '',
}: {
  title: string;
  series: { name: string; points: { t: number; v: number }[] }[];
  height?: number;
  unit?: string;
}) {
  const w = 420;
  const pad = { l: 44, r: 8, t: 8, b: 18 };
  const all = series.flatMap((s) => s.points);
  const t0 = all.length ? Math.min(...all.map((p) => p.t)) : 0;
  const t1 = Math.max(...all.map((p) => p.t), t0 + 1);
  const vmax = Math.max(1, ...all.map((p) => p.v));
  const x = (t: number) => pad.l + ((t - t0) / (t1 - t0)) * (w - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / vmax) * (height - pad.t - pad.b);
  const fmt = (v: number) =>
    v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : v.toFixed(v < 10 ? 1 : 0);
  return (
    <figure className="chart">
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${w} ${height}`} role="img" aria-label={title}>
        <line x1={pad.l} x2={w - pad.r} y1={height - pad.b} y2={height - pad.b} className="chart-axis" />
        <line x1={pad.l} x2={pad.l} y1={pad.t} y2={height - pad.b} className="chart-axis" />
        <text x={pad.l - 4} y={pad.t + 8} textAnchor="end" className="chart-label">
          {fmt(vmax)}
          {unit}
        </text>
        <text x={pad.l - 4} y={height - pad.b} textAnchor="end" className="chart-label">
          0
        </text>
        {series.map((s, i) =>
          s.points.length > 1 ? (
            <polyline
              key={s.name}
              fill="none"
              stroke={PALETTE[i % PALETTE.length]}
              strokeWidth="1.6"
              points={s.points.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}
            />
          ) : null,
        )}
      </svg>
      <div className="chart-legend">
        {series.map((s, i) => (
          <span key={s.name}>
            <i style={{ background: PALETTE[i % PALETTE.length] }} /> {s.name}
            {s.points.length ? ` : ${fmt(s.points[s.points.length - 1]!.v)}${unit}` : ''}
          </span>
        ))}
      </div>
    </figure>
  );
}

/** Secteurs (statistiques des requêtes) : les petites parts sont regroupées dans « autres ». */
export function PieChart({
  title,
  data,
  otherLabel,
}: {
  title: string;
  data: { name: string; value: number }[];
  otherLabel: string;
}) {
  const total = data.reduce((s, d) => s + d.value, 0) || 1;
  const main = data.filter((d) => d.value / total >= 0.02).slice(0, 7);
  const rest = total - main.reduce((s, d) => s + d.value, 0);
  const parts = rest > 0 ? [...main, { name: otherLabel, value: rest }] : main;
  let a = -Math.PI / 2;
  const r = 70;
  const c = 80;
  return (
    <figure className="chart pie">
      <figcaption>{title}</figcaption>
      <svg viewBox="0 0 160 160" role="img" aria-label={title}>
        {parts.length === 1 ? <circle cx={c} cy={c} r={r} fill={PALETTE[0]} /> : null}
        {parts.length > 1
          ? parts.map((p, i) => {
              const a2 = a + (p.value / total) * Math.PI * 2;
              const large = a2 - a > Math.PI ? 1 : 0;
              const d = `M${c},${c} L${c + r * Math.cos(a)},${c + r * Math.sin(a)} A${r},${r} 0 ${large} 1 ${c + r * Math.cos(a2)},${c + r * Math.sin(a2)} Z`;
              a = a2;
              return <path key={p.name} d={d} fill={PALETTE[i % PALETTE.length]} />;
            })
          : null}
      </svg>
      <div className="chart-legend">
        {parts.map((p, i) => (
          <span key={p.name}>
            <i style={{ background: PALETTE[i % PALETTE.length] }} /> {p.name} (
            {((p.value / total) * 100).toFixed(1)} %)
          </span>
        ))}
      </div>
    </figure>
  );
}

/** Durée lisible (jours, heures, minutes). */
export function formatDuration(seconds: number, lang: string): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const fr = lang.startsWith('fr');
  const parts = [
    d ? `${d} ${fr ? 'jour' : 'day'}${d > 1 ? 's' : ''}` : '',
    h ? `${h} h` : '',
    `${m} min`,
  ].filter(Boolean);
  return parts.join(' ');
}

/** Paires libellé / valeur (fiche d'état). */
export function KeyValues({ rows, caption }: { rows: [ReactNode, ReactNode][]; caption?: ReactNode }) {
  return (
    <table className="data kv-table">
      {caption ? <caption>{caption}</caption> : null}
      <tbody>
        {rows.map(([k, v], i) => (
          <tr key={i}>
            <th scope="row">{k}</th>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
