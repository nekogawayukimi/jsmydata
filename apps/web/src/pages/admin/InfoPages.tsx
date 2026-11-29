import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { admin, api } from '../../api';
import { DataTable, KeyValues, useAdminAction } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { formatBytes } from '../../format';
import { useCurrentServer } from '../../session';

/** Onglet « Jeux de caractères » : jeux et interclassements, défaut mis en évidence. */
export function CharsetsPage() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const q = useQuery({
    queryKey: ['admin', server.id, 'charsets'],
    queryFn: () => admin.charsets(server.id),
  });
  const [cs, setCs] = useState('');
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data!;
  const collations = d.collations.filter((c) => !cs || c.charset === cs || c.charset === '*');
  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {t('tabs.charsets')}
      </h2>
      <div className="admin-grid">
        <DataTable
          caption={t('adm.cs.charsets')}
          columns={[
            {
              key: 'name',
              label: t('adm.cs.charset'),
              render: (r) => (
                <button
                  type="button"
                  className={`link-button${r.isDefault ? ' strong' : ''}`}
                  onClick={() => setCs(cs === r.name ? '' : r.name)}
                >
                  {r.name}
                </button>
              ),
            },
            { key: 'description', label: t('adm.description') },
            { key: 'defaultCollation', label: t('adm.cs.default') },
          ]}
          rows={d.charsets}
          rowKey={(r) => r.name}
          rowClass={(r) => (r.name === cs ? 'marked' : undefined)}
          filter
        />
        <DataTable
          caption={cs ? t('adm.cs.collationsOf', { cs }) : t('adm.cs.collations')}
          columns={[
            {
              key: 'name',
              label: t('adm.cs.collation'),
              render: (r) => (r.isDefault ? <strong>{r.name}</strong> : r.name),
            },
            { key: 'charset', label: t('adm.cs.charset') },
            ...(server.engine === 'postgres'
              ? [
                  { key: 'provider', label: t('adm.cs.provider') },
                  { key: 'locale', label: 'locale' },
                ]
              : []),
          ]}
          rows={collations}
          rowKey={(r) => `${r.name}|${r.charset}`}
          filter
        />
      </div>
    </section>
  );
}

/** Onglet « Moteurs » (MySQL / MariaDB) et page de détail d'un moteur. */
export function EnginesPage() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [search] = useSearchParams();
  const engine = search.get('engine');
  const list = useQuery({
    queryKey: ['admin', server.id, 'engines'],
    queryFn: () => admin.engines(server.id),
    enabled: !engine,
  });
  const detail = useQuery({
    queryKey: ['admin', server.id, 'engine', engine],
    queryFn: () => admin.engine(server.id, engine!),
    enabled: Boolean(engine),
  });

  if (engine) {
    if (detail.isLoading) return <Loading />;
    if (detail.error) return <ErrorMessage error={detail.error} />;
    const d = detail.data;
    return (
      <section className="admin-page">
        <h2>
          <Icon name="table" /> {d.name}
        </h2>
        <p className="link-bar">
          <Link to="?">{t('adm.back')}</Link>
        </p>
        <p>{d.comment}</p>
        <KeyValues
          rows={[
            [t('adm.eng.support'), d.support],
            [t('adm.eng.transactions'), d.transactions],
            ['XA', d.xa],
            [t('adm.eng.savepoints'), d.savepoints],
          ]}
        />
        {d.bufferPool ? (
          <KeyValues
            caption={t('adm.eng.bufferPool')}
            rows={Object.entries(d.bufferPool as Record<string, string>).map(([k, v]) => [
              <code key={k}>{k}</code>,
              v,
            ])}
          />
        ) : null}
        <DataTable
          caption={t('tabs.variables')}
          columns={[
            { key: 'name', label: t('adm.variable'), render: (r: { name: string }) => <code>{r.name}</code> },
            { key: 'value', label: t('adm.value') },
          ]}
          rows={d.variables}
          rowKey={(r: { name: string }) => r.name}
          filter
        />
        {d.statusText ? (
          <details>
            <summary>SHOW ENGINE INNODB STATUS</summary>
            <pre className="sql-box engine-status">{d.statusText}</pre>
          </details>
        ) : null}
      </section>
    );
  }
  if (list.isLoading) return <Loading />;
  if (list.error) return <ErrorMessage error={list.error} />;
  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {t('adm.eng.title')}
      </h2>
      <DataTable
        columns={[
          {
            key: 'name',
            label: t('adm.eng.engine'),
            render: (r) => <Link to={`?engine=${encodeURIComponent(r.name)}`}>{r.name}</Link>,
          },
          {
            key: 'support',
            label: t('adm.eng.support'),
            render: (r) => (r.support === 'DEFAULT' ? <strong>{r.support}</strong> : r.support),
          },
          { key: 'comment', label: t('adm.description') },
          { key: 'transactions', label: t('adm.eng.transactions') },
        ]}
        rows={list.data!}
        rowKey={(r) => r.name}
        rowClass={(r) => (r.support === 'NO' ? 'muted' : undefined)}
      />
    </section>
  );
}

