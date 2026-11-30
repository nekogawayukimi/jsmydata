import type { StatementResult } from '@jsmydata/shared';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * « Afficher le graphique » des résultats SQL (comme phpMyAdmin) : colonnes, barres, courbes,
 * aires, secteurs et nuage de points, en SVG, téléchargeable.
 */

type Kind = 'column' | 'bar' | 'line' | 'area' | 'pie' | 'scatter';
const KINDS: Kind[] = ['column', 'bar', 'line', 'area', 'pie', 'scatter'];
const PALETTE = ['#2f6fb0', '#d9822b', '#3b9b5c', '#b03a5b', '#7a5cb8', '#3aa6a6', '#a5a03a', '#7d7d7d'];

const num = (v: unknown) => (v === null || v === undefined || v === '' ? NaN : Number(v));

export function ResultChart({ result }: { result: StatementResult }) {
  const { t } = useTranslation();
  const fields = useMemo(() => result.fields ?? [], [result.fields]);
  const rows = useMemo(() => result.rows ?? [], [result.rows]);
  const numericCols = useMemo(
    () =>
      fields
        .map((_, i) => i)
        .filter((i) => rows.length > 0 && rows.every((r) => r[i] === null || !Number.isNaN(num(r[i])))),
    [fields, rows],
  );
  const [kind, setKind] = useState<Kind>('column');
  const [x, setX] = useState(() => fields.findIndex((_, i) => !numericCols.includes(i)));
  const [series, setSeries] = useState<number[]>(() => numericCols.filter((i) => i !== x).slice(0, 3));
  const [title, setTitle] = useState('');
  const [stacked, setStacked] = useState(false);
  const svg = useRef<SVGSVGElement>(null);

  if (!rows.length || !numericCols.length) return <p className="help">{t('l5.chart.noNumeric')}</p>;

  const labels = rows.map((r, i) => (x >= 0 ? String(r[x] ?? 'NULL') : String(i + 1)));
  const data = series.map((s) => rows.map((r) => num(r[s]) || 0));
  const W = 760;
  const H = 360;
  const M = { l: 60, r: 20, t: title ? 36 : 16, b: 70 };
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;

  const download = () => {
    if (!svg.current) return;
    const blob = new Blob([new XMLSerializer().serializeToString(svg.current)], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${title || 'graphique'}.svg`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  let body: React.ReactNode;
  if (kind === 'pie') {
    const vals = data[0] ?? [];
    const total = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    const cx = W / 2 - 120;
    const cy = M.t + ph / 2;
    const r = Math.min(ph, pw) / 2 - 4;
    const starts = vals.map(
      (_, i) =>
        -Math.PI / 2 + (vals.slice(0, i).reduce((a, b) => a + Math.max(0, b), 0) / total) * Math.PI * 2,
    );
    body = (
      <>
        {vals.map((v, i) => {
          const a0 = starts[i]!;
          const a1 = a0 + (Math.max(0, v) / total) * Math.PI * 2;
          const large = a1 - a0 > Math.PI ? 1 : 0;
          const d =
            vals.length === 1
              ? `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0`
              : `M ${cx} ${cy} L ${cx + r * Math.cos(a0)} ${cy + r * Math.sin(a0)} A ${r} ${r} 0 ${large} 1 ${cx + r * Math.cos(a1)} ${cy + r * Math.sin(a1)} Z`;
          return (
            <path key={i} d={d} fill={PALETTE[i % PALETTE.length]} stroke="var(--bg)">
              <title>{`${labels[i]} : ${v} (${((v / total) * 100).toFixed(1)} %)`}</title>
            </path>
          );
        })}
        {vals.slice(0, 16).map((v, i) => (
          <g key={`l${i}`} transform={`translate(${cx + r + 30}, ${M.t + 8 + i * 18})`}>
            <rect width={10} height={10} fill={PALETTE[i % PALETTE.length]} />
            <text x={16} y={9} className="chart-label">
              {labels[i]} ({((v / total) * 100).toFixed(1)} %)
            </text>
          </g>
        ))}
      </>
    );
  } else {
    const n = rows.length;
    const totals = labels.map((_, i) => data.reduce((s, d) => s + Math.max(0, d[i] ?? 0), 0));
    const all = stacked && (kind === 'column' || kind === 'bar' || kind === 'area') ? totals : data.flat();
    const max = Math.max(0, ...all);
    const min = Math.min(0, ...data.flat());
    const span = max - min || 1;
    const horiz = kind === 'bar';
    const valPos = (v: number) => (horiz ? ((v - min) / span) * pw : ph - ((v - min) / span) * ph);
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + f * span);
    const band = (horiz ? ph : pw) / n;
    const fmt = (v: number) =>
      Math.abs(v) >= 1000 ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(+v.toFixed(2));
    body = (
      <g transform={`translate(${M.l}, ${M.t})`}>
        {ticks.map((v, i) => (
          <g key={i}>
            {horiz ? (
              <line x1={valPos(v)} x2={valPos(v)} y1={0} y2={ph} className="chart-axis" />
            ) : (
              <line x1={0} x2={pw} y1={valPos(v)} y2={valPos(v)} className="chart-axis" />
            )}
            <text
              className="chart-label"
              x={horiz ? valPos(v) : -6}
              y={horiz ? ph + 14 : valPos(v) + 4}
              textAnchor={horiz ? 'middle' : 'end'}
            >
              {fmt(v)}
            </text>
          </g>
        ))}
        {labels.map((l, i) =>
          n <= 40 || i % Math.ceil(n / 40) === 0 ? (
            <text
              key={i}
              className="chart-label"
              textAnchor="end"
              transform={
                horiz
                  ? `translate(-6, ${i * band + band / 2 + 4})`
                  : `translate(${i * band + band / 2}, ${ph + 12}) rotate(-40)`
              }
            >
              {l.length > 18 ? l.slice(0, 17) + '…' : l}
            </text>
          ) : null,
        )}
        {kind === 'column' || kind === 'bar'
          ? labels.map((l, i) => {
              let acc = 0;
              return data.map((d, s) => {
                const v = d[i] ?? 0;
                const w = stacked ? band * 0.7 : (band * 0.8) / data.length;
                const off = stacked ? band * 0.15 : band * 0.1 + s * w;
                const from = stacked ? acc : 0;
                acc += Math.max(0, v);
                const a = valPos(from);
                const b = valPos(stacked ? acc : v);
                return horiz ? (
                  <rect
                    key={`${i}.${s}`}
                    x={Math.min(a, b)}
                    y={i * band + off}
                    width={Math.abs(b - a)}
                    height={w}
                    fill={PALETTE[s % PALETTE.length]}
                  >
                    <title>{`${l} — ${fields[series[s]!]?.name} : ${v}`}</title>
                  </rect>
                ) : (
                  <rect
                    key={`${i}.${s}`}
                    x={i * band + off}
                    y={Math.min(a, b)}
                    width={w}
                    height={Math.abs(b - a)}
                    fill={PALETTE[s % PALETTE.length]}
                  >
                    <title>{`${l} — ${fields[series[s]!]?.name} : ${v}`}</title>
                  </rect>
                );
              });
            })
          : data.map((d, s) => {
              const pts = d.map((v, i) => [i * band + band / 2, valPos(v)] as const);
              const color = PALETTE[s % PALETTE.length];
              if (kind === 'scatter')
                return pts.map(([px, py], i) => (
                  <circle key={`${s}.${i}`} cx={px} cy={py} r={3.5} fill={color}>
                    <title>{`${labels[i]} — ${fields[series[s]!]?.name} : ${d[i]}`}</title>
                  </circle>
                ));
              const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'} ${px} ${py}`).join(' ');
              return (
                <g key={s}>
                  {kind === 'area' ? (
                    <path
                      d={`${line} L ${pts.at(-1)![0]} ${valPos(0)} L ${pts[0]![0]} ${valPos(0)} Z`}
                      fill={color}
                      opacity={0.25}
                    />
                  ) : null}
                  <path d={line} fill="none" stroke={color} strokeWidth={2} />
                </g>
              );
            })}
      </g>
    );
  }

  return (
    <div className="result-chart">
      <div className="chart-options">
        <label className="inline-check">
          {t('l5.chart.type')}
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`l5.chart.kinds.${k}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-check">
          {t('l5.chart.xAxis')}
          <select value={x} onChange={(e) => setX(Number(e.target.value))}>
            <option value={-1}>{t('l5.chart.rowNumber')}</option>
            {fields.map((f, i) => (
              <option key={i} value={i}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <span className="inline-check">
          {t('l5.chart.series')}
          {numericCols
            .filter((i) => i !== x)
            .map((i) => (
              <label key={i} className="inline-check">
                <input
                  type={kind === 'pie' ? 'radio' : 'checkbox'}
                  name="chart-series"
                  checked={series.includes(i)}
                  onChange={(e) =>
                    setSeries(
                      kind === 'pie'
                        ? [i]
                        : e.target.checked
                          ? [...series, i].sort((a, b) => a - b)
                          : series.filter((s) => s !== i),
                    )
                  }
                />
                {fields[i]!.name}
              </label>
            ))}
        </span>
        {kind === 'column' || kind === 'bar' ? (
          <label className="inline-check">
            <input type="checkbox" checked={stacked} onChange={(e) => setStacked(e.target.checked)} />{' '}
            {t('l5.chart.stacked')}
          </label>
        ) : null}
        <label className="inline-check">
          {t('l5.chart.title')}
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <button type="button" onClick={download}>
          {t('l5.chart.download')}
        </button>
      </div>
      <svg
        ref={svg}
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${W} ${H}`}
        className="chart result-chart-svg"
        role="img"
        aria-label={title || t('l5.chart.title')}
      >
        {title ? (
          <text x={W / 2} y={22} textAnchor="middle" className="chart-title">
            {title}
          </text>
        ) : null}
        {body}
      </svg>
      {kind !== 'pie' && series.length > 1 ? (
        <div className="chart-legend">
          {series.map((s, i) => (
            <span key={s}>
              <i style={{ background: PALETTE[i % PALETTE.length] }} /> {fields[s]!.name}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
