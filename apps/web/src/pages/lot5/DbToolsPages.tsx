import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api } from '../../api';
import {
  lot5,
  type CentralColumn,
  type ColumnTransform,
  type DependencyCheck,
  type TrackingVersion,
} from '../../api5';
import { DataTable, useAdminAction } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { paths } from '../../routes';
import { TRANSFORMS } from '../../transformations';
import { Field, SqlBlock, usePlace } from './common';

// =================================================================== Colonnes centrales

const emptyCentral = (): CentralColumn => ({
  name: '',
  type: 'VARCHAR',
  length: '255',
  default: null,
  nullable: true,
  extra: '',
  comment: '',
});

/** Onglet « Colonnes centrales » : liste de colonnes de référence réutilisables dans la base. */
export function CentralColumnsPage() {
  const { t } = useTranslation();
  const { srv, db, schema } = usePlace();
  const qc = useQueryClient();
  const key = ['l5', srv, 'central', db, schema ?? ''];
  const q = useQuery({ queryKey: key, queryFn: () => lot5.central(srv, db, schema) });
  const tables = useQuery({
    queryKey: ['nav', srv, 'tables', db, schema ?? ''],
    queryFn: () => api.tables(srv, db, schema),
  });
  const [list, setList] = useState<CentralColumn[] | null>(null);
  const [fromTable, setFromTable] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const rows = list ?? q.data ?? [];
  const edit = (i: number, patch: Partial<CentralColumn>) =>
    setList(rows.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const save = async (cols: CentralColumn[]) => {
    setError(null);
    setMsg(null);
    try {
      await lot5.saveCentral(
        srv,
        db,
        cols.filter((c) => c.name.trim()),
        schema,
      );
      setList(null);
      setMsg(t('l5.central.saved'));
      await qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      setError(err);
    }
  };

  if (q.isLoading) return <Loading />;
  return (
    <section className="admin-page">
      <h2>
        <Icon name="column" /> {t('tabs.central')}
      </h2>
      <p className="help">{t('l5.central.help')}</p>
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {error ? <ErrorMessage error={error} /> : null}
      {msg ? <Message kind="success">{msg}</Message> : null}
      <fieldset className="panel">
        <legend>{t('l5.central.addFromTable')}</legend>
        <div className="form-row">
          <select
            aria-label={t('l5.common.table')}
            value={fromTable}
            onChange={(e) => setFromTable(e.target.value)}
          >
            <option value="" />
            {(tables.data ?? []).map((tb) => (
              <option key={tb.name}>{tb.name}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={!fromTable}
            onClick={async () => {
              setError(null);
              try {
                const r = await lot5.centralFromTables(srv, db, [fromTable], undefined, schema);
                setMsg(t('l5.central.added', { count: r.added }));
                setList(null);
                await qc.invalidateQueries({ queryKey: key });
              } catch (err) {
                setError(err);
              }
            }}
          >
            {t('l5.central.addAll')}
          </button>
        </div>
      </fieldset>
      <div className="grid-scroll">
        <table className="data">
          <thead>
            <tr>
              <th>{t('l5.common.name')}</th>
              <th>{t('l5.common.type')}</th>
              <th>{t('l5.central.length')}</th>
              <th>{t('l5.central.default')}</th>
              <th>NULL</th>
              <th>{t('l5.central.extra')}</th>
              <th>{t('l5.common.comment')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((c, i) => (
              <tr key={i}>
                <td>
                  <input
                    aria-label={t('l5.common.name')}
                    value={c.name}
                    onChange={(e) => edit(i, { name: e.target.value })}
                  />
                </td>
                <td>
                  <input
                    aria-label={t('l5.common.type')}
                    className="short-input"
                    value={c.type}
                    onChange={(e) => edit(i, { type: e.target.value })}
                  />
                </td>
                <td>
                  <input
                    aria-label={t('l5.central.length')}
                    className="short-input"
                    value={c.length ?? ''}
                    onChange={(e) => edit(i, { length: e.target.value })}
                  />
                </td>
                <td>
                  <input
                    aria-label={t('l5.central.default')}
                    value={c.default ?? ''}
                    placeholder="NULL"
                    onChange={(e) => edit(i, { default: e.target.value === '' ? null : e.target.value })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label="NULL"
                    checked={c.nullable}
                    onChange={(e) => edit(i, { nullable: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    aria-label={t('l5.central.extra')}
                    className="short-input"
                    value={c.extra ?? ''}
                    onChange={(e) => edit(i, { extra: e.target.value })}
                  />
                </td>
                <td>
                  <input
                    aria-label={t('l5.common.comment')}
                    value={c.comment ?? ''}
                    onChange={(e) => edit(i, { comment: e.target.value })}
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setList(rows.filter((_, j) => j !== i))}
                  >
                    {t('l5.common.remove')}
                  </button>
                </td>
              </tr>
            ))}
            {!rows.length ? (
              <tr>
                <td colSpan={8} className="muted">
                  {t('l5.central.none')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <div className="form-actions">
        <button type="button" onClick={() => setList([...rows, emptyCentral()])}>
          {t('l5.central.addRow')}
        </button>
        <button type="button" className="btn-primary" disabled={!list} onClick={() => void save(rows)}>
          {t('l5.common.save')}
        </button>
      </div>
    </section>
  );
}

// =================================================================== Suivi

/** Onglet « Suivi » de la base : tables suivies et non suivies. */
export function TrackingDbPage() {
  const { t, i18n } = useTranslation();
  const { srv, db, schema } = usePlace();
  const qc = useQueryClient();
  const key = ['l5', srv, 'tracking', db, schema ?? ''];
  const q = useQuery({ queryKey: key, queryFn: () => lot5.tracking(srv, db, schema) });
  const action = useAdminAction();
  const [sel, setSel] = useState<string[]>([]);
  const reload = () => void qc.invalidateQueries({ queryKey: ['l5', srv, 'tracking'] });
  if (q.isLoading) return <Loading />;
  const d = q.data;
  return (
    <section className="admin-page">
      <h2>
        <Icon name="clock" /> {t('tabs.tracking')}
      </h2>
      <p className="help">{t('l5.tracking.help')}</p>
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {action.feedback}
      {d ? (
        <>
          <h3>{t('l5.tracking.tracked')}</h3>
          <DataTable
            rows={d.tracked}
            rowKey={(r) => r.table}
            empty={t('l5.tracking.noneTracked')}
            columns={[
              {
                key: 'table',
                label: t('l5.common.table'),
                render: (r) =>
                  r.exists ? (
                    <strong>{r.table}</strong>
                  ) : (
                    <del title={t('l5.tracking.dropped')}>{r.table}</del>
                  ),
              },
              { key: 'version', label: t('l5.tracking.lastVersion'), num: true },
              {
                key: 'createdAt',
                label: t('l5.tracking.created'),
                render: (r) => new Date(r.createdAt).toLocaleString(i18n.language),
              },
              {
                key: 'updatedAt',
                label: t('l5.tracking.updated'),
                render: (r) => new Date(r.updatedAt).toLocaleString(i18n.language),
              },
              { key: 'entries', label: t('l5.tracking.entries'), num: true },
              {
                key: 'active',
                label: t('l5.events.status'),
                render: (r) => (r.active ? t('l5.tracking.active') : t('l5.tracking.inactive')),
              },
              {
                key: 'actions',
                label: t('l5.common.action'),
                render: (r) => (
                  <span className="row-actions">
                    <Link to={paths.table(srv, db, r.table, 'tracking', schema)}>
                      {t('l5.tracking.versions')}
                    </Link>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        void action.run(() => lot5.deleteTracking(srv, db, r.table, undefined, schema), {
                          confirm: t('l5.tracking.confirmDelete', { table: r.table }),
                          onDone: reload,
                        })
                      }
                    >
                      {t('l5.tracking.deleteData')}
                    </button>
                  </span>
                ),
              },
            ]}
          />
          <h3>{t('l5.tracking.untracked')}</h3>
          <table className="data">
            <tbody>
              {d.untracked.map((tb) => (
                <tr key={tb}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={tb}
                      checked={sel.includes(tb)}
                      onChange={(e) => setSel(e.target.checked ? [...sel, tb] : sel.filter((x) => x !== tb))}
                    />
                  </td>
                  <td>{tb}</td>
                  <td>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        void action.run(
                          () =>
                            lot5.trackingAction(
                              srv,
                              db,
                              tb,
                              { action: 'create', ddl: true, dml: true },
                              schema,
                            ),
                          { onDone: reload, message: t('l5.tracking.started', { table: tb }) },
                        )
                      }
                    >
                      {t('l5.tracking.track')}
                    </button>
                  </td>
                </tr>
              ))}
              {!d.untracked.length ? (
                <tr>
                  <td className="muted">{t('l5.tracking.allTracked')}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {sel.length ? (
            <div className="grid-bulk">
              <button
                type="button"
                onClick={() =>
                  void action.run(
                    async () => {
                      for (const tb of sel)
                        await lot5.trackingAction(
                          srv,
                          db,
                          tb,
                          { action: 'create', ddl: true, dml: true },
                          schema,
                        );
                    },
                    {
                      onDone: () => (setSel([]), reload()),
                      message: t('l5.tracking.startedMany', { count: sel.length }),
                    },
                  )
                }
              >
                {t('l5.tracking.trackSelected')}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** Onglet « Suivi » de la table : versions, rapport, instantané de structure, export SQL. */
export function TrackingTablePage() {
  const { t, i18n } = useTranslation();
  const { srv, db, schema, table } = usePlace();
  const qc = useQueryClient();
  const key = ['l5', srv, 'tracking', db, schema ?? '', table];
  const q = useQuery({ queryKey: key, queryFn: () => lot5.versions(srv, db, table!, schema) });
  const action = useAdminAction();
  const [ddl, setDdl] = useState(true);
  const [dml, setDml] = useState(true);
  const [report, setReport] = useState<TrackingVersion | null>(null);
  const [filter, setFilter] = useState({ kind: 'all', user: '', from: '', to: '' });
  const reload = () => void qc.invalidateQueries({ queryKey: ['l5', srv, 'tracking'] });
  if (q.isLoading) return <Loading />;
  const versions = q.data ?? [];
  const entries = (report?.log ?? []).filter(
    (e) =>
      (filter.kind === 'all' || e.kind === filter.kind) &&
      (!filter.user || e.user.includes(filter.user)) &&
      (!filter.from || e.at >= filter.from) &&
      (!filter.to || e.at <= `${filter.to}T23:59:59`),
  );
  const exportSql = () => {
    const text = entries.map((e) => `-- ${e.at} ${e.user}\n${e.sql};`).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text + '\n'], { type: 'application/sql' }));
    a.download = `${table}-suivi-v${report?.version}.sql`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <section className="admin-page">
      <h2>
        <Icon name="clock" /> {t('l5.tracking.tableTitle', { table })}
      </h2>
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {action.feedback}
      <DataTable<TrackingVersion>
        rows={versions}
        rowKey={(v) => String(v.version)}
        empty={t('l5.tracking.notTracked')}
        columns={[
          { key: 'version', label: t('l5.tracking.version'), num: true },
          {
            key: 'createdAt',
            label: t('l5.tracking.created'),
            render: (v) => new Date(v.createdAt).toLocaleString(i18n.language),
          },
          {
            key: 'updatedAt',
            label: t('l5.tracking.updated'),
            render: (v) => new Date(v.updatedAt).toLocaleString(i18n.language),
          },
          {
            key: 'kinds',
            label: t('l5.tracking.statements'),
            render: (v) => [v.ddl ? 'DDL' : '', v.dml ? 'DML' : ''].filter(Boolean).join(', '),
          },
          {
            key: 'log',
            label: t('l5.tracking.entries'),
            num: true,
            value: (v) => v.log.length,
            render: (v) => String(v.log.length),
          },
          {
            key: 'active',
            label: t('l5.events.status'),
            render: (v) => (v.active ? t('l5.tracking.active') : t('l5.tracking.inactive')),
          },
          {
            key: 'actions',
            label: t('l5.common.action'),
            render: (v) => (
              <span className="row-actions">
                <button type="button" className="link-button" onClick={() => setReport(v)}>
                  {t('l5.tracking.report')}
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() =>
                    void action.run(
                      () =>
                        lot5.trackingAction(
                          srv,
                          db,
                          table!,
                          { action: v.active ? 'deactivate' : 'activate', version: v.version },
                          schema,
                        ),
                      { onDone: reload },
                    )
                  }
                >
                  {v.active ? t('l5.tracking.deactivate') : t('l5.tracking.activate')}
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() =>
                    void action.run(() => lot5.deleteTracking(srv, db, table!, v.version, schema), {
                      confirm: t('l5.tracking.confirmDeleteVersion', { version: v.version }),
                      onDone: () => (setReport(null), reload()),
                    })
                  }
                >
                  {t('l5.common.drop')}
                </button>
              </span>
            ),
          },
        ]}
      />
      <fieldset className="panel">
        <legend>{versions.length ? t('l5.tracking.newVersion') : t('l5.tracking.startTracking')}</legend>
        <label className="inline-check">
          <input type="checkbox" checked={ddl} onChange={(e) => setDdl(e.target.checked)} />{' '}
          {t('l5.tracking.ddl')}
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={dml} onChange={(e) => setDml(e.target.checked)} />{' '}
          {t('l5.tracking.dml')}
        </label>
        <button
          type="button"
          disabled={!ddl && !dml}
          onClick={() =>
            void action.run(
              () => lot5.trackingAction(srv, db, table!, { action: 'create', ddl, dml }, schema),
              { onDone: reload },
            )
          }
        >
          {versions.length ? t('l5.tracking.createVersion') : t('l5.tracking.track')}
        </button>
      </fieldset>
      {report ? (
        <fieldset className="panel">
          <legend>{t('l5.tracking.reportTitle', { version: report.version })}</legend>
          <details>
            <summary>{t('l5.tracking.snapshot')}</summary>
            <SqlBlock sql={report.createSql} />
          </details>
          <div className="form-row">
            <select
              aria-label={t('l5.tracking.statements')}
              value={filter.kind}
              onChange={(e) => setFilter({ ...filter, kind: e.target.value })}
            >
              <option value="all">DDL + DML</option>
              <option value="ddl">DDL</option>
              <option value="dml">DML</option>
            </select>
            <input
              aria-label={t('l5.tracking.user')}
              placeholder={t('l5.tracking.user')}
              value={filter.user}
              onChange={(e) => setFilter({ ...filter, user: e.target.value })}
            />
            <input
              type="date"
              aria-label={t('l5.tracking.from')}
              value={filter.from}
              onChange={(e) => setFilter({ ...filter, from: e.target.value })}
            />
            <input
              type="date"
              aria-label={t('l5.tracking.to')}
              value={filter.to}
              onChange={(e) => setFilter({ ...filter, to: e.target.value })}
            />
            <button type="button" disabled={!entries.length} onClick={exportSql}>
              {t('l5.tracking.exportSql')}
            </button>
          </div>
          <table className="data">
            <thead>
              <tr>
                <th>{t('l5.tracking.date')}</th>
                <th>{t('l5.tracking.user')}</th>
                <th>{t('l5.common.type')}</th>
                <th>SQL</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e, i) => (
                <tr key={i}>
                  <td>{new Date(e.at).toLocaleString(i18n.language)}</td>
                  <td>{e.user}</td>
                  <td>{e.kind.toUpperCase()}</td>
                  <td>
                    <code>{e.sql}</code>
                  </td>
                </tr>
              ))}
              {!entries.length ? (
                <tr>
                  <td colSpan={4} className="muted">
                    {t('l5.tracking.noEntries')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </fieldset>
      ) : null}
    </section>
  );
}

// =================================================================== Transformations

/** Page « Transformations d'affichage » d'une table (depuis l'onglet Structure). */
export function TransformationsPage() {
  const { t } = useTranslation();
  const { srv, db, schema, table } = usePlace();
  const qc = useQueryClient();
  const cols = useQuery({
    queryKey: ['nav', srv, 'columns', db, schema ?? '', table],
    queryFn: () => api.columns(srv, db, table!, schema),
  });
  const key = ['l5', srv, 'transformations', db, schema ?? '', table];
  const q = useQuery({ queryKey: key, queryFn: () => lot5.transformations(srv, db, table!, schema) });
  const [edit, setEdit] = useState<Record<string, ColumnTransform> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const cur = edit ?? q.data ?? {};
  const set = (col: string, patch: Partial<ColumnTransform>) =>
    setEdit({ ...cur, [col]: { transformation: '', options: '', ...cur[col], ...patch } });
  if (cols.isLoading || q.isLoading) return <Loading />;
  return (
    <section className="admin-page">
      <h2>
        <Icon name="view" /> {t('l5.transform.title', { table })}
      </h2>
      <p className="help">{t('l5.transform.help')}</p>
      {error ? <ErrorMessage error={error} /> : null}
      {msg ? <Message kind="success">{msg}</Message> : null}
      <table className="data">
        <thead>
          <tr>
            <th>{t('l5.qbe.column')}</th>
            <th>{t('l5.common.type')}</th>
            <th>{t('l5.transform.transformation')}</th>
            <th>{t('l5.transform.options')}</th>
          </tr>
        </thead>
        <tbody>
          {(cols.data ?? []).map((c) => {
            const v = cur[c.name];
            const def = TRANSFORMS.find((x) => x.id === v?.transformation);
            return (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td>{c.type}</td>
                <td>
                  <select
                    aria-label={`${t('l5.transform.transformation')} ${c.name}`}
                    value={v?.transformation ?? ''}
                    onChange={(e) => set(c.name, { transformation: e.target.value })}
                  >
                    <option value="" />
                    {TRANSFORMS.map((x) => (
                      <option key={x.id} value={x.id}>
                        {t(`l5.transform.kinds.${x.id}`)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    className="wide-input"
                    aria-label={`${t('l5.transform.options')} ${c.name}`}
                    placeholder={def?.options}
                    value={v?.options ?? ''}
                    onChange={(e) => set(c.name, { options: e.target.value })}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="form-actions">
        <Link to={paths.table(srv, db, table!, 'structure', schema)}>{t('l5.common.back')}</Link>
        <button
          type="button"
          className="btn-primary"
          disabled={!edit}
          onClick={async () => {
            setError(null);
            try {
              await lot5.saveTransformations(srv, db, table!, cur, schema);
              setEdit(null);
              setMsg(t('l5.transform.saved'));
              await qc.invalidateQueries({ queryKey: ['l5', srv, 'transformations'] });
            } catch (err) {
              setError(err);
            }
          }}
        >
          {t('l5.common.save')}
        </button>
      </div>
    </section>
  );
}

// =================================================================== Normalisation

/** Assistant de normalisation (1NF : clé primaire ; 2NF/3NF : décomposition selon une dépendance). */
export function NormalizePage() {
  const { t } = useTranslation();
  const { srv, db, schema, table, engine } = usePlace();
  const qc = useQueryClient();
  const cols = useQuery({
    queryKey: ['nav', srv, 'columns', db, schema ?? '', table],
    queryFn: () => api.columns(srv, db, table!, schema),
  });
  const [pkName, setPkName] = useState('id');
  const [det, setDet] = useState<string[]>([]);
  const [deps, setDeps] = useState<string[]>([]);
  const [newTable, setNewTable] = useState('');
  const [fk, setFk] = useState(true);
  const [check, setCheck] = useState<DependencyCheck | null>(null);
  const [preview, setPreview] = useState<{ sql: string[]; notes?: string[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);
  if (cols.isLoading) return <Loading />;
  const names = (cols.data ?? []).map((c) => c.name);
  const hasPk = (cols.data ?? []).some((c) => c.primaryKey);
  const call = async <T,>(body: Record<string, unknown>) => lot5.normalize<T>(srv, db, table!, body, schema);
  const wrap = async (fn: () => Promise<void>) => {
    setError(null);
    setDone(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    }
  };
  const toggle = (list: string[], set: (v: string[]) => void, c: string, on: boolean) =>
    set(on ? [...list, c] : list.filter((x) => x !== c));
  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {t('l5.normalize.title', { table })}
      </h2>
      <p className="help">{t('l5.normalize.help')}</p>
      {error ? <ErrorMessage error={error} /> : null}
      {done ? <Message kind="success">{done}</Message> : null}
      <fieldset className="panel">
        <legend>{t('l5.normalize.step1')}</legend>
        {hasPk ? (
          <p>{t('l5.normalize.hasPk')}</p>
        ) : (
          <>
            <p>{t('l5.normalize.noPk')}</p>
            {engine === 'sqlite' ? (
              <p className="help">{t('l5.normalize.sqlitePk')}</p>
            ) : (
              <div className="form-row">
                <input
                  aria-label={t('l5.common.name')}
                  value={pkName}
                  onChange={(e) => setPkName(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() =>
                    void wrap(async () => {
                      const r = await call<{ sql: string[] }>({ action: 'primary', column: pkName });
                      setDone(r.sql.join(';\n'));
                      await qc.invalidateQueries({ queryKey: ['nav', srv] });
                    })
                  }
                >
                  {t('l5.normalize.addPk')}
                </button>
              </div>
            )}
          </>
        )}
        <p className="help">{t('l5.normalize.atomic')}</p>
      </fieldset>
      <fieldset className="panel">
        <legend>{t('l5.normalize.step2')}</legend>
        <p className="help">{t('l5.normalize.dependencyHelp')}</p>
        <div className="normalize-cols">
          <div>
            <h4>{t('l5.normalize.determinant')}</h4>
            {names.map((c) => (
              <label key={c} className="inline-check">
                <input
                  type="checkbox"
                  checked={det.includes(c)}
                  onChange={(e) => toggle(det, setDet, c, e.target.checked)}
                />{' '}
                {c}
              </label>
            ))}
          </div>
          <div>
            <h4>{t('l5.normalize.dependents')}</h4>
            {names
              .filter((c) => !det.includes(c))
              .map((c) => (
                <label key={c} className="inline-check">
                  <input
                    type="checkbox"
                    checked={deps.includes(c)}
                    onChange={(e) => toggle(deps, setDeps, c, e.target.checked)}
                  />{' '}
                  {c}
                </label>
              ))}
          </div>
        </div>
        <div className="form-actions">
          <button
            type="button"
            disabled={!det.length || !deps.length}
            onClick={() =>
              void wrap(async () =>
                setCheck(
                  await call<DependencyCheck>({ action: 'check', determinant: det, dependents: deps }),
                ),
              )
            }
          >
            {t('l5.normalize.check')}
          </button>
        </div>
        {check ? (
          <Message kind={check.holds ? 'success' : 'notice'}>
            {check.holds
              ? t('l5.normalize.holds', {
                  det: det.join(', '),
                  deps: deps.join(', '),
                  distinct: check.distinct,
                  rows: check.rows,
                })
              : t('l5.normalize.violated', { count: check.violations })}
          </Message>
        ) : null}
      </fieldset>
      <fieldset className="panel">
        <legend>{t('l5.normalize.step3')}</legend>
        <Field label={t('l5.normalize.newTable')}>
          <input
            value={newTable}
            onChange={(e) => setNewTable(e.target.value)}
            placeholder={det[0] ? `${det[0]}_ref` : ''}
          />
        </Field>
        {engine !== 'sqlite' ? (
          <Field label={t('l5.normalize.addFk')}>
            <input type="checkbox" checked={fk} onChange={(e) => setFk(e.target.checked)} />
          </Field>
        ) : null}
        <div className="form-actions">
          <button
            type="button"
            disabled={!det.length || !deps.length || !newTable.trim()}
            onClick={() =>
              void wrap(async () =>
                setPreview(
                  await call<{ sql: string[]; notes?: string[] }>({
                    action: 'decompose',
                    newTable: newTable.trim(),
                    determinant: det,
                    dependents: deps,
                    addForeignKey: fk,
                    preview: true,
                  }),
                ),
              )
            }
          >
            {t('l5.common.previewSql')}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!det.length || !deps.length || !newTable.trim()}
            onClick={() =>
              void wrap(async () => {
                if (check && !check.holds && !window.confirm(t('l5.normalize.confirmViolated'))) return;
                const r = await call<{ sql: string[]; notes?: string[] }>({
                  action: 'decompose',
                  newTable: newTable.trim(),
                  determinant: det,
                  dependents: deps,
                  addForeignKey: fk,
                });
                setPreview(null);
                setDone(
                  t('l5.normalize.done', { table: newTable.trim() }) +
                    (r.notes?.length ? `\n${r.notes.join('\n')}` : ''),
                );
                setDeps([]);
                await qc.invalidateQueries({ queryKey: ['nav', srv] });
              })
            }
          >
            {t('l5.normalize.decompose')}
          </button>
        </div>
        {preview ? (
          <>
            <SqlBlock sql={preview.sql.join(';\n') + ';'} />
            {preview.notes?.map((n) => (
              <p key={n} className="help">
                {n}
              </p>
            ))}
          </>
        ) : null}
      </fieldset>
      <p className="link-bar">
        <Link to={paths.table(srv, db, table!, 'structure', schema)}>‹ {t('l5.common.back')}</Link>
      </p>
    </section>
  );
}
