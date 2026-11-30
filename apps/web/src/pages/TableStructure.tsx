import type { FkAction, IndexKind } from '@jsmydata/shared';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ddl, type TableStructure as Structure } from '../api';
import { DdlFeedback, useDdl, type Ddl } from '../components/Ddl';
import { Icon } from '../components/Icon';
import { ErrorMessage, Loading } from '../components/Message';
import { formatBytes, formatNumber } from '../format';
import { paths } from '../routes';
import { useCurrentServer } from '../session';

const PartitionsPanel = lazy(() =>
  import('./lot5/ProgramsPages').then((m) => ({ default: m.PartitionsPanel })),
);

const quote = (engine: string, n: string) =>
  engine === 'mysql' ? '`' + n.replaceAll('`', '``') + '`' : '"' + n.replaceAll('"', '""') + '"';

/** Onglet « Structure » de la table : colonnes, index, relations, informations. */
export function TableStructure() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const { db, table } = useParams() as { db: string; table: string };
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? undefined;
  const q = useQuery({
    queryKey: ['structure', server.id, db, schema ?? '', table],
    queryFn: () => ddl.structure(server.id, db, table, schema),
  });
  const d = useDdl();

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const s = q.data!;
  const isTable = s.detail.kind === 'table';
  return (
    <section>
      <DdlFeedback ddl={d} />
      <ColumnsSection s={s} db={db} table={table} schema={schema} d={d} isTable={isTable} />
      {isTable ? (
        <>
          <IndexesSection s={s} db={db} table={table} schema={schema} d={d} />
          <RelationsSection s={s} db={db} table={table} schema={schema} d={d} />
          <Suspense fallback={null}>
            <PartitionsPanel />
          </Suspense>
        </>
      ) : (
        <fieldset className="panel">
          <legend>{t('struct.view')}</legend>
          <pre className="sql-box">{s.detail.viewDefinition}</pre>
        </fieldset>
      )}
      <p className="link-bar">
        <Link
          to={`/server/${encodeURIComponent(server.id)}/db/${encodeURIComponent(db)}/table/${encodeURIComponent(table)}/transformations${schema ? `?schema=${encodeURIComponent(schema)}` : ''}`}
        >
          {t('l5.transform.link')}
        </Link>
        {isTable ? (
          <Link
            to={`/server/${encodeURIComponent(server.id)}/db/${encodeURIComponent(db)}/table/${encodeURIComponent(table)}/normalize${schema ? `?schema=${encodeURIComponent(schema)}` : ''}`}
          >
            {t('l5.normalize.link')}
          </Link>
        ) : null}
        <Link to={paths.table(server.id, db, table, 'tracking', schema)}>{t('l5.tracking.link')}</Link>
      </p>
      <InfoSection s={s} />
      <ShowCreate srv={server.id} db={db} table={table} schema={schema} />
    </section>
  );
}

interface SectionProps {
  s: Structure;
  db: string;
  table: string;
  schema?: string;
  d: Ddl;
}

