import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { admin, type PgAcl, type PgRls } from '../../api';
import { DataTable, useAdminAction } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { paths } from '../../routes';
import { useCurrentServer } from '../../session';
import { accountKey } from './UsersPage';
import { PgGrants } from './RolesPage';

/** Onglet « Privilèges » d'une base ou d'une table : comptes / rôles ayant des droits, RLS (PostgreSQL). */
export function PrivilegesPage({ scope }: { scope: 'database' | 'table' }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const { db, table } = useParams();
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? (server.engine === 'postgres' ? 'public' : undefined);
  const q = useQuery({
    queryKey: ['admin', server.id, 'privileges', db, scope === 'table' ? table : '', schema ?? ''],
    queryFn: () =>
      admin.privileges(server.id, db!, {
        table: scope === 'table' ? table : undefined,
        schema:
          server.engine === 'postgres' && (scope === 'table' || search.get('schema')) ? schema : undefined,
      }),
  });
  const title = scope === 'table' ? t('adm.priv.titleTable', { table }) : t('adm.priv.titleDb', { db });
  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {title}
      </h2>
      {q.isLoading ? <Loading /> : null}
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {q.data?.engine === 'mysql' ? <MysqlHolders holders={q.data.holders} scope={scope} /> : null}
      {q.data?.engine === 'postgres' ? (
        <PgObjectPrivileges
          data={q.data}
          db={db!}
          schema={schema ?? 'public'}
          table={scope === 'table' ? table : undefined}
        />
      ) : null}
    </section>
  );
}

