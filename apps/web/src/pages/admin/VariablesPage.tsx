import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { admin, type AdminVariable } from '../../api';
import { DataTable, useAdminAction, type Column } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { useCurrentServer } from '../../session';

const DOC: Record<string, (name: string) => string> = {
  mysql: (n) => `https://dev.mysql.com/doc/refman/8.4/en/server-system-variables.html#sysvar_${n}`,
  mariadb: (n) => `https://mariadb.com/kb/en/server-system-variables/#${n.replace(/_/g, '_')}`,
  postgres: (n) =>
    `https://www.postgresql.org/docs/current/runtime-config.html#:~:text=${encodeURIComponent(n)}`,
  sqlite: (n) => `https://www.sqlite.org/pragma.html#pragma_${n}`,
};

/** Onglet « Variables » (MySQL : SHOW VARIABLES, PostgreSQL : pg_settings, SQLite : PRAGMA). */
export function VariablesPage() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const engine = server.engine;
  const q = useQuery({
    queryKey: ['admin', server.id, 'variables'],
    queryFn: () => admin.variables(server.id),
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [scope, setScope] = useState<'global' | 'session' | 'persist'>('global');
  const [category, setCategory] = useState('');
  const action = useAdminAction();
  const product = useQuery({
    queryKey: ['admin', server.id, 'status'],
    queryFn: () => admin.status(server.id),
    enabled: engine === 'mysql',
  });
  const doc = DOC[engine === 'mysql' && product.data?.product === 'MariaDB' ? 'mariadb' : engine]!;

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const list = q.data!.filter((v) => !category || v.category === category);
  const categories = [...new Set(q.data!.map((v) => v.category).filter(Boolean))].sort() as string[];

  const save = (v: AdminVariable, sc: 'global' | 'session' | 'persist' | 'reset') =>
    action.run(() => admin.setVariable(server.id, v.name, sc === 'reset' ? '' : value, sc), {
      message: t('adm.vars.saved', { name: v.name }),
      onDone: () => setEditing(null),
    });

  const cols: Column<AdminVariable>[] = [
    {
      key: 'name',
      label: engine === 'sqlite' ? 'PRAGMA' : t('adm.variable'),
      render: (v) => (
        <>
          <a href={doc(v.name)} target="_blank" rel="noreferrer">
            <code>{v.name}</code>
          </a>
          {v.description ? <div className="help">{v.description}</div> : null}
        </>
      ),
    },
    {
      key: 'value',
      label: t('adm.value'),
      render: (v) =>
        editing === v.name ? (
          <form
            className="var-edit"
            onSubmit={(e) => {
              e.preventDefault();
              void save(v, scope);
            }}
          >
            {v.choices ? (
              <select aria-label={v.name} value={value} onChange={(e) => setValue(e.target.value)}>
                {v.choices.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            ) : (
              <input aria-label={v.name} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
            )}
            {engine !== 'sqlite' ? (
              <select
                aria-label={t('adm.vars.scope')}
                value={scope}
                onChange={(e) => setScope(e.target.value as typeof scope)}
              >
                <option value="global">{engine === 'postgres' ? 'ALTER SYSTEM' : 'GLOBAL'}</option>
                <option value="session">SESSION</option>
                {engine === 'mysql' ? <option value="persist">PERSIST</option> : null}
              </select>
            ) : null}
            <button type="submit" className="btn-primary" disabled={action.busy}>
              {t('adm.save')}
            </button>
            <button type="button" onClick={() => setEditing(null)}>
              {t('adm.cancel')}
            </button>
            {engine === 'postgres' && v.source === 'configuration file' ? (
              <button type="button" className="link-button" onClick={() => void save(v, 'reset')}>
                ALTER SYSTEM RESET
              </button>
            ) : null}
          </form>
        ) : (
          <span className="var-value">
            {v.value ?? ''}
            {v.unit ? <span className="help"> {v.unit}</span> : null}
            {v.session !== null && v.session !== undefined ? (
              <div className="help">
                {t('adm.vars.session')} : {v.session}
              </div>
            ) : null}
            {v.pendingRestart ? <span className="badge">{t('adm.vars.restart')}</span> : null}
            {v.persistent ? <span className="badge">{t('adm.vars.persistent')}</span> : null}
          </span>
        ),
    },
    ...(engine === 'postgres'
      ? [
          {
            key: 'context',
            label: t('adm.vars.context'),
            render: (v: AdminVariable) =>
              t(`adm.vars.contexts.${v.context}`, { defaultValue: v.context ?? '' }),
          } as Column<AdminVariable>,
          { key: 'source', label: t('adm.vars.source') } as Column<AdminVariable>,
        ]
      : []),
    {
      key: '__edit',
      label: t('adm.actions'),
      value: () => '',
      render: (v) =>
        v.editable && editing !== v.name && !(engine === 'postgres' && v.context === 'internal') ? (
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setEditing(v.name);
              setValue(v.value ?? '');
              setScope(
                engine === 'postgres' && ['user', 'superuser'].includes(v.context ?? '')
                  ? 'session'
                  : 'global',
              );
            }}
          >
            {t('adm.edit')}
          </button>
        ) : null,
    },
  ];

  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {engine === 'sqlite' ? 'PRAGMA' : t('tabs.variables')}
      </h2>
      {engine === 'postgres' ? <Message kind="notice">{t('adm.vars.pgHelp')}</Message> : null}
      {engine === 'sqlite' ? <Message kind="notice">{t('adm.vars.sqliteHelp')}</Message> : null}
      {action.feedback}
      {categories.length ? (
        <div className="form-row">
          <label htmlFor="var-cat">{t('adm.all.category')}</label>
          <select id="var-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t('adm.all.allCategories')}</option>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
      ) : null}
      <DataTable columns={cols} rows={list} rowKey={(v) => v.name} filter />
    </section>
  );
}