/** Onglet « Extensions » : greffons MySQL, extensions PostgreSQL par base, options et fonctions SQLite. */
export function PluginsPage() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [db, setDb] = useState('');
  const q = useQuery({
    queryKey: ['admin', server.id, 'plugins', db],
    queryFn: () => admin.plugins(server.id, db || undefined),
  });
  const dbs = useQuery({
    queryKey: ['nav', server.id, 'dbs'],
    queryFn: () => api.databases(server.id),
    enabled: server.engine === 'postgres',
  });
  const action = useAdminAction();
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data;

  if (d.engine === 'mysql') {
    type P = {
      name: string;
      version: string;
      status: string;
      type: string;
      library: string;
      author: string;
      description: string;
      license: string;
    };
    const types = [...new Set((d.plugins as P[]).map((p) => p.type))];
    return (
      <section className="admin-page">
        <h2>
          <Icon name="table" /> {t('tabs.plugins')}
        </h2>
        <p className="link-bar">
          {types.map((ty) => (
            <a key={ty} href={`#plugins-${ty}`}>
              {ty}
            </a>
          ))}
        </p>
        {types.map((ty) => (
          <div key={ty} id={`plugins-${ty}`}>
            <DataTable
              caption={ty}
              columns={[
                { key: 'name', label: t('adm.name'), render: (r: P) => <strong>{r.name}</strong> },
                { key: 'description', label: t('adm.description') },
                { key: 'version', label: t('adm.version') },
                { key: 'author', label: t('adm.plug.author') },
                { key: 'license', label: t('adm.plug.license') },
                { key: 'library', label: t('adm.plug.library') },
                {
                  key: 'status',
                  label: t('adm.plug.status'),
                  render: (r: P) => (r.status === 'ACTIVE' ? t('adm.plug.active') : r.status),
                },
              ]}
              rows={(d.plugins as P[]).filter((p) => p.type === ty)}
              rowKey={(r) => r.name}
              rowClass={(r) => (r.status !== 'ACTIVE' ? 'muted' : undefined)}
            />
          </div>
        ))}
      </section>
    );
  }

  if (d.engine === 'postgres') {
    type E = {
      name: string;
      defaultVersion: string;
      installedVersion: string | null;
      schema: string | null;
      comment: string;
    };
    const run = (body: { name: string; action: 'create' | 'drop' | 'update' }, confirm?: string) =>
      action.run(() => admin.extension(server.id, { db: d.database, ...body }), { confirm });
    return (
      <section className="admin-page">
        <h2>
          <Icon name="table" /> {t('tabs.plugins')}
        </h2>
        <div className="form-row">
          <label htmlFor="ext-db">{t('adm.database')}</label>
          <select id="ext-db" value={d.database} onChange={(e) => setDb(e.target.value)}>
            {(dbs.data ?? [{ name: d.database }]).map((x) => (
              <option key={x.name}>{x.name}</option>
            ))}
          </select>
        </div>
        {action.feedback}
        <DataTable
          columns={[
            {
              key: 'name',
              label: t('adm.name'),
              render: (r: E) => (r.installedVersion ? <strong>{r.name}</strong> : r.name),
            },
            {
              key: 'installedVersion',
              label: t('adm.plug.installed'),
              render: (r: E) => (r.installedVersion ? `${r.installedVersion} (${r.schema})` : '—'),
            },
            { key: 'defaultVersion', label: t('adm.plug.available') },
            { key: 'comment', label: t('adm.description') },
            {
              key: '__a',
              label: t('adm.actions'),
              value: () => '',
              render: (r: E) =>
                r.installedVersion ? (
                  <span className="row-actions">
                    {r.installedVersion !== r.defaultVersion ? (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => void run({ name: r.name, action: 'update' })}
                      >
                        {t('adm.plug.update')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="link-button danger"
                      onClick={() =>
                        void run(
                          { name: r.name, action: 'drop' },
                          t('adm.plug.confirmDrop', { name: r.name }),
                        )
                      }
                    >
                      {t('adm.drop')}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => void run({ name: r.name, action: 'create' })}
                  >
                    {t('adm.plug.install')}
                  </button>
                ),
            },
          ]}
          rows={d.extensions as E[]}
          rowKey={(r) => r.name}
          rowClass={(r) => (r.installedVersion ? undefined : 'muted')}
          filter
        />
      </section>
    );
  }

  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {t('tabs.plugins')}
      </h2>
      <div className="admin-grid">
        <DataTable
          caption={t('adm.plug.compileOptions')}
          columns={[
            {
              key: 'o',
              label: 'PRAGMA compile_options',
              render: (r: string) => <code>{r}</code>,
              value: (r: string) => r,
            },
          ]}
          rows={d.compileOptions as string[]}
          rowKey={(r) => r}
          filter
        />
        <DataTable
          caption={t('adm.plug.functions')}
          columns={[
            { key: 'name', label: t('adm.name'), render: (r: { name: string }) => <code>{r.name}</code> },
            { key: 'type', label: t('adm.type') },
            {
              key: 'args',
              label: t('adm.plug.args'),
              num: true,
              render: (r: { args: number }) => (r.args < 0 ? 'n' : String(r.args)),
            },
          ]}
          rows={d.functions as { name: string; args: number; type: string }[]}
          rowKey={(r: { name: string; args: number }, i) => `${r.name}|${r.args}|${i}`}
          filter
        />
      </div>
      <p>
        {t('adm.plug.modules')} :{' '}
        {(d.modules as string[]).map((m) => (
          <code key={m}>{m} </code>
        ))}
      </p>
    </section>
  );
}