function ColumnsSection({ s, db, table, schema, d, isTable }: SectionProps & { isTable: boolean }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const navigate = useNavigate();
  const e = server.engine;
  const [sel, setSel] = useState<string[]>([]);
  const [addN, setAddN] = useState(1);
  const [addPos, setAddPos] = useState('end');
  const [moving, setMoving] = useState<string[] | null>(null);
  const colsPage = (query: string) => {
    const base = paths.table(server.id, db, table, 'structure', schema).replace('/structure', '/columns');
    return `${base}${schema ? '&' : '?'}${query}`;
  };
  const idx = (kind: IndexKind, cols: string[]) =>
    d.run((p) =>
      ddl.createIndex(server.id, db, table, schema, {
        kind,
        columns: cols.map((name) => ({ name })),
        preview: p,
      }),
    );
  const drop = (cols: string[]) =>
    d.run((p) => ddl.dropColumns(server.id, db, table, schema, cols, p), { confirm: true });
  const distinct = (c: string) => {
    const sql = `SELECT ${quote(e, c)}, COUNT(*) AS ${quote(e, 'Count')} FROM ${quote(e, table)} GROUP BY ${quote(e, c)} ORDER BY ${quote(e, c)}`;
    const base = paths.table(server.id, db, table, 'sql', schema);
    navigate(`${base}${base.includes('?') ? '&' : '?'}sql=${encodeURIComponent(sql)}&run=1`);
  };
  const toggle = (n: string) => setSel(sel.includes(n) ? sel.filter((x) => x !== n) : [...sel, n]);
  const kinds: IndexKind[] =
    e === 'mysql'
      ? ['PRIMARY', 'UNIQUE', 'INDEX', 'FULLTEXT', 'SPATIAL']
      : e === 'postgres'
        ? ['PRIMARY', 'UNIQUE', 'INDEX']
        : ['UNIQUE', 'INDEX'];
  const label = (k: IndexKind) =>
    t(
      `struct.actions.${k === 'PRIMARY' ? 'primary' : k === 'UNIQUE' ? 'unique' : k === 'INDEX' ? 'index' : k === 'FULLTEXT' ? 'fulltext' : 'spatial'}`,
    );

  return (
    <>
      <table className="data">
        <thead>
          <tr>
            {isTable ? <th /> : null}
            <th>#</th>
            <th>{t('columns.name')}</th>
            <th>{t('columns.type')}</th>
            {e !== 'sqlite' ? <th>{t('columns.collation')}</th> : null}
            <th>{t('columns.null')}</th>
            <th>{t('columns.default')}</th>
            {e !== 'sqlite' ? <th>{t('columns.comment')}</th> : null}
            <th>{t('columns.extra')}</th>
            {isTable ? <th>{t('structure.action')}</th> : null}
          </tr>
        </thead>
        <tbody>
          {s.columns.map((c) => (
            <tr key={c.name} className={sel.includes(c.name) ? 'marked' : undefined}>
              {isTable ? (
                <td>
                  <input
                    type="checkbox"
                    aria-label={c.name}
                    checked={sel.includes(c.name)}
                    onChange={() => toggle(c.name)}
                  />
                </td>
              ) : null}
              <td className="num">{c.position}</td>
              <td>
                <span className={c.primaryKey ? 'pk' : undefined}>
                  {c.name} {c.primaryKey ? <Icon name="key" title={t('columns.primary')} size={12} /> : null}
                </span>
              </td>
              <td>
                <code>{c.type}</code>
              </td>
              {e !== 'sqlite' ? <td>{c.collation ?? ''}</td> : null}
              <td>{c.nullable ? t('columns.yes') : t('columns.no')}</td>
              <td>
                {c.default === null ? (
                  <em>{c.nullable ? 'NULL' : t('columns.none')}</em>
                ) : (
                  <code>{c.default}</code>
                )}
              </td>
              {e !== 'sqlite' ? <td>{c.comment ?? ''}</td> : null}
              <td>{c.extra ?? ''}</td>
              {isTable ? (
                <td className="row-actions">
                  <Link to={colsPage(`mode=edit&cols=${encodeURIComponent(c.name)}`)}>
                    {t('struct.actions.change')}
                  </Link>
                  <button type="button" className="link-button danger" onClick={() => void drop([c.name])}>
                    {t('struct.actions.drop')}
                  </button>
                  {kinds.map((k) => (
                    <button
                      key={k}
                      type="button"
                      className="link-button"
                      onClick={() => void idx(k, [c.name])}
                    >
                      {label(k)}
                    </button>
                  ))}
                  <button type="button" className="link-button" onClick={() => distinct(c.name)}>
                    {t('struct.actions.distinct')}
                  </button>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>

      {isTable ? (
        <div className="struct-toolbar">
          <div className="grid-bulk">
            <span>{t('grid.withSelected')}</span>
            <button
              type="button"
              disabled={!sel.length}
              onClick={() => navigate(colsPage(`mode=edit&cols=${sel.map(encodeURIComponent).join(',')}`))}
            >
              {t('struct.actions.change')}
            </button>
            <button type="button" disabled={!sel.length} onClick={() => void drop(sel)}>
              {t('struct.actions.drop')}
            </button>
            {kinds.map((k) => (
              <button key={k} type="button" disabled={!sel.length} onClick={() => void idx(k, sel)}>
                {label(k)}
              </button>
            ))}
          </div>
          <div className="grid-bulk">
            <span>{t('struct.add')}</span>
            <input
              type="number"
              min={1}
              max={50}
              value={addN}
              aria-label={t('dbstruct.columns')}
              onChange={(ev) => setAddN(Math.max(1, Number(ev.target.value) || 1))}
              style={{ width: 56 }}
            />
            <span>{t('struct.columnsAt')}</span>
            {e === 'mysql' ? (
              <select value={addPos} aria-label="position" onChange={(ev) => setAddPos(ev.target.value)}>
                <option value="end">{t('struct.positions.end')}</option>
                <option value="first">{t('struct.positions.first')}</option>
                {s.columns.map((c) => (
                  <option key={c.name} value={`after:${c.name}`}>
                    {t('struct.positions.after', { col: c.name })}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              className="btn-primary"
              onClick={() => navigate(colsPage(`mode=add&n=${addN}&pos=${encodeURIComponent(addPos)}`))}
            >
              {t('ddl.go')}
            </button>
            {e === 'mysql' ? (
              <button type="button" onClick={() => setMoving(s.columns.map((c) => c.name))}>
                {t('struct.move')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {moving ? (
        <fieldset className="panel">
          <legend>{t('struct.move')}</legend>
          <p className="help">{t('struct.moveHelp')}</p>
          <ol className="move-list">
            {moving.map((n, i) => (
              <li key={n}>
                <button
                  type="button"
                  aria-label={`${t('struct.up')} ${n}`}
                  disabled={i === 0}
                  onClick={() => setMoving(swap(moving, i, i - 1))}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label={`${t('struct.down')} ${n}`}
                  disabled={i === moving.length - 1}
                  onClick={() => setMoving(swap(moving, i, i + 1))}
                >
                  ▼
                </button>{' '}
                {n}
              </li>
            ))}
          </ol>
          <div className="form-actions">
            <button type="button" onClick={() => setMoving(null)}>
              {t('ddl.back')}
            </button>{' '}
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                void d.run((p) => ddl.orderColumns(server.id, db, table, schema, moving, p), {
                  onDone: () => setMoving(null),
                })
              }
            >
              {t('ddl.save')}
            </button>
          </div>
        </fieldset>
      ) : null}
    </>
  );
}

const swap = (a: string[], i: number, j: number) => {
  const b = [...a];
  [b[i], b[j]] = [b[j]!, b[i]!];
  return b;
};

function IndexesSection({ s, db, table, schema, d }: SectionProps) {
  const { t, i18n } = useTranslation();
  const server = useCurrentServer()!;
  const e = server.engine;
  const [kind, setKind] = useState<IndexKind>('INDEX');
  const [name, setName] = useState('');
  const [cols, setCols] = useState<{ name: string; length: string }[]>([
    { name: s.columns[0]?.name ?? '', length: '' },
  ]);
  const [method, setMethod] = useState('');
  const kinds: IndexKind[] =
    e === 'mysql'
      ? ['PRIMARY', 'UNIQUE', 'INDEX', 'FULLTEXT', 'SPATIAL']
      : e === 'postgres'
        ? ['PRIMARY', 'UNIQUE', 'INDEX']
        : ['UNIQUE', 'INDEX'];
  const methods =
    e === 'mysql'
      ? ['', 'BTREE', 'HASH']
      : e === 'postgres'
        ? ['', 'btree', 'hash', 'gin', 'gist', 'brin']
        : [];
  return (
    <fieldset className="panel">
      <legend>{t('struct.indexes')}</legend>
      {s.indexes.length === 0 ? <p className="help">{t('struct.noIndex')}</p> : null}
      {s.indexes.length ? (
        <table className="data">
          <thead>
            <tr>
              <th>{t('struct.indexName')}</th>
              <th>{t('struct.indexType')}</th>
              {e !== 'sqlite' ? <th>{t('struct.indexMethod')}</th> : null}
              <th>{t('struct.indexColumns')}</th>
              {e === 'mysql' ? <th>{t('struct.cardinality')}</th> : null}
              <th>{t('structure.action')}</th>
            </tr>
          </thead>
          <tbody>
            {s.indexes.map((ix) => (
              <tr key={ix.name}>
                <td>{ix.name}</td>
                <td>{ix.kind}</td>
                {e !== 'sqlite' ? <td>{ix.method ?? ''}</td> : null}
                <td>{ix.columns.map((c) => (c.length ? `${c.name} (${c.length})` : c.name)).join(', ')}</td>
                {e === 'mysql' ? (
                  <td className="num">{formatNumber(ix.cardinality, i18n.language)}</td>
                ) : null}
                <td className="row-actions">
                  {e !== 'sqlite' && ix.kind !== 'PRIMARY' ? (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => {
                        const next = window.prompt(t('struct.newName'), ix.name);
                        if (next && next !== ix.name)
                          void d.run((p) => ddl.renameIndex(server.id, db, table, schema, ix.name, next, p));
                      }}
                    >
                      {t('struct.rename')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="link-button danger"
                    onClick={() =>
                      void d.run((p) => ddl.dropIndex(server.id, db, table, schema, ix.name, p), {
                        confirm: true,
                      })
                    }
                  >
                    {t('struct.actions.drop')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <details>
        <summary>{t('struct.createIndex')}</summary>
        <div className="form-row">
          <label htmlFor="ix-name">{t('struct.indexName')}</label>
          <input
            id="ix-name"
            value={name}
            onChange={(ev) => setName(ev.target.value)}
            disabled={kind === 'PRIMARY' && e === 'mysql'}
          />
          <label htmlFor="ix-kind">{t('struct.indexType')}</label>
          <select id="ix-kind" value={kind} onChange={(ev) => setKind(ev.target.value as IndexKind)}>
            {kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          {methods.length ? (
            <>
              <label htmlFor="ix-method">{t('struct.indexMethod')}</label>
              <select id="ix-method" value={method} onChange={(ev) => setMethod(ev.target.value)}>
                {methods.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </>
          ) : null}
        </div>
        {cols.map((c, i) => (
          <div className="form-row" key={i}>
            <label>{t('struct.indexColumns')}</label>
            <select
              value={c.name}
              aria-label={`${t('struct.indexColumns')} ${i + 1}`}
              onChange={(ev) => setCols(cols.map((x, j) => (j === i ? { ...x, name: ev.target.value } : x)))}
            >
              {s.columns.map((col) => (
                <option key={col.name}>{col.name}</option>
              ))}
            </select>
            {e === 'mysql' ? (
              <input
                aria-label={`${t('struct.prefix')} ${i + 1}`}
                placeholder={t('struct.prefix')}
                size={5}
                value={c.length}
                onChange={(ev) =>
                  setCols(
                    cols.map((x, j) => (j === i ? { ...x, length: ev.target.value.replace(/\D/g, '') } : x)),
                  )
                }
              />
            ) : null}
            {i === cols.length - 1 ? (
              <button
                type="button"
                onClick={() => setCols([...cols, { name: s.columns[0]?.name ?? '', length: '' }])}
              >
                +
              </button>
            ) : null}
          </div>
        ))}
        <div className="form-actions">
          <button
            type="button"
            className="btn-primary"
            onClick={() =>
              void d.run((p) =>
                ddl.createIndex(server.id, db, table, schema, {
                  kind,
                  name: name || undefined,
                  method: method || undefined,
                  columns: cols.map((c) => ({ name: c.name, length: c.length ? Number(c.length) : null })),
                  preview: p,
                }),
              )
            }
          >
            {t('ddl.go')}
          </button>
        </div>
      </details>
    </fieldset>
  );
}

const ACTIONS: FkAction[] = ['RESTRICT', 'CASCADE', 'SET NULL', 'NO ACTION', 'SET DEFAULT'];

function RelationsSection({ s, db, table, schema, d }: SectionProps) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const tables = useQuery({
    queryKey: ['nav', server.id, 'tables', db, schema ?? ''],
    queryFn: () => api.tables(server.id, db, schema),
  });
  const [refTable, setRefTable] = useState('');
  const refCols = useQuery({
    queryKey: ['nav', server.id, 'columns', db, schema ?? '', refTable],
    queryFn: () => api.columns(server.id, db, refTable, schema),
    enabled: Boolean(refTable),
  });
  const [form, setForm] = useState({
    name: '',
    column: s.columns[0]?.name ?? '',
    refColumn: '',
    onDelete: 'RESTRICT' as FkAction,
    onUpdate: 'RESTRICT' as FkAction,
  });
  return (
    <fieldset className="panel">
      <legend>{t('struct.relations')}</legend>
      {s.foreignKeys.length === 0 ? <p className="help">{t('struct.noFk')}</p> : null}
      {s.foreignKeys.length ? (
        <table className="data">
          <thead>
            <tr>
              <th>{t('struct.fkName')}</th>
              <th>{t('struct.fkColumns')}</th>
              <th>{t('struct.fkRef')}</th>
              <th>{t('struct.fkRefColumns')}</th>
              <th>{t('struct.onDelete')}</th>
              <th>{t('struct.onUpdate')}</th>
              <th>{t('structure.action')}</th>
            </tr>
          </thead>
          <tbody>
            {s.foreignKeys.map((fk) => (
              <tr key={fk.name}>
                <td>{fk.name}</td>
                <td>{fk.columns.join(', ')}</td>
                <td>{[fk.refDb, fk.refSchema, fk.refTable].filter(Boolean).join('.')}</td>
                <td>{fk.refColumns.join(', ')}</td>
                <td>{fk.onDelete}</td>
                <td>{fk.onUpdate}</td>
                <td>
                  <button
                    type="button"
                    className="link-button danger"
                    onClick={() =>
                      void d.run((p) => ddl.dropForeignKey(server.id, db, table, schema, fk.name, p), {
                        confirm: true,
                      })
                    }
                  >
                    {t('struct.actions.drop')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <details>
        <summary>{t('struct.addFk')}</summary>
        <div className="form-row">
          {server.engine !== 'sqlite' ? (
            <>
              <label htmlFor="fk-name">{t('struct.fkName')}</label>
              <input
                id="fk-name"
                value={form.name}
                onChange={(ev) => setForm({ ...form, name: ev.target.value })}
              />
            </>
          ) : null}
          <label htmlFor="fk-col">{t('struct.fkColumns')}</label>
          <select
            id="fk-col"
            value={form.column}
            onChange={(ev) => setForm({ ...form, column: ev.target.value })}
          >
            {s.columns.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="form-row">
          <label htmlFor="fk-table">{t('struct.fkRef')}</label>
          <select id="fk-table" value={refTable} onChange={(ev) => setRefTable(ev.target.value)}>
            <option value="" />
            {(tables.data ?? [])
              .filter((x) => x.kind === 'table')
              .map((x) => (
                <option key={x.name} value={x.name}>
                  {x.name}
                </option>
              ))}
          </select>
          <label htmlFor="fk-refcol">{t('struct.fkRefColumns')}</label>
          <select
            id="fk-refcol"
            value={form.refColumn}
            onChange={(ev) => setForm({ ...form, refColumn: ev.target.value })}
          >
            <option value="" />
            {(refCols.data ?? []).map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="form-row">
          {(['onDelete', 'onUpdate'] as const).map((k) => (
            <label key={k}>
              {t(`struct.${k}`)}{' '}
              <select
                value={form[k]}
                onChange={(ev) => setForm({ ...form, [k]: ev.target.value as FkAction })}
              >
                {ACTIONS.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
        {server.engine === 'sqlite' ? <p className="help">{t('ddl.rebuild')}</p> : null}
        <div className="form-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={!refTable || !form.refColumn}
            onClick={() =>
              void d.run((p) =>
                ddl.addForeignKey(server.id, db, table, schema, {
                  name: form.name || undefined,
                  columns: [form.column],
                  refTable,
                  refColumns: [form.refColumn],
                  onDelete: form.onDelete,
                  onUpdate: form.onUpdate,
                  preview: p,
                }),
              )
            }
          >
            {t('ddl.go')}
          </button>
        </div>
      </details>
    </fieldset>
  );
}

function InfoSection({ s }: { s: Structure }) {
  const { t, i18n } = useTranslation();
  const dd = s.detail;
  const bytes = (n?: number | null) => formatBytes(n ?? null, i18n.language);
  return (
    <fieldset className="panel struct-info">
      <legend>{t('struct.info')}</legend>
      {dd.dataLength !== undefined && dd.dataLength !== null ? (
        <table className="data compact">
          <caption>{t('struct.space')}</caption>
          <tbody>
            <tr>
              <th>{t('struct.data')}</th>
              <td className="num">{bytes(dd.dataLength)}</td>
            </tr>
            <tr>
              <th>{t('struct.index')}</th>
              <td className="num">{bytes(dd.indexLength)}</td>
            </tr>
            {dd.dataFree ? (
              <tr>
                <th>{t('struct.overhead')}</th>
                <td className="num">{bytes(dd.dataFree)}</td>
              </tr>
            ) : null}
            <tr>
              <th>{t('struct.total')}</th>
              <td className="num">{bytes((dd.dataLength ?? 0) + (dd.indexLength ?? 0))}</td>
            </tr>
          </tbody>
        </table>
      ) : null}
      <table className="data compact">
        <caption>{t('struct.stats')}</caption>
        <tbody>
          {dd.rowFormat ? (
            <tr>
              <th>{t('struct.format')}</th>
              <td>{dd.rowFormat}</td>
            </tr>
          ) : null}
          {dd.collation ? (
            <tr>
              <th>{t('columns.collation')}</th>
              <td>{dd.collation}</td>
            </tr>
          ) : null}
          <tr>
            <th>{t('struct.rows')}</th>
            <td className="num">{formatNumber(dd.rows, i18n.language)}</td>
          </tr>
          {dd.autoIncrement ? (
            <tr>
              <th>{t('struct.nextAi')}</th>
              <td className="num">{formatNumber(dd.autoIncrement, i18n.language)}</td>
            </tr>
          ) : null}
          {dd.createTime ? (
            <tr>
              <th>{t('struct.created')}</th>
              <td>{dd.createTime}</td>
            </tr>
          ) : null}
          {dd.updateTime ? (
            <tr>
              <th>{t('struct.updated')}</th>
              <td>{dd.updateTime}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </fieldset>
  );
}

function ShowCreate(props: { srv: string; db: string; table: string; schema?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['structure', props.srv, props.db, props.schema ?? '', props.table, 'create'],
    queryFn: () => ddl.showCreate(props.srv, props.db, props.table, props.schema),
    enabled: open,
  });
  return (
    <details className="panel" onToggle={(ev) => setOpen((ev.target as HTMLDetailsElement).open)}>
      <summary>{t('struct.showCreate')}</summary>
      {q.isLoading ? <Loading /> : null}
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {q.data ? <pre className="sql-box">{q.data}</pre> : null}
    </details>
  );
}
