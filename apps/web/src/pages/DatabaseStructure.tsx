import { MAINTENANCE } from '@jsmydata/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ddl } from '../api';
import { DdlFeedback, useDdl } from '../components/Ddl';
import { Icon } from '../components/Icon';
import { ErrorMessage, Loading, Message } from '../components/Message';
import { formatBytes, formatNumber } from '../format';
import { paths } from '../routes';
import { useCurrentServer } from '../session';
import { CreateTableForm } from './Operations';

/** Onglet « Structure » du niveau base : liste des tables et vues, actions, création. */
export function DatabaseStructure() {
  const { t, i18n } = useTranslation();
  const server = useCurrentServer()!;
  const db = useParams().db!;
  const [search] = useSearchParams();
  const schemaParam = search.get('schema') ?? undefined;
  const schemas = useQuery({
    queryKey: ['nav', server.id, 'schemas', db],
    queryFn: () => api.schemas(server.id, db),
    enabled: server.capabilities.schemas && !schemaParam,
  });
  const d = useDdl();
  const [newSchema, setNewSchema] = useState('');

  // PostgreSQL sans schéma choisi : liste des schémas, comme un niveau intermédiaire.
  if (server.capabilities.schemas && !schemaParam) {
    if (schemas.isLoading) return <Loading />;
    if (schemas.error) return <ErrorMessage error={schemas.error} />;
    return (
      <section>
        <h2>
          <Icon name="schema" /> {t('structure.schema')}
        </h2>
        <DdlFeedback ddl={d} />
        <table className="data">
          <thead>
            <tr>
              <th>{t('structure.schema')}</th>
              <th>Owner</th>
              <th>{t('structure.action')}</th>
            </tr>
          </thead>
          <tbody>
            {(schemas.data ?? []).map((s) => (
              <tr key={s.name} className={s.system ? 'muted' : undefined}>
                <td>
                  <Link to={paths.database(server.id, db, 'structure', s.name)}>{s.name}</Link>
                </td>
                <td>{s.owner}</td>
                <td>
                  {!s.system ? (
                    <button
                      type="button"
                      className="link-button danger"
                      onClick={() => {
                        const cascade = window.confirm(
                          `${t('dbstruct.dropSchema')} « ${s.name} » ${t('dbstruct.cascade')} ?`,
                        );
                        void d.run((p) => ddl.dropSchema(server.id, db, s.name, cascade, p), {
                          confirm: true,
                        });
                      }}
                    >
                      {t('dbstruct.dropSchema')}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <form
          className="panel"
          onSubmit={(ev) => {
            ev.preventDefault();
            void d.run((p) => ddl.createSchema(server.id, db, newSchema, p), {
              onDone: () => setNewSchema(''),
            });
          }}
        >
          <h2>{t('dbstruct.createSchema')}</h2>
          <div className="form-row">
            <input
              aria-label={t('dbstruct.schemaName')}
              placeholder={t('dbstruct.schemaName')}
              value={newSchema}
              onChange={(ev) => setNewSchema(ev.target.value)}
              required
            />
            <button type="submit" className="btn-primary" disabled={d.busy}>
              {t('ddl.go')}
            </button>
          </div>
        </form>
      </section>
    );
  }

  return <TableList db={db} schema={schemaParam} lang={i18n.language} />;
}

function TableList({ db, schema, lang }: { db: string; schema?: string; lang: string }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const e = server.engine;
  const tables = useQuery({
    queryKey: ['nav', server.id, 'tables', db, schema ?? ''],
    queryFn: () => api.tables(server.id, db, schema),
  });
  const [sel, setSel] = useState<string[]>([]);
  const [bulk, setBulk] = useState('');
  const [newTable, setNewTable] = useState({ name: '', n: 4 });
  const d = useDdl();

  if (tables.isLoading) return <Loading />;
  if (tables.error) return <ErrorMessage error={tables.error} />;
  const list = tables.data ?? [];
  const showEngine = e === 'mysql';
  const showSize = e !== 'sqlite';
  const totalRows = list.reduce((s, x) => s + (x.rows ?? 0), 0);
  const totalSize = list.reduce((s, x) => s + (x.dataLength ?? 0) + (x.indexLength ?? 0), 0);
  const anyEstimated = list.some((x) => x.rowsEstimated);
  const tablePath = (name: string, tab: 'browse' | 'structure' | 'search' | 'insert') =>
    paths.table(server.id, db, name, tab, schema);
  const one = (action: string, name: string) =>
    d.run((p) => ddl.bulk(server.id, db, schema, action, [name], p), {
      confirm: true,
      onDone: () => setSel((s) => s.filter((x) => x !== name)),
    });
  const runBulk = () => {
    if (!bulk || !sel.length) return;
    const destructive = bulk === 'drop' || bulk === 'truncate';
    void d.run((p) => ddl.bulk(server.id, db, schema, bulk, sel, p), {
      confirm: destructive,
      onDone: () => {
        if (bulk === 'drop') setSel([]);
      },
    });
  };
  const bulkActions = ['showCreate', 'truncate', 'drop', ...MAINTENANCE[e]];

  return (
    <section>
      <DdlFeedback ddl={d} />
      {list.length === 0 ? (
        <Message kind="notice">{t('structure.empty')}</Message>
      ) : (
        <>
          <table className="data">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label={t('grid.checkAll')}
                    checked={sel.length === list.length}
                    onChange={(ev) => setSel(ev.target.checked ? list.map((x) => x.name) : [])}
                  />
                </th>
                <th>{t('structure.table')}</th>
                <th>{t('structure.action')}</th>
                <th className="num">{t('structure.rows')}</th>
                <th>{t('structure.type')}</th>
                {showEngine ? <th>{t('structure.collation')}</th> : null}
                {showSize ? <th className="num">{t('structure.size')}</th> : null}
                <th>{t('structure.comment')}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((tb) => (
                <tr key={tb.name} className={sel.includes(tb.name) ? 'marked' : undefined}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={tb.name}
                      checked={sel.includes(tb.name)}
                      onChange={() =>
                        setSel(sel.includes(tb.name) ? sel.filter((x) => x !== tb.name) : [...sel, tb.name])
                      }
                    />
                  </td>
                  <td>
                    <Link to={tablePath(tb.name, 'browse')}>
                      <Icon name={tb.kind === 'table' ? 'table' : 'view'} /> {tb.name}
                    </Link>
                  </td>
                  <td className="row-actions">
                    <Link to={tablePath(tb.name, 'browse')}>{t('dbstruct.actions.browse')}</Link>
                    <Link to={tablePath(tb.name, 'structure')}>{t('dbstruct.actions.structure')}</Link>
                    <Link to={tablePath(tb.name, 'search')}>{t('dbstruct.actions.search')}</Link>
                    {tb.kind === 'table' ? (
                      <Link to={tablePath(tb.name, 'insert')}>{t('dbstruct.actions.insert')}</Link>
                    ) : null}
                    {tb.kind === 'table' ? (
                      <button
                        type="button"
                        className="link-button danger"
                        onClick={() => void one('truncate', tb.name)}
                      >
                        {t('dbstruct.actions.empty')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="link-button danger"
                      onClick={() => void one('drop', tb.name)}
                    >
                      {t('dbstruct.actions.drop')}
                    </button>
                  </td>
                  <td className="num" title={tb.rowsEstimated ? t('structure.estimated') : undefined}>
                    {tb.kind === 'view'
                      ? '-'
                      : `${tb.rowsEstimated ? '~' : ''}${formatNumber(tb.rows, lang)}`}
                  </td>
                  <td>
                    {tb.kind === 'view'
                      ? t('structure.view')
                      : tb.kind === 'materialized_view'
                        ? t('structure.mview')
                        : (tb.engine ?? '')}
                  </td>
                  {showEngine ? <td>{tb.collation ?? ''}</td> : null}
                  {showSize ? (
                    <td className="num">
                      {tb.kind === 'view'
                        ? '-'
                        : formatBytes((tb.dataLength ?? 0) + (tb.indexLength ?? 0), lang)}
                    </td>
                  ) : null}
                  <td>{tb.comment ?? ''}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th />
                <th>{t('structure.sumTables', { count: list.length })}</th>
                <th />
                <th className="num">
                  {anyEstimated ? '~' : ''}
                  {formatNumber(totalRows, lang)}
                </th>
                <th>{t('structure.sum')}</th>
                {showEngine ? <th /> : null}
                {showSize ? <th className="num">{formatBytes(totalSize, lang)}</th> : null}
                <th />
              </tr>
            </tfoot>
          </table>
          <div className="grid-bulk">
            <span>{t('dbstruct.withSelected')}</span>
            <select
              aria-label={t('dbstruct.withSelected')}
              value={bulk}
              onChange={(ev) => setBulk(ev.target.value)}
            >
              <option value="" />
              {bulkActions.map((a) => (
                <option key={a} value={a}>
                  {t(`dbstruct.bulk.${a}`)}
                </option>
              ))}
            </select>
            <button type="button" disabled={!bulk || !sel.length || d.busy} onClick={runBulk}>
              {t('ddl.go')}
            </button>
          </div>
        </>
      )}
      <CreateTableForm srv={server.id} db={db} schema={schema} value={newTable} onChange={setNewTable} />
    </section>
  );
}
