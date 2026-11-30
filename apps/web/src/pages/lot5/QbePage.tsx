import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api } from '../../api';
import { lot5, type QbeColumn, type QbeSpec } from '../../api5';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { paths } from '../../routes';
import { usePlace } from './common';

const emptyCol = (): QbeColumn => ({
  table: '',
  column: '',
  alias: '',
  show: true,
  sort: '',
  aggregate: '',
  criteria: [],
});
const AGG = ['', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'GROUP BY'] as const;

/**
 * Onglet « Requête » (requête par l'exemple) : grille colonnes × critères comme phpMyAdmin,
 * jointures déduites des clés étrangères, recherches enregistrées.
 */
export function QbePage() {
  const { t } = useTranslation();
  const { srv, db, schema } = usePlace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const tables = useQuery({
    queryKey: ['nav', srv, 'tables', db, schema ?? ''],
    queryFn: () => api.tables(srv, db, schema),
  });
  const [cols, setCols] = useState<QbeColumn[]>([emptyCol(), emptyCol(), emptyCol()]);
  const [nCrit, setNCrit] = useState(2);
  const [distinct, setDistinct] = useState(false);
  const [rowOp, setRowOp] = useState<'OR' | 'AND'>('OR');
  const [limit, setLimit] = useState(0);
  const [sql, setSql] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const used = [...new Set(cols.map((c) => c.table).filter(Boolean))];
  const colQueries = useQueries({
    queries: used.map((tb) => ({
      queryKey: ['nav', srv, 'columns', db, schema ?? '', tb],
      queryFn: () => api.columns(srv, db, tb, schema),
    })),
  });
  const columnsOf = (tb: string) => {
    const i = used.indexOf(tb);
    return i < 0 ? [] : (colQueries[i]?.data ?? []).map((c) => c.name);
  };
  const searches = useQuery({
    queryKey: ['l5', srv, 'searches', db, schema ?? ''],
    queryFn: () => lot5.searches(srv, db, schema),
    retry: false,
  });

  const spec = (): QbeSpec => ({
    columns: cols
      .filter((c) => c.table && c.column)
      .map((c) => ({ ...c, criteria: c.criteria.slice(0, nCrit) })),
    distinct,
    rowOperator: rowOp,
    limit: limit || undefined,
  });
  const update = async () => {
    setError(null);
    try {
      const r = await lot5.qbeSql(srv, db, spec(), schema);
      setSql(r.sql);
      return r.sql;
    } catch (err) {
      setError(err);
      return null;
    }
  };
  const set = (i: number, patch: Partial<QbeColumn>) =>
    setCols(cols.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const load = (s: QbeSpec) => {
    setCols(s.columns.length ? s.columns : [emptyCol()]);
    setNCrit(Math.max(1, ...s.columns.map((c) => c.criteria.length)));
    setDistinct(Boolean(s.distinct));
    setRowOp(s.rowOperator ?? 'OR');
    setLimit(s.limit ?? 0);
    setSql('');
  };

  if (tables.isLoading) return <Loading />;
  return (
    <section className="admin-page qbe">
      <h2>
        <Icon name="table" /> {t('l5.qbe.title')}
      </h2>
      {searches.data?.length ? (
        <div className="form-row">
          <span>{t('l5.qbe.saved')}</span>
          <select
            aria-label={t('l5.qbe.saved')}
            value=""
            onChange={(e) => {
              const s = searches.data.find((x) => x.name === e.target.value);
              if (s) {
                load(s.spec);
                setName(s.name);
              }
            }}
          >
            <option value="">…</option>
            {searches.data.map((s) => (
              <option key={s.name}>{s.name}</option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="grid-scroll">
        <table className="data qbe-grid">
          <tbody>
            <tr>
              <th>{t('l5.qbe.column')}</th>
              {cols.map((c, i) => (
                <td key={i}>
                  <select
                    aria-label={`${t('l5.common.table')} ${i + 1}`}
                    value={c.table}
                    onChange={(e) => set(i, { table: e.target.value, column: '' })}
                  >
                    <option value="" />
                    {(tables.data ?? []).map((tb) => (
                      <option key={tb.name}>{tb.name}</option>
                    ))}
                  </select>
                  <select
                    aria-label={`${t('l5.qbe.column')} ${i + 1}`}
                    value={c.column}
                    disabled={!c.table}
                    onChange={(e) => set(i, { column: e.target.value })}
                  >
                    <option value="" />
                    <option value="*">*</option>
                    {columnsOf(c.table).map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </td>
              ))}
            </tr>
            <tr>
              <th>{t('l5.qbe.alias')}</th>
              {cols.map((c, i) => (
                <td key={i}>
                  <input
                    aria-label={`${t('l5.qbe.alias')} ${i + 1}`}
                    value={c.alias ?? ''}
                    onChange={(e) => set(i, { alias: e.target.value })}
                  />
                </td>
              ))}
            </tr>
            <tr>
              <th>{t('l5.qbe.show')}</th>
              {cols.map((c, i) => (
                <td key={i}>
                  <input
                    type="checkbox"
                    aria-label={`${t('l5.qbe.show')} ${i + 1}`}
                    checked={c.show}
                    onChange={(e) => set(i, { show: e.target.checked })}
                  />
                </td>
              ))}
            </tr>
            <tr>
              <th>{t('l5.qbe.sort')}</th>
              {cols.map((c, i) => (
                <td key={i}>
                  <select
                    aria-label={`${t('l5.qbe.sort')} ${i + 1}`}
                    value={c.sort ?? ''}
                    onChange={(e) => set(i, { sort: e.target.value as QbeColumn['sort'] })}
                  >
                    <option value="" />
                    <option value="ASC">{t('l5.qbe.asc')}</option>
                    <option value="DESC">{t('l5.qbe.desc')}</option>
                  </select>
                  <input
                    type="number"
                    min={1}
                    className="short-input"
                    aria-label={`${t('l5.qbe.sortOrder')} ${i + 1}`}
                    title={t('l5.qbe.sortOrder')}
                    value={c.sortOrder ?? ''}
                    onChange={(e) =>
                      set(i, { sortOrder: e.target.value ? Number(e.target.value) : undefined })
                    }
                  />
                </td>
              ))}
            </tr>
            <tr>
              <th>{t('l5.qbe.aggregate')}</th>
              {cols.map((c, i) => (
                <td key={i}>
                  <select
                    aria-label={`${t('l5.qbe.aggregate')} ${i + 1}`}
                    value={c.aggregate ?? ''}
                    onChange={(e) => set(i, { aggregate: e.target.value as QbeColumn['aggregate'] })}
                  >
                    {AGG.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </td>
              ))}
            </tr>
            {Array.from({ length: nCrit }, (_, r) => (
              <tr key={`c${r}`}>
                <th>{r === 0 ? t('l5.qbe.criteria') : rowOp === 'OR' ? t('l5.qbe.or') : t('l5.qbe.and')}</th>
                {cols.map((c, i) => (
                  <td key={i}>
                    <input
                      aria-label={`${t('l5.qbe.criteria')} ${r + 1}.${i + 1}`}
                      placeholder={r === 0 && i === 0 ? "> 5, LIKE 'a%'…" : undefined}
                      value={c.criteria[r] ?? ''}
                      onChange={(e) => {
                        const crit = [...c.criteria];
                        while (crit.length <= r) crit.push('');
                        crit[r] = e.target.value;
                        set(i, { criteria: crit });
                      }}
                    />
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <th />
              {cols.map((_, i) => (
                <td key={i}>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setCols(cols.filter((__, j) => j !== i))}
                    disabled={cols.length < 2}
                  >
                    {t('l5.common.remove')}
                  </button>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="form-row">
        <button type="button" onClick={() => setCols([...cols, emptyCol()])}>
          {t('l5.qbe.addColumn')}
        </button>
        <button type="button" onClick={() => setNCrit(nCrit + 1)}>
          {t('l5.qbe.addCriteria')}
        </button>
        <button type="button" disabled={nCrit < 2} onClick={() => setNCrit(nCrit - 1)}>
          {t('l5.qbe.removeCriteria')}
        </button>
        <label className="inline-check">
          {t('l5.qbe.between')}
          <select value={rowOp} onChange={(e) => setRowOp(e.target.value as 'OR' | 'AND')}>
            <option value="OR">OR</option>
            <option value="AND">AND</option>
          </select>
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={distinct} onChange={(e) => setDistinct(e.target.checked)} />{' '}
          DISTINCT
        </label>
        <label className="inline-check">
          LIMIT{' '}
          <input
            type="number"
            min={0}
            className="short-input"
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
          />
        </label>
      </div>
      <div className="form-actions">
        <button type="button" onClick={() => void update()}>
          {t('l5.qbe.update')}
        </button>
        <button
          type="button"
          className="btn-primary"
          onClick={async () => {
            const q = sql || (await update());
            if (q)
              navigate(
                `${paths.database(srv, db, 'sql', schema)}${schema ? '&' : '?'}sql=${encodeURIComponent(q)}&run=1`,
              );
          }}
        >
          {t('l5.qbe.submit')}
        </button>
      </div>
      {error ? <ErrorMessage error={error} /> : null}
      {sql ? (
        <fieldset className="panel">
          <legend>{t('l5.qbe.sqlQuery')}</legend>
          <textarea
            className="sql-textarea"
            rows={6}
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            spellCheck={false}
          />
        </fieldset>
      ) : null}
      <fieldset className="panel">
        <legend>{t('l5.qbe.saveTitle')}</legend>
        {msg ? <Message kind="success">{msg}</Message> : null}
        <div className="form-row">
          <input
            aria-label={t('l5.qbe.searchName')}
            placeholder={t('l5.qbe.searchName')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="button"
            disabled={!name.trim()}
            onClick={async () => {
              setError(null);
              try {
                await lot5.saveSearch(srv, db, name.trim(), spec(), schema);
                setMsg(t('l5.qbe.savedOk', { name: name.trim() }));
                await qc.invalidateQueries({ queryKey: ['l5', srv, 'searches'] });
              } catch (err) {
                setError(err);
              }
            }}
          >
            {t('l5.common.save')}
          </button>
          {searches.data?.some((s) => s.name === name.trim()) ? (
            <button
              type="button"
              onClick={async () => {
                await lot5.deleteSearch(srv, db, name.trim(), schema);
                setName('');
                await qc.invalidateQueries({ queryKey: ['l5', srv, 'searches'] });
              }}
            >
              {t('l5.common.drop')}
            </button>
          ) : null}
        </div>
      </fieldset>
    </section>
  );
}
