import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { admin, api, type PgAcl, type PgRole } from '../../api';
import { DataTable, useAdminAction } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading } from '../../components/Message';
import { PasswordFields } from '../../components/PrivilegeGrid';
import { useCurrentServer } from '../../session';

const ATTRS = [
  'login',
  'superuser',
  'createdb',
  'createrole',
  'inherit',
  'replication',
  'bypassrls',
] as const;
type Attr = (typeof ATTRS)[number];

export const PG_PRIVS = {
  database: ['CONNECT', 'CREATE', 'TEMPORARY'],
  schema: ['USAGE', 'CREATE'],
  table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'],
  column: ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'],
};

/** Rôles PostgreSQL : liste, création, modification (attributs, appartenances, droits). */
export function PgRoles() {
  const server = useCurrentServer()!;
  const [search] = useSearchParams();
  const role = search.get('role');
  const q = useQuery({ queryKey: ['admin', server.id, 'users'], queryFn: () => admin.users(server.id) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  if (q.data!.engine !== 'postgres') return null;
  const roles = q.data!.roles;
  if (role) return <PgRoleEdit name={role} roles={roles} />;
  if (search.get('view') === 'add') return <PgRoleAdd roles={roles} />;
  return <PgOverview roles={roles} />;
}

function PgOverview({ roles }: { roles: PgRole[] }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const me = server.user;
  const [builtin, setBuiltin] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [reassign, setReassign] = useState('');
  const [db, setDb] = useState('');
  const dbs = useQuery({ queryKey: ['nav', server.id, 'dbs'], queryFn: () => api.databases(server.id) });
  const action = useAdminAction();
  const list = roles.filter((r) => builtin || !r.builtin);
  const yn = (b: boolean) => (b ? '✓' : '');
  return (
    <section className="admin-page">
      <h2>
        <Icon name="users" /> {t('tabs.roles')}
      </h2>
      {action.feedback}
      <label className="inline-check">
        <input type="checkbox" checked={builtin} onChange={(e) => setBuiltin(e.target.checked)} />{' '}
        {t('adm.roles.showBuiltin')}
      </label>
      <DataTable
        columns={[
          {
            key: '__sel',
            label: '',
            value: () => '',
            render: (r) =>
              r.builtin ? null : (
                <input
                  type="checkbox"
                  aria-label={r.name}
                  checked={sel.includes(r.name)}
                  onChange={(e) =>
                    setSel(e.target.checked ? [...sel, r.name] : sel.filter((x) => x !== r.name))
                  }
                />
              ),
          },
          {
            key: 'name',
            label: t('adm.roles.role'),
            render: (r) =>
              r.builtin ? r.name : <Link to={`?role=${encodeURIComponent(r.name)}`}>{r.name}</Link>,
          },
          ...ATTRS.map((a) => ({
            key: a,
            label: t(`adm.roles.attrs.${a}`),
            render: (r: PgRole) => yn(r[a]),
            value: (r: PgRole) => (r[a] ? 1 : 0),
          })),
          {
            key: 'connectionLimit',
            label: t('adm.roles.connLimit'),
            num: true,
            render: (r) => (r.connectionLimit < 0 ? '∞' : String(r.connectionLimit)),
          },
          { key: 'validUntil', label: t('adm.roles.validUntil'), render: (r) => r.validUntil ?? '' },
          { key: 'memberOf', label: t('adm.roles.memberOf'), value: (r) => r.memberOf.join(', ') },
          { key: 'comment', label: t('adm.comment') },
        ]}
        rows={list}
        rowKey={(r) => r.name}
        rowClass={(r) => (sel.includes(r.name) ? 'marked' : r.builtin ? 'muted' : undefined)}
        filter
      />
      <div className="grid-bulk">
        <label htmlFor="drop-reassign">{t('adm.roles.reassign')}</label>
        <select id="drop-reassign" value={reassign} onChange={(e) => setReassign(e.target.value)}>
          <option value="">{t('adm.roles.noReassign')}</option>
          {roles
            .filter((r) => !r.builtin && !sel.includes(r.name))
            .map((r) => (
              <option key={r.name}>{r.name}</option>
            ))}
        </select>
        {reassign ? (
          <select aria-label={t('adm.database')} value={db} onChange={(e) => setDb(e.target.value)}>
            <option value="">{t('adm.database')}</option>
            {(dbs.data ?? []).map((x) => (
              <option key={x.name}>{x.name}</option>
            ))}
          </select>
        ) : null}
        <button
          type="button"
          className="danger"
          disabled={!sel.length || sel.includes(me) || action.busy}
          onClick={() =>
            void action.run(
              () =>
                admin.dropUsers(server.id, {
                  roles: sel,
                  reassignTo: reassign || undefined,
                  db: reassign ? db || undefined : undefined,
                }),
              {
                confirm: t('adm.roles.confirmDrop', { list: sel.join(', ') }),
                onDone: () => setSel([]),
              },
            )
          }
        >
          {t('adm.roles.dropSelected')}
        </button>
      </div>
      <p className="help">{t('adm.roles.dropHelp')}</p>
      <p className="link-bar">
        <Link to="?view=add">
          <Icon name="plus" /> {t('adm.roles.add')}
        </Link>
      </p>
    </section>
  );
}

interface RoleForm {
  name: string;
  attrs: Record<Attr, boolean>;
  password: string;
  setPassword: boolean;
  connectionLimit: number;
  validUntil: string;
  memberOf: string[];
  comment: string;
}

function RoleFields({
  f,
  set,
  roles,
  self,
}: {
  f: RoleForm;
  set: (f: RoleForm) => void;
  roles: PgRole[];
  self?: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <label htmlFor="rf-name">{t('adm.roles.role')}</label>
      <input
        id="rf-name"
        value={f.name}
        onChange={(e) => set({ ...f, name: e.target.value })}
        required
        maxLength={63}
      />
      <span>{t('adm.roles.attributes')}</span>
      <span className="attr-checks">
        {ATTRS.map((a) => (
          <label key={a} className="inline-check option-line">
            <input
              type="checkbox"
              checked={f.attrs[a]}
              onChange={(e) => set({ ...f, attrs: { ...f.attrs, [a]: e.target.checked } })}
            />{' '}
            <code>{a.toUpperCase()}</code> — {t(`adm.roles.attrHelp.${a}`)}
          </label>
        ))}
      </span>
      {self !== undefined ? (
        <>
          <span />
          <label className="inline-check">
            <input
              type="checkbox"
              checked={f.setPassword}
              onChange={(e) => set({ ...f, setPassword: e.target.checked })}
            />{' '}
            {t('adm.users.changePassword')}
          </label>
        </>
      ) : null}
      {self === undefined || f.setPassword ? (
        <PasswordFields value={f.password} onChange={(password) => set({ ...f, password })} idPrefix="rf" />
      ) : null}
      <label htmlFor="rf-limit">{t('adm.roles.connLimit')}</label>
      <input
        id="rf-limit"
        type="number"
        min={-1}
        value={f.connectionLimit}
        onChange={(e) => set({ ...f, connectionLimit: Number(e.target.value) })}
      />
      <label htmlFor="rf-valid">{t('adm.roles.validUntil')}</label>
      <input
        id="rf-valid"
        type="datetime-local"
        value={f.validUntil}
        onChange={(e) => set({ ...f, validUntil: e.target.value })}
      />
      <label htmlFor="rf-member">{t('adm.roles.memberOf')}</label>
      <select
        id="rf-member"
        multiple
        size={Math.min(8, Math.max(3, roles.length))}
        value={f.memberOf}
        onChange={(e) => set({ ...f, memberOf: [...e.target.selectedOptions].map((o) => o.value) })}
      >
        {roles
          .filter((r) => r.name !== self)
          .map((r) => (
            <option key={r.name}>{r.name}</option>
          ))}
      </select>
      <label htmlFor="rf-comment">{t('adm.comment')}</label>
      <input id="rf-comment" value={f.comment} onChange={(e) => set({ ...f, comment: e.target.value })} />
    </>
  );
}

function PgRoleAdd({ roles }: { roles: PgRole[] }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const action = useAdminAction();
  const [createDb, setCreateDb] = useState(false);
  const [f, setF] = useState<RoleForm>({
    name: '',
    attrs: {
      login: true,
      superuser: false,
      createdb: false,
      createrole: false,
      inherit: true,
      replication: false,
      bypassrls: false,
    },
    password: '',
    setPassword: true,
    connectionLimit: -1,
    validUntil: '',
    memberOf: [],
    comment: '',
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(() =>
      admin.createUser(server.id, {
        name: f.name,
        ...f.attrs,
        password: f.password || undefined,
        connectionLimit: f.connectionLimit,
        validUntil: f.validUntil || undefined,
        memberOf: f.memberOf,
        comment: f.comment || undefined,
        createDatabase: createDb,
      }),
    );
  };
  return (
    <section className="admin-page">
      <h2>
        <Icon name="plus" /> {t('adm.roles.add')}
      </h2>
      <p className="link-bar">
        <Link to="?">{t('adm.back')}</Link>
      </p>
      {action.feedback}
      <form className="panel form-grid" onSubmit={submit}>
        <RoleFields f={f} set={setF} roles={roles} />
        <span />
        <label className="inline-check">
          <input type="checkbox" checked={createDb} onChange={(e) => setCreateDb(e.target.checked)} />{' '}
          {t('adm.roles.createDb')}
        </label>
        <span />
        <button type="submit" className="btn-primary" disabled={action.busy}>
          {t('adm.create')}
        </button>
      </form>
    </section>
  );
}

const toLocal = (v: string | null) => (v && v !== 'infinity' ? v.slice(0, 16).replace(' ', 'T') : '');

function PgRoleEdit({ name, roles }: { name: string; roles: PgRole[] }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [, setSearch] = useSearchParams();
  const [db, setDb] = useState(server.capabilities ? '' : '');
  const role = roles.find((r) => r.name === name);
  const detail = useQuery({
    queryKey: ['admin', server.id, 'role', name, db],
    queryFn: () => admin.pgRole(server.id, name, db || undefined),
    enabled: Boolean(role),
  });
  const dbs = useQuery({ queryKey: ['nav', server.id, 'dbs'], queryFn: () => api.databases(server.id) });
  const action = useAdminAction();
  const [f, setF] = useState<RoleForm | null>(
    role
      ? {
          name: role.name,
          attrs: Object.fromEntries(ATTRS.map((a) => [a, role[a]])) as Record<Attr, boolean>,
          password: '',
          setPassword: false,
          connectionLimit: role.connectionLimit,
          validUntil: toLocal(role.validUntil),
          memberOf: role.memberOf,
          comment: role.comment,
        }
      : null,
  );
  if (!role || !f) return <ErrorMessage error={new Error(t('adm.roles.unknown', { name }))} />;
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(
      () =>
        admin.alterUser(server.id, {
          name,
          rename: f.name !== name ? f.name : undefined,
          ...f.attrs,
          password: f.setPassword ? f.password || null : undefined,
          connectionLimit: f.connectionLimit,
          validUntil: f.validUntil || null,
          memberOf: f.memberOf,
          comment: f.comment,
        }),
      { onDone: () => f.name !== name && setSearch(new URLSearchParams({ role: f.name })) },
    );
  };
  const d = detail.data;
  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {t('adm.roles.editTitle', { name })}
      </h2>
      <p className="link-bar">
        <Link to="?">{t('adm.back')}</Link>
      </p>
      {action.feedback}
      <form className="panel form-grid" onSubmit={save}>
        <h3 className="span-all">{t('adm.roles.attributes')}</h3>
        <RoleFields f={f} set={setF} roles={roles} self={name} />
        <span />
        <button type="submit" className="btn-primary" disabled={action.busy}>
          {t('adm.save')}
        </button>
      </form>
      {role.members.length ? (
        <p>
          {t('adm.roles.members')} : {role.members.join(', ')}
        </p>
      ) : null}

      <div className="panel">
        <h3>{t('adm.roles.privileges')}</h3>
        <div className="form-row">
          <label htmlFor="re-db">{t('adm.database')}</label>
          <select id="re-db" value={d?.database ?? db} onChange={(e) => setDb(e.target.value)}>
            {(dbs.data ?? []).map((x) => (
              <option key={x.name}>{x.name}</option>
            ))}
          </select>
        </div>
        {detail.isLoading ? <Loading /> : null}
        {detail.error ? <ErrorMessage error={detail.error} /> : null}
        {d ? (
          <PgGrants role={name} db={d.database} acl={d.privileges} run={action.run} busy={action.busy} />
        ) : null}
      </div>
    </section>
  );
}

/** Droits d'un rôle sur la base choisie : base, schémas, tables / vues / séquences, colonnes. */
export function PgGrants({
  role,
  db,
  acl,
  run,
  busy,
  fixed,
}: {
  role: string;
  db: string;
  acl: { databases: PgAcl[]; schemas: PgAcl[]; tables: PgAcl[]; columns: PgAcl[] };
  run: ReturnType<typeof useAdminAction>['run'];
  busy: boolean;
  /** Onglet Privilèges d'une table : objet imposé. */
  fixed?: { schema: string; table: string };
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const mine = (l: PgAcl[]) => l.filter((a) => a.grantee === role);
  const dbPrivs = mine(acl.databases)
    .filter((a) => a.object === db)
    .map((a) => a.privilege);
  const [dbSel, setDbSel] = useState<string[] | null>(null);
  const schemas = useQuery({
    queryKey: ['nav', server.id, 'schemas', db],
    queryFn: () => api.schemas(server.id, db),
  });
  const [sch, setSch] = useState<{ object: string; privileges: string[] } | null>(null);
  const [tbl, setTbl] = useState<{
    schema: string;
    table: string;
    all: boolean;
    privileges: string[];
    grantOption: boolean;
    columns: Record<string, string[]>;
  } | null>(() => {
    if (!fixed) return null;
    const own = acl.tables.filter(
      (a) => a.grantee === role && a.schema === fixed.schema && a.object === fixed.table,
    );
    const columns: Record<string, string[]> = {};
    for (const c of acl.columns.filter(
      (a) => a.grantee === role && a.schema === fixed.schema && a.object === fixed.table,
    ))
      columns[c.privilege] = [...(columns[c.privilege] ?? []), c.column!];
    return {
      ...fixed,
      all: false,
      privileges: own.map((a) => a.privilege),
      grantOption: own.some((a) => a.grantable),
      columns,
    };
  });
  const tables = useQuery({
    queryKey: ['nav', server.id, 'tables', db, tbl?.schema ?? ''],
    queryFn: () => api.tables(server.id, db, tbl!.schema),
    enabled: Boolean(tbl?.schema) && !fixed,
  });
  const cols = useQuery({
    queryKey: ['nav', server.id, 'columns', db, tbl?.schema, tbl?.table],
    queryFn: () => api.columns(server.id, db, tbl!.table, tbl!.schema),
    enabled: Boolean(tbl?.table) && !tbl?.all,
  });
  const set = (b: Record<string, unknown>) => run(() => admin.setPrivileges(server.id, { db, role, ...b }));
  const grouped = (l: PgAcl[], key: (a: PgAcl) => string) => {
    const m = new Map<string, PgAcl[]>();
    for (const a of l) m.set(key(a), [...(m.get(key(a)) ?? []), a]);
    return [...m.entries()];
  };
  const editTable = (schema: string, table: string) => {
    const own = mine(acl.tables).filter((a) => a.schema === schema && a.object === table);
    const columns: Record<string, string[]> = {};
    for (const c of mine(acl.columns).filter((a) => a.schema === schema && a.object === table))
      columns[c.privilege] = [...(columns[c.privilege] ?? []), c.column!];
    setTbl({
      schema,
      table,
      all: false,
      privileges: own.map((a) => a.privilege),
      grantOption: own.some((a) => a.grantable),
      columns,
    });
  };
  const checks = (list: string[], value: string[], onChange: (v: string[]) => void, prefix: string) => (
    <span className="priv-inline">
      {list.map((p) => (
        <label key={p} className="inline-check">
          <input
            type="checkbox"
            aria-label={`${prefix} ${p}`}
            checked={value.includes(p)}
            onChange={(e) => onChange(e.target.checked ? [...value, p] : value.filter((x) => x !== p))}
          />{' '}
          <code>{p}</code>
        </label>
      ))}
    </span>
  );

  return (
    <>
      {!fixed ? (
        <form
          className="form-row"
          onSubmit={(e) => {
            e.preventDefault();
            void set({ level: 'database', object: db, privileges: dbSel ?? dbPrivs }).then(() =>
              setDbSel(null),
            );
          }}
        >
          <strong>{t('adm.roles.onDatabase', { db })}</strong>
          {checks(PG_PRIVS.database, dbSel ?? dbPrivs, setDbSel, 'database')}
          <button type="submit" disabled={busy}>
            {t('adm.save')}
          </button>
        </form>
      ) : null}

      {!fixed ? (
        <>
          <h4>{t('adm.roles.schemas')}</h4>
          <table className="data">
            <thead>
              <tr>
                <th>{t('adm.schema')}</th>
                <th>{t('adm.users.privileges')}</th>
                <th>{t('adm.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {(schemas.data ?? [])
                .filter((s) => !s.system)
                .map((s) => {
                  const cur = mine(acl.schemas)
                    .filter((a) => a.object === s.name)
                    .map((a) => a.privilege);
                  return (
                    <tr key={s.name}>
                      <td>{s.name}</td>
                      <td>
                        {sch?.object === s.name ? (
                          checks(
                            PG_PRIVS.schema,
                            sch.privileges,
                            (p) => setSch({ ...sch, privileges: p }),
                            s.name,
                          )
                        ) : (
                          <code>{cur.join(', ') || '—'}</code>
                        )}
                      </td>
                      <td className="row-actions">
                        {sch?.object === s.name ? (
                          <button
                            type="button"
                            className="link-button"
                            disabled={busy}
                            onClick={() =>
                              void set({ level: 'schema', object: s.name, privileges: sch.privileges }).then(
                                (ok) => ok && setSch(null),
                              )
                            }
                          >
                            {t('adm.save')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => setSch({ object: s.name, privileges: cur })}
                          >
                            {t('adm.edit')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="link-button"
                          onClick={() =>
                            setTbl({
                              schema: s.name,
                              table: '',
                              all: true,
                              privileges: [],
                              grantOption: false,
                              columns: {},
                            })
                          }
                        >
                          {t('adm.roles.allTables')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </>
      ) : null}

      <h4>{fixed ? t('adm.users.privileges') : t('adm.roles.tables')}</h4>
      <DataTable
        columns={[
          { key: 'object', label: t('adm.table'), value: (r: [string, PgAcl[]]) => r[0] },
          {
            key: 'privileges',
            label: t('adm.users.privileges'),
            value: (r: [string, PgAcl[]]) => r[1].map((a) => a.privilege).join(', '),
            render: (r: [string, PgAcl[]]) => (
              <code>{r[1].map((a) => `${a.privilege}${a.grantable ? '*' : ''}`).join(', ')}</code>
            ),
          },
          {
            key: '__a',
            label: t('adm.actions'),
            value: () => '',
            render: (r: [string, PgAcl[]]) => {
              const a = r[1][0]!;
              return (
                <span className="row-actions">
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => editTable(a.schema!, a.object)}
                  >
                    {t('adm.edit')}
                  </button>
                  <button
                    type="button"
                    className="link-button danger"
                    onClick={() =>
                      void set({
                        level: a.kind === 'S' ? 'sequence' : 'table',
                        schema: a.schema,
                        table: a.object,
                        privileges: [],
                        columns: {},
                      })
                    }
                  >
                    {t('adm.users.revoke')}
                  </button>
                </span>
              );
            },
          },
        ]}
        rows={grouped(
          mine(acl.tables).filter((a) => !fixed || (a.schema === fixed.schema && a.object === fixed.table)),
          (a) => `${a.schema}.${a.object}`,
        )}
        rowKey={(r) => r[0]}
        empty={t('adm.users.noSpecific')}
      />
      {mine(acl.columns).length ? (
        <p className="help">
          {t('adm.users.columnPrivs')} :{' '}
          {mine(acl.columns)
            .map((c) => `${c.privilege} (${c.schema}.${c.object}.${c.column})`)
            .join(', ')}
        </p>
      ) : null}
      {!tbl && !fixed ? (
        <button
          type="button"
          onClick={() =>
            setTbl({
              schema: 'public',
              table: '',
              all: false,
              privileges: [],
              grantOption: false,
              columns: {},
            })
          }
        >
          {t('adm.roles.grantTable')}
        </button>
      ) : null}
      {tbl ? (
        <form
          className="panel nested"
          onSubmit={(e) => {
            e.preventDefault();
            void set({
              level: 'table',
              schema: tbl.schema,
              table: tbl.all ? undefined : tbl.table,
              all: tbl.all,
              privileges: tbl.privileges,
              grantOption: tbl.grantOption,
              columns: tbl.all ? undefined : tbl.columns,
            }).then((ok) => ok && !fixed && setTbl(null));
          }}
        >
          {!fixed ? (
            <div className="form-row">
              <select
                aria-label={t('adm.schema')}
                value={tbl.schema}
                onChange={(e) => setTbl({ ...tbl, schema: e.target.value, table: '' })}
              >
                {(schemas.data ?? [])
                  .filter((s) => !s.system)
                  .map((s) => (
                    <option key={s.name}>{s.name}</option>
                  ))}
              </select>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={tbl.all}
                  onChange={(e) => setTbl({ ...tbl, all: e.target.checked })}
                />{' '}
                {t('adm.roles.allTablesIn', { schema: tbl.schema })}
              </label>
              {!tbl.all ? (
                <select
                  aria-label={t('adm.table')}
                  value={tbl.table}
                  onChange={(e) => (e.target.value ? editTable(tbl.schema, e.target.value) : undefined)}
                  required
                >
                  <option value="">{t('adm.table')}</option>
                  {(tables.data ?? []).map((x) => (
                    <option key={x.name}>{x.name}</option>
                  ))}
                </select>
              ) : null}
            </div>
          ) : (
            <h4>{t('adm.roles.grantOn', { role, target: `${fixed.schema}.${fixed.table}` })}</h4>
          )}
          {checks(PG_PRIVS.table, tbl.privileges, (p) => setTbl({ ...tbl, privileges: p }), 'table')}
          <label className="inline-check option-line">
            <input
              type="checkbox"
              checked={tbl.grantOption}
              onChange={(e) => setTbl({ ...tbl, grantOption: e.target.checked })}
            />{' '}
            WITH GRANT OPTION
          </label>
          {!tbl.all && tbl.table ? (
            <div className="column-privs">
              {PG_PRIVS.column.map((p) => (
                <label key={p} className="column-priv">
                  <code>{p}</code>
                  <select
                    multiple
                    size={Math.min(6, Math.max(2, cols.data?.length ?? 2))}
                    aria-label={`${p} (${t('adm.columns')})`}
                    disabled={tbl.privileges.includes(p)}
                    value={tbl.columns[p] ?? []}
                    onChange={(e) =>
                      setTbl({
                        ...tbl,
                        columns: { ...tbl.columns, [p]: [...e.target.selectedOptions].map((o) => o.value) },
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
          ) : null}
          <button type="submit" className="btn-primary" disabled={busy || (!tbl.all && !tbl.table)}>
            {t('adm.save')}
          </button>
          {!fixed ? (
            <button type="button" onClick={() => setTbl(null)}>
              {t('adm.cancel')}
            </button>
          ) : null}
        </form>
      ) : null}
    </>
  );
}