/** Onglet « Journaux binaires » : choix du journal, événements paginés, requêtes tronquées ou complètes. */
export function BinlogPage() {
  const { t, i18n } = useTranslation();
  const server = useCurrentServer()!;
  const [search, setSearch] = useSearchParams();
  const log = search.get('log') ?? undefined;
  const offset = Number(search.get('offset') ?? 0);
  const limit = 25;
  const [full, setFull] = useState(false);
  const q = useQuery({
    queryKey: ['admin', server.id, 'binlog', log, offset],
    queryFn: () => admin.binlog(server.id, { log, offset, limit }),
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data!;
  const go = (o: { log?: string; offset?: number }) => {
    const p = new URLSearchParams(search);
    if (o.log !== undefined) p.set('log', o.log);
    p.set('offset', String(o.offset ?? 0));
    setSearch(p);
  };
  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {t('tabs.binlog')}
      </h2>
      {!d.logs.length ? <Message kind="notice">{t('adm.binlog.off')}</Message> : null}
      {d.logs.length ? (
        <div className="form-row">
          <label htmlFor="bl-log">{t('adm.binlog.select')}</label>
          <select id="bl-log" value={d.log ?? ''} onChange={(e) => go({ log: e.target.value })}>
            {d.logs.map((l) => (
              <option key={l.name} value={l.name}>
                {l.name} ({formatBytes(l.size, i18n.language)})
              </option>
            ))}
          </select>
          <label className="inline-check">
            <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />{' '}
            {t('adm.proc.full')}
          </label>
        </div>
      ) : null}
      {d.events.length ? (
        <>
          <div className="form-row">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => go({ offset: Math.max(0, offset - limit) })}
            >
              ‹ {t('adm.previous')}
            </button>
            <span>{t('adm.binlog.range', { from: offset + 1, to: offset + d.events.length })}</span>
            <button
              type="button"
              disabled={d.events.length < limit}
              onClick={() => go({ offset: offset + limit })}
            >
              {t('adm.next')} ›
            </button>
          </div>
          <DataTable
            columns={Object.keys(d.events[0]!).map((k) => ({
              key: k,
              label: k,
              render:
                k === 'Info'
                  ? (r: Record<string, unknown>) => {
                      const s = String(r[k] ?? '');
                      return (
                        <code className="proc-query">
                          {full || s.length <= 120 ? s : `${s.slice(0, 120)}…`}
                        </code>
                      );
                    }
                  : undefined,
            }))}
            rows={d.events}
            rowKey={(r: Record<string, unknown>, i) => `${String(r.Pos)}-${i}`}
          />
        </>
      ) : null}
    </section>
  );
}