function MysqlHolders({
  holders,
  scope,
}: {
  holders: {
    user: string;
    host: string;
    isRole: boolean;
    level: string;
    target: string;
    privileges: string[];
    columns: Record<string, string[]>;
    grantOption: boolean;
  }[];
  scope: 'database' | 'table';
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const { db } = useParams();
  const users = paths.server(server.id, 'users');
  return (
    <>
      <DataTable
        columns={[
          {
            key: 'user',
            label: t('adm.user'),
            render: (r) => (
              <>
                {r.user || <em>{t('adm.users.any')}</em>}
                {r.isRole ? <span className="badge">{t('adm.users.role')}</span> : null}
              </>
            ),
          },
          { key: 'host', label: t('adm.host') },
          { key: 'level', label: t('adm.priv.type'), render: (r) => t(`adm.priv.levels.${r.level}`) },
          { key: 'target', label: t('adm.users.target') },
          {
            key: 'privileges',
            label: t('adm.users.privileges'),
            value: (r) => r.privileges.join(', '),
            render: (r) => (
              <code>
                {[
                  ...r.privileges.filter((p) => p !== 'GRANT'),
                  ...Object.entries(r.columns).map(([p, c]) => `${p} (${c.join(', ')})`),
                ].join(', ') || 'USAGE'}
              </code>
            ),
          },
          { key: 'grantOption', label: 'GRANT', render: (r) => (r.grantOption ? t('adm.yes') : t('adm.no')) },
          {
            key: '__a',
            label: t('adm.actions'),
            value: () => '',
            render: (r) => (
              <Link to={`${users}?${accountKey(r.user, r.host)}`}>{t('adm.users.editPrivs')}</Link>
            ),
          },
        ]}
        rows={holders}
        rowKey={(r, i) => `${r.user}@${r.host}|${r.level}|${r.target}|${i}`}
        empty={t('adm.priv.nobody')}
      />
      {scope === 'database' ? (
        <p className="op-links">
          <Link to={`${users}?view=add&db=${encodeURIComponent(db!)}`}>
            <Icon name="plus" /> {t('adm.users.add')}
          </Link>
        </p>
      ) : null}
    </>
  );
}

function PgObjectPrivileges({
  data,
  db,
  schema,
  table,
}: {
  data: {
    privileges: {
      databases: PgAcl[];
      schemas: PgAcl[];
      tables: PgAcl[];
      columns: PgAcl[];
      owner: string | null;
    };
    rls: PgRls | null;
    roles: string[];
  };
  db: string;
  schema: string;
  table?: string;
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const action = useAdminAction();
  const [role, setRole] = useState('');
  const p = data.privileges;
  const rows: { grantee: string; object: string; privileges: string }[] = [];
  const push = (list: PgAcl[], label: (a: PgAcl) => string) => {
    const m = new Map<string, PgAcl[]>();
    for (const a of list)
      m.set(`${a.grantee}|${label(a)}`, [...(m.get(`${a.grantee}|${label(a)}`) ?? []), a]);
    for (const [k, v] of m)
      rows.push({
        grantee: k.split('|')[0]!,
        object: k.split('|').slice(1).join('|'),
        privileges: v.map((a) => `${a.privilege}${a.grantable ? '*' : ''}`).join(', '),
      });
  };
  push(
    p.databases.filter((a) => a.object === db),
    () => `${t('adm.database')} ${db}`,
  );
  push(p.schemas, (a) => `${t('adm.schema')} ${a.object}`);
  push(p.tables, (a) => `${a.schema}.${a.object}`);
  push(p.columns, (a) => `${a.schema}.${a.object}.${a.column}`);
  const users = paths.server(server.id, 'users');
  return (
    <>
      {action.feedback}
      {p.owner ? (
        <p>
          {t('adm.priv.owner')} : <strong>{p.owner}</strong>
        </p>
      ) : null}
      <DataTable
        columns={[
          {
            key: 'grantee',
            label: t('adm.roles.role'),
            render: (r) =>
              r.grantee === 'PUBLIC' ? (
                <em>PUBLIC</em>
              ) : (
                <Link to={`${users}?role=${encodeURIComponent(r.grantee)}`}>{r.grantee}</Link>
              ),
          },
          { key: 'object', label: t('adm.users.target') },
          { key: 'privileges', label: t('adm.users.privileges'), render: (r) => <code>{r.privileges}</code> },
        ]}
        rows={rows}
        rowKey={(r) => `${r.grantee}|${r.object}`}
        filter={rows.length > 10}
        empty={t('adm.priv.nobody')}
      />
      <p className="help">{t('adm.priv.grantableHelp')}</p>
      {table ? (
        <div className="panel">
          <h3>{t('adm.priv.grantTitle')}</h3>
          <div className="form-row">
            <label htmlFor="pv-role">{t('adm.roles.role')}</label>
            <select id="pv-role" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">—</option>
              <option value="PUBLIC">PUBLIC</option>
              {data.roles.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </div>
          {role ? (
            <PgGrants
              key={role}
              role={role}
              db={db}
              acl={p}
              run={action.run}
              busy={action.busy}
              fixed={{ schema, table }}
            />
          ) : null}
        </div>
      ) : null}
      {table && data.rls ? (
        <RlsPanel
          rls={data.rls}
          db={db}
          schema={schema}
          table={table}
          roles={data.roles}
          run={action.run}
          busy={action.busy}
        />
      ) : null}
    </>
  );
}

function RlsPanel({
  rls,
  db,
  schema,
  table,
  roles,
  run,
  busy,
}: {
  rls: PgRls;
  db: string;
  schema: string;
  table: string;
  roles: string[];
  run: ReturnType<typeof useAdminAction>['run'];
  busy: boolean;
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [p, setP] = useState({
    name: '',
    permissive: true,
    command: 'ALL',
    roles: [] as string[],
    using: '',
    check: '',
  });
  const call = (body: Record<string, unknown>, confirm?: string) =>
    run(() => admin.rls(server.id, db, table, { schema, ...body }), { confirm });
  return (
    <div className="panel">
      <h3>{t('adm.rls.title')}</h3>
      {!rls.enabled ? <Message kind="notice">{t('adm.rls.disabled')}</Message> : null}
      <div className="op-buttons">
        <button type="button" onClick={() => void call({ enabled: !rls.enabled })}>
          {rls.enabled ? t('adm.rls.disable') : t('adm.rls.enable')}
        </button>
        <button type="button" onClick={() => void call({ forced: !rls.forced })}>
          {rls.forced ? t('adm.rls.unforce') : t('adm.rls.force')}
        </button>
      </div>
      <p className="help">{t('adm.rls.help')}</p>
      <DataTable
        columns={[
          { key: 'name', label: t('adm.name') },
          {
            key: 'permissive',
            label: t('adm.rls.kind'),
            render: (r) => (r.permissive ? 'PERMISSIVE' : 'RESTRICTIVE'),
          },
          { key: 'command', label: t('adm.rls.command') },
          { key: 'roles', label: t('adm.rls.roles'), value: (r) => r.roles.join(', ') },
          { key: 'using', label: 'USING', render: (r) => (r.using ? <code>{r.using}</code> : null) },
          { key: 'check', label: 'WITH CHECK', render: (r) => (r.check ? <code>{r.check}</code> : null) },
          {
            key: '__a',
            label: t('adm.actions'),
            value: () => '',
            render: (r) => (
              <button
                type="button"
                className="link-button danger"
                onClick={() =>
                  void call(
                    { policy: { action: 'drop', name: r.name } },
                    t('adm.rls.confirmDrop', { name: r.name }),
                  )
                }
              >
                {t('adm.drop')}
              </button>
            ),
          },
        ]}
        rows={rls.policies}
        rowKey={(r) => r.name}
        empty={t('adm.rls.none')}
      />
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void call({ policy: { action: 'create', ...p, roles: p.roles.length ? p.roles : undefined } });
        }}
      >
        <h4 className="span-all">{t('adm.rls.create')}</h4>
        <label htmlFor="rls-name">{t('adm.name')}</label>
        <input id="rls-name" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} required />
        <label htmlFor="rls-kind">{t('adm.rls.kind')}</label>
        <select
          id="rls-kind"
          value={p.permissive ? 'p' : 'r'}
          onChange={(e) => setP({ ...p, permissive: e.target.value === 'p' })}
        >
          <option value="p">PERMISSIVE</option>
          <option value="r">RESTRICTIVE</option>
        </select>
        <label htmlFor="rls-cmd">{t('adm.rls.command')}</label>
        <select id="rls-cmd" value={p.command} onChange={(e) => setP({ ...p, command: e.target.value })}>
          {['ALL', 'SELECT', 'INSERT', 'UPDATE', 'DELETE'].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <label htmlFor="rls-roles">{t('adm.rls.roles')}</label>
        <select
          id="rls-roles"
          multiple
          size={Math.min(6, roles.length + 1)}
          value={p.roles}
          onChange={(e) => setP({ ...p, roles: [...e.target.selectedOptions].map((o) => o.value) })}
        >
          <option value="PUBLIC">PUBLIC</option>
          {roles.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        {p.command !== 'INSERT' ? (
          <>
            <label htmlFor="rls-using">USING</label>
            <input
              id="rls-using"
              className="wide-input"
              placeholder="owner = current_user"
              value={p.using}
              onChange={(e) => setP({ ...p, using: e.target.value })}
            />
          </>
        ) : null}
        {p.command !== 'SELECT' && p.command !== 'DELETE' ? (
          <>
            <label htmlFor="rls-check">WITH CHECK</label>
            <input
              id="rls-check"
              className="wide-input"
              value={p.check}
              onChange={(e) => setP({ ...p, check: e.target.value })}
            />
          </>
        ) : null}
        <span />
        <button type="submit" className="btn-primary" disabled={busy}>
          {t('adm.create')}
        </button>
      </form>
    </div>
  );
}
