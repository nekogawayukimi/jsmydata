import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ddl } from '../../api';
import { lot5, type DesignerRelation, type DesignerResult } from '../../api5';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { paths } from '../../routes';
import { usePlace } from './common';

const BOX_W = 210;
const HEAD_H = 26;
const ROW_H = 20;
type Pos = DesignerResult['positions'];

/** Disposition automatique en grille, tables reliées rapprochées (ordre des relations). */
function autoLayout(d: DesignerResult): Pos {
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (n: string) => {
    if (seen.has(n)) return;
    seen.add(n);
    order.push(n);
    for (const r of d.relations) {
      if (r.table === n) visit(r.refTable);
      if (r.refTable === n) visit(r.table);
    }
  };
  for (const t of d.tables) visit(t.name);
  const cols = Math.max(1, Math.ceil(Math.sqrt(order.length * 1.6)));
  const heights = new Map(d.tables.map((t) => [t.name, HEAD_H + t.columns.length * ROW_H]));
  const out: Pos = {};
  const colY = new Array<number>(cols).fill(20);
  order.forEach((name, i) => {
    const c = i % cols;
    out[name] = { x: 20 + c * (BOX_W + 70), y: colY[c]! };
    colY[c]! += (heights.get(name) ?? 100) + 40;
  });
  return out;
}

