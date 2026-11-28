import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, ddl } from '../api';
import { DdlFeedback, useDdl } from '../components/Ddl';
import { Icon } from '../components/Icon';
import { ErrorMessage, Loading } from '../components/Message';
import { paths } from '../routes';
import { useCurrentServer } from '../session';

/** Onglet « Bases de données » du niveau serveur : création, liste, suppression groupée. */
export function ServerDatabases() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const e = server.engine;
  const dbs = useQuery({ queryKey: ['nav', server.id, 'dbs'], queryFn: () => api.databases(server.id) });
  const collations = useQuery({
    queryKey: ['nav', server.id, 'collations'],
    queryFn: () => ddl.collations(server.id),
    enabled: e === 'mysql',
    staleTime: 600_000,
  });
  const [showSystem, setShowSystem] = useState(true);
  const [name, setName] = useState('');
  const [collation, setCollation] = useState('');
  const [template, setTemplate] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const d = useDdl();
  const list = (dbs.data ?? []).filter((x) => showSystem || !x.system);

  const create = (ev: FormEvent) => {
    ev.preventDefault();
    void d.run(
      (p) =>
        ddl.createDatabase(server.id, {
          name,
          collation: collation || undefined,
          template: template || undefined,
          preview: p,
        }),
      {
        onDone: () => setName(''),
      },
    );
  };

  return (
    <section>
      <h2>
        <Icon name="db" /> {t('tabs.databases')}
      </h2>
      <DdlFeedback ddl={d} />

      {e !== 'sqlite' ? (
        <form className="panel" onSubmit={create}>
          <h2>
            <Icon name="plus" /> {t('databases.create')}
          </h2>
          <div className="form-row">
            <input
              aria-label={t('dbs.name')}
              placeholder={t('dbs.name')}
              value={name}
              onChange={(ev) => setName(ev.target.value)}
              required
            />
            {e === 'mysql' ? (
              <select
                aria-label={t('dbs.collation')}
                value={collation}
                onChange={(ev) => setCollation(ev.target.value)}
              >
                <option value="">{t('dbs.collation')}</option>
                {(collations.data ?? []).map((c) => (
                  <option key={c.collation}>{c.collation}</option>
                ))}
              </select>
            ) : (
              <select
                aria-label={t('dbs.template')}
                value={template}
                onChange={(ev) => setTemplate(ev.target.value)}
              >
                <option value="">{t('dbs.template')}</option>
                {(dbs.data ?? []).map((x) => (
                  <option key={x.name}>{x.name}</option>
                ))}
              </select>
            )}
            <button type="submit" className="btn-primary" disabled={d.busy}>
              {t('dbs.create')}
            </button>
          </div>
        </form>
      ) : null}

      {dbs.isLoading ? <Loading /> : null}
      {dbs.error ? <ErrorMessage error={dbs.error} /> : null}

      {dbs.data ? (
        <>
          <label className="inline-check">
            <input type="checkbox" checked={showSystem} onChange={(ev) => setShowSystem(ev.target.checked)} />{' '}
            {t('databases.showSystem')}
          </label>
          <table className="data">
            <thead>
              <tr>
                {e !== 'sqlite' ? (
                  <th>
                    <input
                      type="checkbox"
                      aria-label={t('grid.checkAll')}
                      checked={list.length > 0 && sel.length === list.filter((x) => !x.system).length}
                      onChange={(ev) =>
                        setSel(ev.target.checked ? list.filter((x) => !x.system).map((x) => x.name) : [])
                      }
                    />
                  </th>
                ) : null}
                <th>{t('databases.name')}</th>
                {e !== 'sqlite' ? <th>{t('databases.collation')}</th> : null}
              </tr>
            </thead>
            <tbody>
              {list.map((x) => (
                <tr key={x.name} className={sel.includes(x.name) ? 'marked' : undefined}>
                  {e !== 'sqlite' ? (
                    <td>
                      <input
                        type="checkbox"
                        aria-label={x.name}
                        disabled={x.system}
                        checked={sel.includes(x.name)}
                        onChange={() =>
                          setSel(sel.includes(x.name) ? sel.filter((n) => n !== x.name) : [...sel, x.name])
                        }
                      />
                    </td>
                  ) : null}
                  <td>
                    <Link to={paths.database(server.id, x.name)}>{x.name}</Link>
                    {x.system ? <span className="badge">{t('databases.system')}</span> : null}
                  </td>
                  {e !== 'sqlite' ? <td>{x.collation ?? ''}</td> : null}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={e !== 'sqlite' ? 3 : 1}>{t('databases.total', { count: list.length })}</th>
              </tr>
            </tfoot>
          </table>
          {e !== 'sqlite' ? (
            <div className="grid-bulk">
              <button
                type="button"
                disabled={!sel.length || d.busy}
                onClick={() =>
                  void d.run((p) => ddl.dropDatabases(server.id, sel, p), {
                    confirm: true,
                    dropped: { srv: server.id, dbs: sel },
                    onDone: () => setSel([]),
                  })
                }
              >
                {t('dbs.dropSelected')}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
