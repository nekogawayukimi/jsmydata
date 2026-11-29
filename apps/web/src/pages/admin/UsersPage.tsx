import { useQuery } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { admin, api, type MysqlAccount, type MysqlCatalog, type MysqlGrant } from '../../api';
import { DataTable, useAdminAction } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { PasswordFields, PrivilegeGrid, privSummary } from '../../components/PrivilegeGrid';
import { useCurrentServer } from '../../session';
import { PgRoles } from './RolesPage';

/** Onglet « Comptes d'utilisateurs » (MySQL / MariaDB) ou « Rôles » (PostgreSQL). */
export function UsersPage() {
  const server = useCurrentServer()!;
  return server.engine === 'postgres' ? <PgRoles /> : <MysqlUsers />;
}

export const accountKey = (user: string, host: string) =>
  `user=${encodeURIComponent(user)}&host=${encodeURIComponent(host)}`;

function MysqlUsers() {
  const server = useCurrentServer()!;
  const [search] = useSearchParams();
  const user = search.get('user');
  const host = search.get('host');
  const adding = search.get('view') === 'add';
  const q = useQuery({ queryKey: ['admin', server.id, 'users'], queryFn: () => admin.users(server.id) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data!;
  if (d.engine !== 'mysql') return null;
  if (user !== null && host !== null)
    return (
      <MysqlAccountEdit
        user={user}
        host={host}
        catalog={d.catalog}
        accounts={d.accounts}
        plugins={d.plugins}
      />
    );
  if (adding)
    return (
      <MysqlAccountAdd catalog={d.catalog} plugins={d.plugins} presetDb={search.get('db') ?? undefined} />
    );
  return <MysqlOverview accounts={d.accounts} catalog={d.catalog} />;
}

const globalAll = (c: MysqlCatalog) => [
  ...c.levels.global.data,
  ...c.levels.global.structure,
  ...c.levels.global.admin.filter((p) => p !== 'GRANT'),
  ...c.dynamic,
];

function MysqlOverview({ accounts, catalog }: { accounts: MysqlAccount[]; catalog: MysqlCatalog }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [sel, setSel] = useState<string[]>([]);
  const [dropDbs, setDropDbs] = useState(false);
  const [exported, setExported] = useState('');
  const action = useAdminAction();
  const key = (a: MysqlAccount) => `${a.user}@${a.host}`;
  const chosen = accounts.filter((a) => sel.includes(key(a))).map((a) => ({ user: a.user, host: a.host }));
  const all = globalAll(catalog);
  return (
    <section className="admin-page">
      <h2>
        <Icon name="users" /> {t('adm.users.overview')}
      </h2>
      {action.feedback}
      <table className="data">
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                aria-label={t('grid.checkAll')}
                checked={sel.length === accounts.length && accounts.length > 0}
                onChange={(e) => setSel(e.target.checked ? accounts.map(key) : [])}
              />
            </th>
            <th>{t('adm.user')}</th>
            <th>{t('adm.host')}</th>
            <th>{t('adm.password')}</th>
            <th>{t('adm.users.globalPrivs')}</th>
            <th>GRANT</th>
            <th>{t('adm.users.plugin')}</th>
            <th>{t('adm.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => (
            <tr
              key={key(a)}
              className={sel.includes(key(a)) ? 'marked' : a.locked && !a.isRole ? 'muted' : undefined}
            >
              <td>
                <input
                  type="checkbox"
                  aria-label={key(a)}
                  checked={sel.includes(key(a))}
                  onChange={(e) =>
                    setSel(e.target.checked ? [...sel, key(a)] : sel.filter((x) => x !== key(a)))
                  }
                />
              </td>
              <td>
                {a.user || <em>{t('adm.users.any')}</em>}
                {a.isRole ? <span className="badge">{t('adm.users.role')}</span> : null}
                {a.locked && !a.isRole ? <span className="badge">{t('adm.users.locked')}</span> : null}
              </td>
              <td>{a.host}</td>
              <td>
                {a.isRole ? (
                  '—'
                ) : a.hasPassword ? (
                  t('adm.yes')
                ) : (
                  <span className="warning-text">{t('adm.no')}</span>
                )}
              </td>
              <td>
                <code>{privSummary(a.global, all)}</code>
              </td>
              <td>{a.grantOption ? t('adm.yes') : t('adm.no')}</td>
              <td>{a.plugin}</td>
              <td className="row-actions">
                <Link to={`?${accountKey(a.user, a.host)}`}>{t('adm.users.editPrivs')}</Link>
                <button
                  type="button"
                  className="link-button"
                  onClick={() =>
                    void admin
                      .exportGrants(server.id, [{ user: a.user, host: a.host }])
                      .then((r) => setExported(r.text))
                  }
                >
                  {t('adm.export')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="grid-bulk">
        <button
          type="button"
          disabled={!chosen.length}
          onClick={() => void admin.exportGrants(server.id, chosen).then((r) => setExported(r.text))}
        >
          {t('adm.users.exportSelected')}
        </button>
        <label className="inline-check">
          <input type="checkbox" checked={dropDbs} onChange={(e) => setDropDbs(e.target.checked)} />{' '}
          {t('adm.users.dropSameDbs')}
        </label>
        <button
          type="button"
          className="danger"
          disabled={!chosen.length || action.busy}
          onClick={() =>
            void action.run(() => admin.dropUsers(server.id, { accounts: chosen, dropDatabases: dropDbs }), {
              confirm: t('adm.users.confirmDrop', {
                list: chosen.map((c) => `'${c.user}'@'${c.host}'`).join(', '),
              }),
              onDone: () => setSel([]),
            })
          }
        >
          {t('adm.users.dropSelected')}
        </button>
      </div>
      <p className="link-bar">
        <Link to="?view=add">
          <Icon name="plus" /> {t('adm.users.add')}
        </Link>
        <button
          type="button"
          className="link-button"
          onClick={() => void action.run(() => admin.flush(server.id))}
        >
          {t('adm.users.flush')}
        </button>
      </p>
      {exported ? (
        <div className="panel">
          <h3>{t('adm.users.grants')}</h3>
          <textarea
            className="sql-textarea"
            readOnly
            rows={Math.min(20, exported.split('\n').length + 1)}
            value={exported}
            aria-label={t('adm.users.grants')}
          />
        </div>
      ) : null}
    </section>
  );
}

function MysqlAccountAdd({
  catalog,
  plugins,
  presetDb,
}: {
  catalog: MysqlCatalog;
  plugins: string[];
  presetDb?: string;
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [user, setUser] = useState('');
  const [hostMode, setHostMode] = useState<'%' | 'localhost' | '127.0.0.1' | 'custom'>('%');
  const [host, setHost] = useState('');
  const [password, setPassword] = useState('');
  const [plugin, setPlugin] = useState('');
  const [db, setDb] = useState<'none' | 'same' | 'wildcard'>('none');
  const [privs, setPrivs] = useState<string[]>([]);
  const [role, setRole] = useState(false);
  const [dbPrivs, setDbPrivs] = useState(Boolean(presetDb));
  const action = useAdminAction();
  const finalHost = hostMode === 'custom' ? host : hostMode;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const r = await admin.createUser(server.id, {
        user,
        host: role ? '%' : finalHost,
        password: role ? undefined : password,
        plugin: plugin || undefined,
        database: role ? 'none' : db,
        role,
        privileges: privs,
      });
      if (presetDb && dbPrivs) {
        const g = await admin.setPrivileges(server.id, {
          user,
          host: role ? '%' : finalHost,
          level: 'database',
          db: presetDb,
          privileges: [...catalog.levels.database.data, ...catalog.levels.database.structure],
        });
        r.sql.push(...g.sql);
      }
      return r;
    });
  };
  return (
    <section className="admin-page">
      <h2>
        <Icon name="plus" /> {t('adm.users.add')}
      </h2>
      <p className="link-bar">
        <Link to="?">{t('adm.back')}</Link>
      </p>
      {action.feedback}
      <form onSubmit={submit}>
        <fieldset className="panel form-grid">
          <legend>{t('adm.users.loginInfo')}</legend>
          <span />
          <label className="inline-check">
            <input type="checkbox" checked={role} onChange={(e) => setRole(e.target.checked)} />{' '}
            {t('adm.users.isRole')}
          </label>
          <label htmlFor="nu-user">{role ? t('adm.users.roleName') : t('adm.user')}</label>
          <input id="nu-user" value={user} onChange={(e) => setUser(e.target.value)} required={role} />
          {!role ? (
            <>
              <label htmlFor="nu-host">{t('adm.host')}</label>
              <span className="form-row">
                <select
                  id="nu-host"
                  value={hostMode}
                  onChange={(e) => setHostMode(e.target.value as typeof hostMode)}
                >
                  <option value="%">{t('adm.users.hosts.any')} (%)</option>
                  <option value="localhost">{t('adm.users.hosts.local')} (localhost)</option>
                  <option value="127.0.0.1">127.0.0.1</option>
                  <option value="custom">{t('adm.users.hosts.custom')}</option>
                </select>
                {hostMode === 'custom' ? (
                  <input
                    aria-label={t('adm.host')}
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    required
                  />
                ) : null}
              </span>
              <PasswordFields value={password} onChange={setPassword} idPrefix="nu" />
              <label htmlFor="nu-plugin">{t('adm.users.plugin')}</label>
              <select id="nu-plugin" value={plugin} onChange={(e) => setPlugin(e.target.value)}>
                <option value="">{t('adm.users.defaultPlugin')}</option>
                {plugins.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </>
          ) : null}
        </fieldset>
        {!role ? (
          <fieldset className="panel">
            <legend>{t('adm.users.dbForUser')}</legend>
            {(['none', 'same', 'wildcard'] as const).map((m) => (
              <label key={m} className="inline-check option-line">
                <input type="radio" name="nu-db" checked={db === m} onChange={() => setDb(m)} />{' '}
                {t(`adm.users.db.${m}`, { name: user || '…' })}
              </label>
            ))}
            {presetDb ? (
              <label className="inline-check option-line">
                <input type="checkbox" checked={dbPrivs} onChange={(e) => setDbPrivs(e.target.checked)} />{' '}
                {t('adm.users.db.preset', { db: presetDb })}
              </label>
            ) : null}
          </fieldset>
        ) : null}
        <fieldset className="panel">
          <legend>{t('adm.users.globalPrivs')}</legend>
          <PrivilegeGrid
            groups={globalGroups(catalog, t)}
            value={privs}
            onChange={setPrivs}
            idPrefix="nu-priv"
          />
        </fieldset>
        <div className="form-actions">
          <button type="submit" className="btn-primary" disabled={action.busy}>
            {t('adm.create')}
          </button>
        </div>
      </form>
    </section>
  );
}

type TFn = ReturnType<typeof useTranslation>['t'];

function globalGroups(c: MysqlCatalog, t: TFn) {
  return [
    { key: 'data', label: t('adm.priv.groups.data'), privileges: c.levels.global.data },
    { key: 'structure', label: t('adm.priv.groups.structure'), privileges: c.levels.global.structure },
    { key: 'admin', label: t('adm.priv.groups.admin'), privileges: c.levels.global.admin },
    { key: 'dynamic', label: t('adm.priv.groups.dynamic'), privileges: c.dynamic },
  ];
}

function levelGroups(c: MysqlCatalog, level: 'database' | 'table' | 'routine', t: TFn) {
  const l = c.levels[level];
  return [
    { key: 'data', label: t('adm.priv.groups.data'), privileges: l.data },
    { key: 'structure', label: t('adm.priv.groups.structure'), privileges: l.structure },
    { key: 'admin', label: t('adm.priv.groups.admin'), privileges: l.admin },
  ];
}

/** Modifier les privilèges d'un compte : global, base, table (et colonnes), routine, rôles, connexion. */
function MysqlAccountEdit({
  user,
  host,
  catalog,
  accounts,
  plugins,
}: {
  user: string;
  host: string;
  catalog: MysqlCatalog;
  accounts: MysqlAccount[];
  plugins: string[];
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const q = useQuery({
    queryKey: ['admin', server.id, 'account', user, host],
    queryFn: () => admin.mysqlAccount(server.id, user, host),
  });
  const action = useAdminAction();
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data!;
  const isRole = accounts.find((a) => a.user === user && a.host === host)?.isRole ?? false;
  const save = (b: Record<string, unknown>) =>
    action.run(() => admin.setPrivileges(server.id, { user, host, ...b }));
  const global = d.grants.find((g) => g.level === 'global');
  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {t('adm.users.editTitle', { account: `'${user}'@'${host}'` })}
      </h2>
      <p className="link-bar">
        <Link to="?">{t('adm.back')}</Link>
        <a href="#privs-global">{t('adm.users.sections.global')}</a>
        <a href="#privs-db">{t('adm.users.sections.database')}</a>
        <a href="#privs-table">{t('adm.users.sections.table')}</a>
        <a href="#privs-routine">{t('adm.users.sections.routine')}</a>
        <a href="#roles">{t('adm.users.sections.roles')}</a>
        {!isRole ? <a href="#login">{t('adm.users.sections.login')}</a> : null}
      </p>
      {action.feedback}
      <GlobalPrivs
        key={JSON.stringify(global?.privileges ?? [])}
        catalog={catalog}
        initial={global?.privileges ?? []}
        onSave={(privileges) => void save({ level: 'global', privileges })}
        busy={action.busy}
      />
      <DbPrivs grants={d.grants} catalog={catalog} onSave={save} busy={action.busy} />
      <TablePrivs grants={d.grants} catalog={catalog} onSave={save} busy={action.busy} />
      <RoutinePrivs grants={d.grants} catalog={catalog} onSave={save} busy={action.busy} />
      <RolesPanel
        d={d}
        accounts={accounts}
        onSave={(roles, defaults) =>
          void action.run(() => admin.alterUser(server.id, { user, host, roles, defaultRoles: defaults }))
        }
        busy={action.busy}
      />
      {!isRole ? (
        <LoginPanels user={user} host={host} d={d} plugins={plugins} run={action.run} busy={action.busy} />
      ) : null}
      <details>
        <summary>SHOW GRANTS</summary>
        <pre className="sql-box">{d.sql.join(';\n')};</pre>
      </details>
    </section>
  );
}

function GlobalPrivs({
  catalog,
  initial,
  onSave,
  busy,
}: {
  catalog: MysqlCatalog;
  initial: string[];
  onSave: (p: string[]) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const [privs, setPrivs] = useState(initial);
  return (
    <form
      id="privs-global"
      className="panel"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(privs);
      }}
    >
      <h3>{t('adm.users.sections.global')}</h3>
      <p className="help">{t('adm.users.globalHelp')}</p>
      <PrivilegeGrid groups={globalGroups(catalog, t)} value={privs} onChange={setPrivs} idPrefix="g" />
      <button type="submit" className="btn-primary" disabled={busy}>
        {t('adm.save')}
      </button>
    </form>
  );
}

function GrantList({
  grants,
  render,
  onEdit,
  onRevoke,
}: {
  grants: MysqlGrant[];
  render: (g: MysqlGrant) => string;
  onEdit: (g: MysqlGrant) => void;
  onRevoke: (g: MysqlGrant) => void;
}) {
  const { t } = useTranslation();
  return (
    <DataTable
      columns={[
        { key: 'target', label: t('adm.users.target'), value: (g) => render(g) },
        {
          key: 'privileges',
          label: t('adm.users.privileges'),
          value: (g) =>
            [...g.privileges, ...Object.entries(g.columns).map(([p, c]) => `${p} (${c.join(', ')})`)].join(
              ', ',
            ),
          render: (g) => (
            <code>
              {[
                ...g.privileges.filter((p) => p !== 'GRANT'),
                ...Object.entries(g.columns).map(([p, c]) => `${p} (${c.join(', ')})`),
              ].join(', ') || 'USAGE'}
            </code>
          ),
        },
        { key: 'grantOption', label: 'GRANT', render: (g) => (g.grantOption ? t('adm.yes') : t('adm.no')) },
        {
          key: '__a',
          label: t('adm.actions'),
          value: () => '',
          render: (g) => (
            <span className="row-actions">
              <button type="button" className="link-button" onClick={() => onEdit(g)}>
                {t('adm.edit')}
              </button>
              <button type="button" className="link-button danger" onClick={() => onRevoke(g)}>
                {t('adm.users.revoke')}
              </button>
            </span>
          ),
        },
      ]}
      rows={grants}
      rowKey={(g) => `${g.level}|${g.db}|${g.table}|${g.routineType ?? ''}`}
      empty={t('adm.users.noSpecific')}
    />
  );
}

type SaveFn = (b: Record<string, unknown>) => Promise<boolean>;

function DbPrivs({
  grants,
  catalog,
  onSave,
  busy,
}: {
  grants: MysqlGrant[];
  catalog: MysqlCatalog;
  onSave: SaveFn;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const dbs = useQuery({ queryKey: ['nav', server.id, 'dbs'], queryFn: () => api.databases(server.id) });
  const list = grants.filter((g) => g.level === 'database');
  const [edit, setEdit] = useState<{ db: string; privileges: string[] } | null>(null);
  const [newDb, setNewDb] = useState('');
  return (
    <div id="privs-db" className="panel">
      <h3>{t('adm.users.sections.database')}</h3>
      <GrantList
        grants={list}
        render={(g) => g.db}
        onEdit={(g) => setEdit({ db: g.db, privileges: g.privileges })}
        onRevoke={(g) => void onSave({ level: 'database', db: g.db, privileges: [] })}
      />
      <div className="form-row">
        <label htmlFor="db-new">{t('adm.users.addDb')}</label>
        <input
          id="db-new"
          list="db-names"
          value={newDb}
          onChange={(e) => setNewDb(e.target.value)}
          placeholder={t('adm.users.dbPattern')}
        />
        <datalist id="db-names">
          {(dbs.data ?? []).map((x) => (
            <option key={x.name} value={x.name} />
          ))}
        </datalist>
        <button
          type="button"
          disabled={!newDb}
          onClick={() =>
            setEdit({ db: newDb, privileges: list.find((g) => g.db === newDb)?.privileges ?? [] })
          }
        >
          {t('adm.go')}
        </button>
      </div>
      {edit ? (
        <form
          className="panel nested"
          onSubmit={(e) => {
            e.preventDefault();
            void onSave({ level: 'database', db: edit.db, privileges: edit.privileges }).then(
              (ok) => ok && setEdit(null),
            );
          }}
        >
          <h4>{t('adm.users.privsOn', { target: edit.db })}</h4>
          <PrivilegeGrid
            groups={levelGroups(catalog, 'database', t)}
            value={edit.privileges}
            onChange={(p) => setEdit({ ...edit, privileges: p })}
            idPrefix="d"
          />
          <button type="submit" className="btn-primary" disabled={busy}>
            {t('adm.save')}
          </button>
          <button type="button" onClick={() => setEdit(null)}>
            {t('adm.cancel')}
          </button>
        </form>
      ) : null}
    </div>
  );
}

function TablePrivs({
  grants,
  catalog,
  onSave,
  busy,
}: {
  grants: MysqlGrant[];
  catalog: MysqlCatalog;
  onSave: SaveFn;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const list = grants.filter((g) => g.level === 'table');
  const [edit, setEdit] = useState<{
    db: string;
    table: string;
    privileges: string[];
    columns: Record<string, string[]>;
  } | null>(null);
  const [pick, setPick] = useState({ db: '', table: '' });
  const dbs = useQuery({ queryKey: ['nav', server.id, 'dbs'], queryFn: () => api.databases(server.id) });
  const tables = useQuery({
    queryKey: ['nav', server.id, 'tables', pick.db, ''],
    queryFn: () => api.tables(server.id, pick.db),
    enabled: Boolean(pick.db),
  });
  const cols = useQuery({
    queryKey: ['nav', server.id, 'columns', edit?.db, edit?.table],
    queryFn: () => api.columns(server.id, edit!.db, edit!.table),
    enabled: Boolean(edit),
  });
  return (
    <div id="privs-table" className="panel">
      <h3>{t('adm.users.sections.table')}</h3>
      <GrantList
        grants={list}
        render={(g) => `${g.db}.${g.table}`}
        onEdit={(g) => setEdit({ db: g.db, table: g.table, privileges: g.privileges, columns: g.columns })}
        onRevoke={(g) => void onSave({ level: 'table', db: g.db, table: g.table, privileges: [] })}
      />
      <div className="form-row">
        <label htmlFor="tp-db">{t('adm.users.addTable')}</label>
        <select id="tp-db" value={pick.db} onChange={(e) => setPick({ db: e.target.value, table: '' })}>
          <option value="">{t('adm.database')}</option>
          {(dbs.data ?? [])
            .filter((x) => !x.system)
            .map((x) => (
              <option key={x.name}>{x.name}</option>
            ))}
        </select>
        <select
          aria-label={t('adm.table')}
          value={pick.table}
          onChange={(e) => setPick({ ...pick, table: e.target.value })}
        >
          <option value="">{t('adm.table')}</option>
          {(tables.data ?? []).map((x) => (
            <option key={x.name}>{x.name}</option>
          ))}
        </select>
        <button
          type="button"
          disabled={!pick.table}
          onClick={() => {
            const g = list.find((x) => x.db === pick.db && x.table === pick.table);
            setEdit({
              db: pick.db,
              table: pick.table,
              privileges: g?.privileges ?? [],
              columns: g?.columns ?? {},
            });
          }}
        >
          {t('adm.go')}
        </button>
      </div>
      {edit ? (
        <form
          className="panel nested"
          onSubmit={(e) => {
            e.preventDefault();
            void onSave({
              level: 'table',
              db: edit.db,
              table: edit.table,
              privileges: edit.privileges,
              columns: edit.columns,
            }).then((ok) => ok && setEdit(null));
          }}
        >
          <h4>{t('adm.users.privsOn', { target: `${edit.db}.${edit.table}` })}</h4>
          <PrivilegeGrid
            groups={levelGroups(catalog, 'table', t)}
            value={edit.privileges}
            onChange={(p) => setEdit({ ...edit, privileges: p })}
            idPrefix="tp"
          />
          <h5>{t('adm.users.columnPrivs')}</h5>
          <div className="column-privs">
            {catalog.columns.map((p) => (
              <label key={p} className="column-priv">
                <code>{p}</code>
                <select
                  multiple
                  size={Math.min(6, Math.max(2, cols.data?.length ?? 2))}
                  aria-label={`${p} (${t('adm.columns')})`}
                  disabled={edit.privileges.includes(p)}
                  value={edit.columns[p] ?? []}
                  onChange={(e) =>
                    setEdit({
                      ...edit,
                      columns: { ...edit.columns, [p]: [...e.target.selectedOptions].map((o) => o.value) },
                    })
                  }
                >
                  {(cols.data ?? []).map((c) => (
                    <option key={c.name}>{c.name}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <p className="help">{t('adm.users.columnHelp')}</p>
          <button type="submit" className="btn-primary" disabled={busy}>
            {t('adm.save')}
          </button>
          <button type="button" onClick={() => setEdit(null)}>
            {t('adm.cancel')}
          </button>
        </form>
      ) : null}
    </div>
  );
}

function RoutinePrivs({
  grants,
  catalog,
  onSave,
  busy,
}: {
  grants: MysqlGrant[];
  catalog: MysqlCatalog;
  onSave: SaveFn;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const list = grants.filter((g) => g.level === 'routine');
  const [edit, setEdit] = useState<{
    db: string;
    table: string;
    routineType: 'PROCEDURE' | 'FUNCTION';
    privileges: string[];
  } | null>(null);
  const [pick, setPick] = useState({ db: '', name: '', type: 'PROCEDURE' as 'PROCEDURE' | 'FUNCTION' });
  return (
    <div id="privs-routine" className="panel">
      <h3>{t('adm.users.sections.routine')}</h3>
      <GrantList
        grants={list}
        render={(g) => `${g.routineType} ${g.db}.${g.table}`}
        onEdit={(g) =>
          setEdit({
            db: g.db,
            table: g.table,
            routineType: g.routineType ?? 'PROCEDURE',
            privileges: g.privileges,
          })
        }
        onRevoke={(g) =>
          void onSave({
            level: 'routine',
            db: g.db,
            table: g.table,
            routineType: g.routineType,
            privileges: [],
          })
        }
      />
      <div className="form-row">
        <select
          aria-label={t('adm.type')}
          value={pick.type}
          onChange={(e) => setPick({ ...pick, type: e.target.value as typeof pick.type })}
        >
          <option>PROCEDURE</option>
          <option>FUNCTION</option>
        </select>
        <input
          aria-label={t('adm.database')}
          placeholder={t('adm.database')}
          value={pick.db}
          onChange={(e) => setPick({ ...pick, db: e.target.value })}
        />
        <input
          aria-label={t('adm.name')}
          placeholder={t('adm.name')}
          value={pick.name}
          onChange={(e) => setPick({ ...pick, name: e.target.value })}
        />
        <button
          type="button"
          disabled={!pick.db || !pick.name}
          onClick={() => setEdit({ db: pick.db, table: pick.name, routineType: pick.type, privileges: [] })}
        >
          {t('adm.go')}
        </button>
      </div>
      {edit ? (
        <form
          className="panel nested"
          onSubmit={(e) => {
            e.preventDefault();
            void onSave({ level: 'routine', ...edit }).then((ok) => ok && setEdit(null));
          }}
        >
          <h4>{t('adm.users.privsOn', { target: `${edit.routineType} ${edit.db}.${edit.table}` })}</h4>
          <PrivilegeGrid
            groups={levelGroups(catalog, 'routine', t)}
            value={edit.privileges}
            onChange={(p) => setEdit({ ...edit, privileges: p })}
            idPrefix="rp"
          />
          <button type="submit" className="btn-primary" disabled={busy}>
            {t('adm.save')}
          </button>
        </form>
      ) : null}
    </div>
  );
}

function RolesPanel({
  d,
  accounts,
  onSave,
  busy,
}: {
  d: { roles: { name: string; host: string | null }[]; defaultRoles: string[] };
  accounts: MysqlAccount[];
  onSave: (roles: string[], defaults: string[]) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const roleId = (r: { name: string; host: string | null }) => (r.host ? `${r.name}@${r.host}` : r.name);
  const available = useMemo(
    () =>
      accounts.filter((a) => a.isRole).map((a) => (a.host && a.host !== '' ? `${a.user}@${a.host}` : a.user)),
    [accounts],
  );
  // MariaDB : rôles sans hôte.
  const normalized = (x: string) =>
    available.includes(x) ? x : (available.find((a) => a.startsWith(`${x}@`)) ?? x);
  const [roles, setRoles] = useState(d.roles.map((r) => normalized(roleId(r))));
  const [defaults, setDefaults] = useState(d.defaultRoles.map(normalized));
  if (!available.length && !d.roles.length) return null;
  return (
    <form
      id="roles"
      className="panel"
      onSubmit={(e) => {
        e.preventDefault();
        const strip = (x: string) =>
          accounts.some((a) => a.isRole && `${a.user}@${a.host}` === x && a.host === '')
            ? x.split('@')[0]!
            : x;
        onSave(roles.map(strip), defaults.map(strip));
      }}
    >
      <h3>{t('adm.users.sections.roles')}</h3>
      <table className="data">
        <thead>
          <tr>
            <th>{t('adm.users.role')}</th>
            <th>{t('adm.users.granted')}</th>
            <th>{t('adm.users.defaultRole')}</th>
          </tr>
        </thead>
        <tbody>
          {[...new Set([...available, ...roles])].map((r) => (
            <tr key={r}>
              <td>{r}</td>
              <td className="center">
                <input
                  type="checkbox"
                  aria-label={`${r} ${t('adm.users.granted')}`}
                  checked={roles.includes(r)}
                  onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))}
                />
              </td>
              <td className="center">
                <input
                  type="checkbox"
                  aria-label={`${r} ${t('adm.users.defaultRole')}`}
                  disabled={!roles.includes(r)}
                  checked={defaults.includes(r)}
                  onChange={(e) =>
                    setDefaults(e.target.checked ? [...defaults, r] : defaults.filter((x) => x !== r))
                  }
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="submit" className="btn-primary" disabled={busy}>
        {t('adm.save')}
      </button>
    </form>
  );
}

function LoginPanels({
  user,
  host,
  d,
  plugins,
  run,
  busy,
}: {
  user: string;
  host: string;
  d: {
    plugin: string;
    locked: boolean;
    expired: boolean;
    limits: { maxQueries: number; maxUpdates: number; maxConnections: number; maxUserConnections: number };
    ssl: { type: 'NONE' | 'SSL' | 'X509' | 'SPECIFIED'; cipher: string; issuer: string; subject: string };
  };
  plugins: string[];
  run: ReturnType<typeof useAdminAction>['run'];
  busy: boolean;
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [, setSearch] = useSearchParams();
  const [password, setPassword] = useState('');
  const [noPassword, setNoPassword] = useState(false);
  const [plugin, setPlugin] = useState(d.plugin);
  const [limits, setLimits] = useState(d.limits);
  const [ssl, setSsl] = useState(d.ssl);
  const [copy, setCopy] = useState({ user, host, mode: 'keep' as 'keep' | 'delete' | 'revoke' | 'rename' });
  const alter = (b: Record<string, unknown>, opts: Parameters<typeof run>[1] = {}) =>
    run(() => admin.alterUser(server.id, { user, host, ...b }), opts);
  return (
    <div id="login">
      <form
        className="panel form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void alter({ password: noPassword ? '' : password, plugin: plugin || undefined });
        }}
      >
        <h3 className="span-all">{t('adm.users.changePassword')}</h3>
        <span />
        <label className="inline-check">
          <input type="checkbox" checked={noPassword} onChange={(e) => setNoPassword(e.target.checked)} />{' '}
          {t('adm.users.noPassword')}
        </label>
        {!noPassword ? <PasswordFields value={password} onChange={setPassword} idPrefix="cp" /> : null}
        <label htmlFor="cp-plugin">{t('adm.users.plugin')}</label>
        <select id="cp-plugin" value={plugin} onChange={(e) => setPlugin(e.target.value)}>
          {[...new Set([d.plugin, ...plugins])].filter(Boolean).map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <span />
        <button type="submit" className="btn-primary" disabled={busy || (!noPassword && !password)}>
          {t('adm.users.changePassword')}
        </button>
      </form>

      <div className="panel">
        <h3>{t('adm.users.lockExpire')}</h3>
        <div className="op-buttons">
          <button type="button" onClick={() => void alter({ lock: !d.locked })}>
            {d.locked ? t('adm.users.unlock') : t('adm.users.lock')}
          </button>
          <button type="button" onClick={() => void alter({ expire: 'now' })}>
            {t('adm.users.expireNow')}
          </button>
          <button type="button" onClick={() => void alter({ expire: 'never' })}>
            {t('adm.users.expireNever')}
          </button>
          <button type="button" onClick={() => void alter({ expire: 'default' })}>
            {t('adm.users.expireDefault')}
          </button>
        </div>
        <p className="help">
          {[
            d.locked ? t('adm.users.locked') : t('adm.users.unlocked'),
            d.expired ? t('adm.users.expired') : '',
          ]
            .filter(Boolean)
            .join(' — ')}
        </p>
      </div>

      <form
        className="panel form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void alter({ limits, ssl });
        }}
      >
        <h3 className="span-all">{t('adm.users.limits')}</h3>
        {(['maxQueries', 'maxUpdates', 'maxConnections', 'maxUserConnections'] as const).map((k) => (
          <span key={k} className="contents">
            <label htmlFor={`lim-${k}`}>{t(`adm.users.limit.${k}`)}</label>
            <input
              id={`lim-${k}`}
              type="number"
              min={0}
              value={limits[k]}
              onChange={(e) => setLimits({ ...limits, [k]: Number(e.target.value) })}
            />
          </span>
        ))}
        <label htmlFor="ssl-type">SSL</label>
        <select
          id="ssl-type"
          value={ssl.type}
          onChange={(e) => setSsl({ ...ssl, type: e.target.value as typeof ssl.type })}
        >
          <option value="NONE">REQUIRE NONE</option>
          <option value="SSL">REQUIRE SSL</option>
          <option value="X509">REQUIRE X509</option>
          <option value="SPECIFIED">{t('adm.users.sslSpecified')}</option>
        </select>
        {ssl.type === 'SPECIFIED'
          ? (['cipher', 'issuer', 'subject'] as const).map((k) => (
              <span key={k} className="contents">
                <label htmlFor={`ssl-${k}`}>{k.toUpperCase()}</label>
                <input
                  id={`ssl-${k}`}
                  value={ssl[k]}
                  onChange={(e) => setSsl({ ...ssl, [k]: e.target.value })}
                />
              </span>
            ))
          : null}
        <span />
        <button type="submit" className="btn-primary" disabled={busy}>
          {t('adm.save')}
        </button>
      </form>

      <form
        className="panel form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void alter(
            { copyTo: copy },
            {
              confirm: copy.mode === 'keep' ? undefined : t('adm.users.confirmCopy'),
              onDone: () => {
                if (copy.mode !== 'keep')
                  setSearch(new URLSearchParams({ user: copy.user, host: copy.host }));
              },
            },
          );
        }}
      >
        <h3 className="span-all">{t('adm.users.copyTitle')}</h3>
        <label htmlFor="cp-user">{t('adm.user')}</label>
        <input
          id="cp-user"
          value={copy.user}
          onChange={(e) => setCopy({ ...copy, user: e.target.value })}
          required
        />
        <label htmlFor="cp-host">{t('adm.host')}</label>
        <input
          id="cp-host"
          value={copy.host}
          onChange={(e) => setCopy({ ...copy, host: e.target.value })}
          required
        />
        <span />
        <span>
          {(['keep', 'delete', 'revoke', 'rename'] as const).map((m) => (
            <label key={m} className="inline-check option-line">
              <input
                type="radio"
                name="copy-mode"
                checked={copy.mode === m}
                onChange={() => setCopy({ ...copy, mode: m })}
              />{' '}
              {t(`adm.users.copy.${m}`)}
            </label>
          ))}
        </span>
        <span />
        <button
          type="submit"
          className="btn-primary"
          disabled={busy || (copy.user === user && copy.host === host)}
        >
          {t('adm.go')}
        </button>
      </form>
    </div>
  );
}

export function NoUsers() {
  const { t } = useTranslation();
  return <Message kind="notice">{t('adm.users.unsupported')}</Message>;
}