/** Onglet « Concepteur » : schéma relationnel déplaçable, création de relations. */
export function DesignerPage() {
  const { srv, db, schema } = usePlace();
  const q = useQuery({
    queryKey: ['l5', srv, 'designer', db, schema ?? ''],
    queryFn: () => lot5.designer(srv, db, schema),
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  return <Designer key={q.dataUpdatedAt} d={q.data!} />;
}

function initialPositions(d: DesignerResult): Pos {
  const auto = autoLayout(d);
  const merged: Pos = {};
  for (const tb of d.tables) merged[tb.name] = d.positions[tb.name] ?? auto[tb.name]!;
  return merged;
}

function Designer({ d }: { d: DesignerResult }) {
  const { t } = useTranslation();
  const { srv, db, schema, engine } = usePlace();
  const qc = useQueryClient();
  const key = ['l5', srv, 'designer', db, schema ?? ''];
  const [pos, setPos] = useState<Pos>(() => initialPositions(d));
  const [dirty, setDirty] = useState(false);
  const [linking, setLinking] = useState<{ table: string; column: string } | null>(null);
  const [linkMode, setLinkMode] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [selRel, setSelRel] = useState<DesignerRelation | null>(null);
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{ table: string; dx: number; dy: number } | null>(null);
  const canvas = useRef<HTMLDivElement>(null);

  const tables = useMemo(() => new Map(d.tables.map((tb) => [tb.name, tb])), [d]);

  const anchor = (table: string, column: string, side: 'l' | 'r') => {
    const p = pos[table];
    const tb = tables.get(table);
    if (!p || !tb) return null;
    const idx = p.collapsed ? -1 : tb.columns.findIndex((c) => c.name === column);
    const y = p.y + (idx < 0 ? HEAD_H / 2 : HEAD_H + idx * ROW_H + ROW_H / 2);
    return { x: side === 'l' ? p.x : p.x + BOX_W, y };
  };

  const save = async (positions = pos) => {
    setError(null);
    try {
      await lot5.saveDesigner(srv, db, positions, schema);
      setDirty(false);
      setMsg(t('l5.designer.saved'));
    } catch (err) {
      setError(err);
    }
  };

  const onPointerDown = (e: RPointerEvent, table: string) => {
    const p = pos[table];
    if (!p || !canvas.current) return;
    const rect = canvas.current.getBoundingClientRect();
    drag.current = {
      table,
      dx: (e.clientX - rect.left + canvas.current.scrollLeft) / zoom - p.x,
      dy: (e.clientY - rect.top + canvas.current.scrollTop) / zoom - p.y,
    };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d || !canvas.current) return;
    const rect = canvas.current.getBoundingClientRect();
    const x = Math.max(0, Math.round((e.clientX - rect.left + canvas.current.scrollLeft) / zoom - d.dx));
    const y = Math.max(0, Math.round((e.clientY - rect.top + canvas.current.scrollTop) / zoom - d.dy));
    setPos((old) => ({ ...old, [d.table]: { ...old[d.table]!, x, y } }));
    setDirty(true);
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const pickColumn = async (table: string, column: string) => {
    if (!linkMode) return;
    if (!linking) {
      setLinking({ table, column });
      setMsg(t('l5.designer.pickTarget', { col: `${table}.${column}` }));
      return;
    }
    const from = linking;
    setLinking(null);
    setLinkMode(false);
    setMsg(null);
    if (from.table === table && from.column === column) return;
    const ok = window.confirm(
      t('l5.designer.confirmRelation', { from: `${from.table}.${from.column}`, to: `${table}.${column}` }),
    );
    if (!ok) return;
    try {
      await ddl.addForeignKey(srv, db, from.table, schema, {
        columns: [from.column],
        refTable: table,
        refColumns: [column],
      });
      setMsg(t('l5.designer.relationCreated'));
      await qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      setError(err);
    }
  };

  const dropRelation = async (r: DesignerRelation) => {
    if (!window.confirm(t('l5.designer.confirmDropRelation', { name: r.name }))) return;
    try {
      await ddl.dropForeignKey(srv, db, r.table, schema, r.name);
      setSelRel(null);
      await qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      setError(err);
    }
  };

  const exportSvg = () => {
    const el = canvas.current?.querySelector('svg.designer-lines');
    if (!el) return;
    // Export autonome : tables dessinées en SVG avec les relations.
    const parts: string[] = [];
    for (const tb of d.tables) {
      const p = pos[tb.name];
      if (!p) continue;
      const h = HEAD_H + (p.collapsed ? 0 : tb.columns.length * ROW_H);
      const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
      parts.push(
        `<g transform="translate(${p.x},${p.y})"><rect width="${BOX_W}" height="${h}" fill="#fff" stroke="#888"/><rect width="${BOX_W}" height="${HEAD_H}" fill="#dfe8f1" stroke="#888"/><text x="8" y="17" font-weight="bold" font-family="sans-serif" font-size="13">${esc(tb.name)}</text>${
          p.collapsed
            ? ''
            : tb.columns
                .map(
                  (c, i) =>
                    `<text x="8" y="${HEAD_H + i * ROW_H + 14}" font-family="sans-serif" font-size="12">${c.primaryKey ? '🔑 ' : ''}${esc(c.name)} <tspan fill="#777">${esc(c.type)}</tspan></text>`,
                )
                .join('')
        }</g>`,
      );
    }
    const maxX = Math.max(800, ...Object.values(pos).map((p) => p.x + BOX_W + 40));
    const maxY = Math.max(
      600,
      ...d.tables.map((tb) => (pos[tb.name]?.y ?? 0) + HEAD_H + tb.columns.length * ROW_H + 40),
    );
    const lines = el.innerHTML;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${maxX}" height="${maxY}" viewBox="0 0 ${maxX} ${maxY}"><rect width="100%" height="100%" fill="#fff"/>${lines}${parts.join('')}</svg>`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    a.download = `${db}-schema.svg`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const width = Math.max(1200, ...Object.values(pos).map((p) => p.x + BOX_W + 100));
  const height = Math.max(
    700,
    ...d.tables.map((tb) => (pos[tb.name]?.y ?? 0) + HEAD_H + tb.columns.length * ROW_H + 100),
  );

  return (
    <section className="designer">
      <div className="designer-toolbar">
        <button type="button" disabled={!dirty} onClick={() => void save()} title={t('l5.designer.save')}>
          {t('l5.designer.save')}
        </button>
        <button
          type="button"
          onClick={() => {
            const p = autoLayout(d);
            setPos(p);
            setDirty(true);
          }}
        >
          {t('l5.designer.auto')}
        </button>
        <button
          type="button"
          onClick={() => {
            const all = Object.values(pos).every((p) => p.collapsed);
            setPos(Object.fromEntries(Object.entries(pos).map(([k, p]) => [k, { ...p, collapsed: !all }])));
            setDirty(true);
          }}
        >
          {t('l5.designer.toggleAll')}
        </button>
        {engine !== 'sqlite' ? (
          <button
            type="button"
            className={linkMode ? 'active' : undefined}
            aria-pressed={linkMode}
            onClick={() => {
              setLinkMode(!linkMode);
              setLinking(null);
              setMsg(linkMode ? null : t('l5.designer.pickSource'));
            }}
          >
            {t('l5.designer.createRelation')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setZoom(Math.max(0.4, +(zoom - 0.1).toFixed(1)))}
          aria-label={t('l5.designer.zoomOut')}
        >
          −
        </button>
        <span className="help">{Math.round(zoom * 100)} %</span>
        <button
          type="button"
          onClick={() => setZoom(Math.min(2, +(zoom + 0.1).toFixed(1)))}
          aria-label={t('l5.designer.zoomIn')}
        >
          +
        </button>
        <button type="button" onClick={exportSvg}>
          {t('l5.designer.exportSvg')}
        </button>
        <span className="help">
          {t('l5.designer.count', { tables: d.tables.length, relations: d.relations.length })}
        </span>
      </div>
      {error ? <ErrorMessage error={error} /> : null}
      {msg ? <Message kind="notice">{msg}</Message> : null}
      {selRel ? (
        <Message kind="notice">
          <strong>{selRel.name}</strong> : {selRel.table}({selRel.columns.join(', ')}) → {selRel.refTable}(
          {selRel.refColumns.join(', ')}) · ON DELETE {selRel.onDelete} · ON UPDATE {selRel.onUpdate}{' '}
          {engine !== 'sqlite' ? (
            <button type="button" className="link-button" onClick={() => void dropRelation(selRel)}>
              {t('l5.designer.dropRelation')}
            </button>
          ) : null}{' '}
          <button type="button" className="link-button" onClick={() => setSelRel(null)}>
            {t('l5.common.close')}
          </button>
        </Message>
      ) : null}
      <div
        className={`designer-canvas${linkMode ? ' linking' : ''}`}
        ref={canvas}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      >
        <div className="designer-stage" style={{ width: width * zoom, height: height * zoom }}>
          <div
            style={{
              transform: `scale(${zoom})`,
              transformOrigin: '0 0',
              width,
              height,
              position: 'relative',
            }}
          >
            <svg className="designer-lines" width={width} height={height}>
              {d.relations
                .filter((r) => !r.external)
                .map((r, i) => {
                  const a0 = pos[r.table];
                  const b0 = pos[r.refTable];
                  if (!a0 || !b0) return null;
                  const fromRight = a0.x + BOX_W < b0.x;
                  const toLeft = fromRight;
                  const a = anchor(r.table, r.columns[0]!, fromRight ? 'r' : 'l');
                  const b = anchor(r.refTable, r.refColumns[0]!, toLeft ? 'l' : 'r');
                  if (!a || !b) return null;
                  const dx = Math.max(40, Math.abs(b.x - a.x) / 2);
                  const c1 = a.x + (fromRight ? dx : -dx);
                  const c2 = b.x + (toLeft ? -dx : dx);
                  const color = selRel === r ? '#d9822b' : '#2f6fb0';
                  return (
                    <g key={i} className="designer-rel" onClick={() => setSelRel(r)}>
                      <path
                        d={`M ${a.x} ${a.y} C ${c1} ${a.y}, ${c2} ${b.y}, ${b.x} ${b.y}`}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={10}
                      />
                      <path
                        d={`M ${a.x} ${a.y} C ${c1} ${a.y}, ${c2} ${b.y}, ${b.x} ${b.y}`}
                        fill="none"
                        stroke={color}
                        strokeWidth={1.6}
                      />
                      <circle cx={b.x} cy={b.y} r={3.5} fill={color} />
                      <rect x={a.x - 3} y={a.y - 3} width={6} height={6} fill={color} />
                    </g>
                  );
                })}
            </svg>
            {d.tables.map((tb) => {
              const p = pos[tb.name];
              if (!p) return null;
              return (
                <div
                  key={tb.name}
                  className={`designer-table kind-${tb.kind}`}
                  style={{ left: p.x, top: p.y, width: BOX_W }}
                >
                  <div className="designer-head" onPointerDown={(e) => onPointerDown(e, tb.name)}>
                    <button
                      type="button"
                      className="tree-toggle"
                      aria-label={tb.name}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => {
                        setPos({ ...pos, [tb.name]: { ...p, collapsed: !p.collapsed } });
                        setDirty(true);
                      }}
                    >
                      <Icon name={p.collapsed ? 'plusBox' : 'minusBox'} size={12} />
                    </button>
                    <Link
                      to={paths.table(srv, db, tb.name, 'structure', schema)}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="designer-name"
                    >
                      <Icon name={tb.kind === 'table' ? 'table' : 'view'} size={12} /> {tb.name}
                    </Link>
                  </div>
                  {p.collapsed ? null : (
                    <ul>
                      {tb.columns.map((c) => (
                        <li
                          key={c.name}
                          className={
                            linking?.table === tb.name && linking.column === c.name ? 'picked' : undefined
                          }
                          onClick={() => void pickColumn(tb.name, c.name)}
                          title={`${c.type}${c.nullable ? ' NULL' : ' NOT NULL'}`}
                        >
                          {c.primaryKey ? <Icon name="key" size={11} /> : <Icon name="column" size={11} />}{' '}
                          {c.name}
                          <span className="designer-type">{c.type}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
