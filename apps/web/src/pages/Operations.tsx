import { MAINTENANCE, type TableMaintenance } from '@jsmydata/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { admin, api, ddl } from '../api';
import { useAdminAction } from '../components/AdminKit';
import { DdlFeedback, useDdl } from '../components/Ddl';
import { ErrorMessage, Loading, Message } from '../components/Message';
import { paths } from '../routes';
import { useCurrentServer } from '../session';

function useCollations(srv: string, enabled: boolean) {
  return useQuery({
    queryKey: ['nav', srv, 'collations'],
    queryFn: () => ddl.collations(srv),
    enabled,
    staleTime: 600_000,
  });
}

/** Onglet « Opérations » d'une table ou d'une vue. */
export function TableOperations() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const navigate = useNavigate();
  const { db, table } = useParams() as { db: string; table: string };
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? undefined;
  const e = server.engine;
  const s = useQuery({
    queryKey: ['structure', server.id, db, schema ?? '', table],
    queryFn: () => ddl.structure(server.id, db, table, schema),
  });
  const dbs = useQuery({
    queryKey: ['nav', server.id, 'dbs'],
    queryFn: () => api.databases(server.id),
    enabled: e === 'mysql',
  });
  const schemas = useQuery({
    queryKey: ['nav', server.id, 'schemas', db],
    queryFn: () => api.schemas(server.id, db),
    enabled: e === 'postgres',
  });
  const collations = useCollations(server.id, e === 'mysql');
  const d = useDdl();
  const op = (body: Record<string, unknown>, confirm = false, onDone?: () => void) =>
    d.run((p) => ddl.tableOperation(server.id, db, table, schema, { ...body, preview: p }), {
      confirm,
      onDone,
      dropped:
        body.action === 'rename' || body.action === 'drop'
          ? { srv: server.id, db, tables: [table] }
          : undefined,
    });

  const [move, setMove] = useState({ db, schema: schema ?? 'public', table });
  const [copy, setCopy] = useState({
    db,
    schema: schema ?? 'public',
    table: `${table}_copie`,
    mode: 'both',
    dropIfExists: false,
    switchTo: false,
  });
  const [opts, setOpts] = useState<{
    comment?: string;
    engine?: string;
    collation?: string;
    convertColumns: boolean;
    autoIncrement?: string;
  }>({ convertColumns: false });
  const [order, setOrder] = useState({ column: '', desc: false });

  if (s.isLoading) return <Loading />;
  if (s.error) return <ErrorMessage error={s.error} />;
  const detail = s.data!.detail;
  const isTable = detail.kind === 'table';
  const goTable = (name: string, targetDb = db, targetSchema = schema) =>
    navigate(paths.table(server.id, targetDb, name, 'structure', targetSchema));

  return (
    <section className="operations">
      <DdlFeedback ddl={d} />

      {/* Déplacer / renommer */}
      <form
        className="panel"
        onSubmit={(ev: FormEvent) => {
          ev.preventDefault();
          op(
            {
              action: 'rename',
              table: move.table,
              ...(e === 'mysql' ? { db: move.db } : e === 'postgres' ? { schema: move.schema } : {}),
            },
            false,
            () => goTable(move.table, e === 'mysql' ? move.db : db, e === 'postgres' ? move.schema : schema),
          );
        }}
      >
        <h2>{e === 'postgres' ? t('tops.moveSchema') : e === 'mysql' ? t('tops.move') : t('tops.rename')}</h2>
        <div className="form-row">
          {e === 'mysql' ? (
            <select
              aria-label="db"
              value={move.db}
              onChange={(ev) => setMove({ ...move, db: ev.target.value })}
            >
              {(dbs.data ?? []).map((x) => (
                <option key={x.name}>{x.name}</option>
              ))}
            </select>
          ) : null}
          {e === 'postgres' ? (
            <select
              aria-label="schema"
              value={move.schema}
              onChange={(ev) => setMove({ ...move, schema: ev.target.value })}
            >
              {(schemas.data ?? [])
                .filter((x) => !x.system)
                .map((x) => (
                  <option key={x.name}>{x.name}</option>
                ))}
            </select>
          ) : null}
          {e !== 'sqlite' ? <span>.</span> : null}
          <input
            aria-label={t('tops.rename')}
            value={move.table}
            onChange={(ev) => setMove({ ...move, table: ev.target.value })}
            required
          />
          <button type="submit" className="btn-primary" disabled={d.busy}>
            {t('ddl.go')}
          </button>
        </div>
      </form>

      {/* Options de table */}
      {isTable && e !== 'sqlite' ? (
        <form
          className="panel"
          onSubmit={(ev) => {
            ev.preventDefault();
            op({
              action: 'options',
              comment: opts.comment,
              engine: opts.engine,
              collation: opts.collation,
              convertColumns: opts.convertColumns,
              autoIncrement: opts.autoIncrement ? Number(opts.autoIncrement) : undefined,
            });
          }}
        >
          <h2>{t('tops.options')}</h2>
          <div className="form-row">
            <label htmlFor="op-comment">{t('tops.comment')}</label>
            <input
              id="op-comment"
              size={50}
              defaultValue={detail.comment ?? ''}
              onChange={(ev) => setOpts({ ...opts, comment: ev.target.value })}
            />
          </div>
          {e === 'mysql' ? (
            <>
              <div className="form-row">
                <label htmlFor="op-engine">{t('tops.engine')}</label>
                <select
                  id="op-engine"
                  defaultValue={detail.engine ?? ''}
                  onChange={(ev) => setOpts({ ...opts, engine: ev.target.value })}
                >
                  {['InnoDB', 'MyISAM', 'Aria', 'MEMORY', 'ARCHIVE', 'CSV'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label htmlFor="op-coll">{t('tops.collation')}</label>
                <select
                  id="op-coll"
                  defaultValue={detail.collation ?? ''}
                  onChange={(ev) => setOpts({ ...opts, collation: ev.target.value })}
                >
                  {(collations.data ?? []).map((c) => (
                    <option key={c.collation}>{c.collation}</option>
                  ))}
                </select>
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={opts.convertColumns}
                    onChange={(ev) => setOpts({ ...opts, convertColumns: ev.target.checked })}
                  />{' '}
                  {t('tops.convert')}
                </label>
              </div>
              <div className="form-row">
                <label htmlFor="op-ai">{t('tops.autoIncrement')}</label>
                <input
                  id="op-ai"
                  inputMode="numeric"
                  defaultValue={detail.autoIncrement ?? ''}
                  onChange={(ev) => setOpts({ ...opts, autoIncrement: ev.target.value })}
                />
              </div>
            </>
          ) : null}
          <div className="form-actions">
            <button type="submit" className="btn-primary" disabled={d.busy}>
              {t('ddl.go')}
            </button>
          </div>
        </form>
      ) : null}

      {/* Copier */}
      {isTable ? (
        <form
          className="panel"
          onSubmit={(ev) => {
            ev.preventDefault();
            const target = e === 'mysql' ? { db: copy.db } : e === 'postgres' ? { schema: copy.schema } : {};
            op(
              {
                action: 'copy',
                table: copy.table,
                mode: copy.mode,
                dropIfExists: copy.dropIfExists,
                ...target,
              },
              false,
              () => {
                if (copy.switchTo)
                  goTable(copy.table, e === 'mysql' ? copy.db : db, e === 'postgres' ? copy.schema : schema);
              },
            );
          }}
        >
          <h2>{e === 'postgres' ? t('tops.copySchema') : t('tops.copy')}</h2>
          <div className="form-row">
            {e === 'mysql' ? (
              <select
                aria-label="db"
                value={copy.db}
                onChange={(ev) => setCopy({ ...copy, db: ev.target.value })}
              >
                {(dbs.data ?? []).map((x) => (
                  <option key={x.name}>{x.name}</option>
                ))}
              </select>
            ) : null}
            {e === 'postgres' ? (
              <select
                aria-label="schema"
                value={copy.schema}
                onChange={(ev) => setCopy({ ...copy, schema: ev.target.value })}
              >
                {(schemas.data ?? [])
                  .filter((x) => !x.system)
                  .map((x) => (
                    <option key={x.name}>{x.name}</option>
                  ))}
              </select>
            ) : null}
            {e !== 'sqlite' ? <span>.</span> : null}
            <input
              aria-label={t('tops.copy')}
              value={copy.table}
              onChange={(ev) => setCopy({ ...copy, table: ev.target.value })}
              required
            />
          </div>
          <div className="form-row" role="radiogroup">
            {(['structure', 'both', 'data'] as const).map((m) => (
              <label key={m} className="inline-check">
                <input
                  type="radio"
                  name="copy-mode"
                  checked={copy.mode === m}
                  onChange={() => setCopy({ ...copy, mode: m })}
                />{' '}
                {t(`tops.modes.${m}`)}
              </label>
            ))}
          </div>
          <div className="form-row">
            <label className="inline-check">
              <input
                type="checkbox"
                checked={copy.dropIfExists}
                onChange={(ev) => setCopy({ ...copy, dropIfExists: ev.target.checked })}
              />{' '}
              {t('tops.dropIfExists')}
            </label>
            <label className="inline-check">
              <input
                type="checkbox"
                checked={copy.switchTo}
                onChange={(ev) => setCopy({ ...copy, switchTo: ev.target.checked })}
              />{' '}
              {t('tops.switch')}
            </label>
          </div>
          <div className="form-actions">
            <button type="submit" className="btn-primary" disabled={d.busy}>
              {t('ddl.go')}
            </button>
          </div>
        </form>
      ) : null}

      {/* Maintenance */}
      {isTable ? (
        <div className="panel">
          <h2>{t('tops.maintenance')}</h2>
          <ul className="op-links">
            {MAINTENANCE[e].map((m: TableMaintenance) => (
              <li key={m}>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => op({ action: 'maintenance', op: m })}
                >
                  {t(`dbstruct.bulk.${m}`)}
                </button>
              </li>
            ))}
          </ul>
          {e === 'mysql' ? (
            <div className="form-row">
              <label htmlFor="op-order">{t('tops.order')}</label>
              <select
                id="op-order"
                value={order.column}
                onChange={(ev) => setOrder({ ...order, column: ev.target.value })}
              >
                <option value="" />
                {s.data!.columns.map((c) => (
                  <option key={c.name}>{c.name}</option>
                ))}
              </select>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={order.desc}
                  onChange={(ev) => setOrder({ ...order, desc: ev.target.checked })}
                />{' '}
                {t('tops.desc')}
              </label>
              <button
                type="button"
                disabled={!order.column}
                onClick={() => op({ action: 'order', ...order })}
              >
                {t('ddl.go')}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {detail.kind === 'materialized_view' ? (
        <div className="panel">
          <button type="button" onClick={() => op({ action: 'refresh' })}>
            {t('tops.refresh')}
          </button>
        </div>
      ) : null}

      {!isTable && detail.viewDefinition ? (
        <EditView
          srv={server.id}
          db={db}
          schema={schema}
          name={table}
          select={detail.viewDefinition}
          materialized={detail.kind === 'materialized_view'}
        />
      ) : null}

      {/* Zone dangereuse */}
      <div className="panel danger-zone">
        <h2>{t('tops.danger')}</h2>
        <ul className="op-links">
          {isTable ? (
            <li>
              <button
                type="button"
                className="link-button danger"
                onClick={() => op({ action: 'truncate' }, true)}
              >
                {t('tops.truncate')}
              </button>
            </li>
          ) : null}
          <li>
            <button
              type="button"
              className="link-button danger"
              onClick={() =>
                op({ action: 'drop' }, true, () =>
                  navigate(paths.database(server.id, db, 'structure', schema)),
                )
              }
            >
              {isTable ? t('tops.drop') : t('tops.dropView')}
            </button>
          </li>
        </ul>
      </div>
    </section>
  );
}

function EditView(props: {
  srv: string;
  db: string;
  schema?: string;
  name: string;
  select: string;
  materialized: boolean;
}) {
  const { t } = useTranslation();
  const [select, setSelect] = useState(props.select);
  const d = useDdl();
  if (props.materialized) return null;
  return (
    <form
      className="panel"
      onSubmit={(ev) => {
        ev.preventDefault();
        void d.run((p) =>
          ddl.createView(props.srv, props.db, props.schema, {
            name: props.name,
            select,
            orReplace: true,
            preview: p,
          }),
        );
      }}
    >
      <h2>{t('tops.editView')}</h2>
      <DdlFeedback ddl={d} />
      <textarea
        className="sql-textarea"
        rows={8}
        value={select}
        aria-label={t('view.select')}
        onChange={(ev) => setSelect(ev.target.value)}
      />
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={d.busy}>
          {t('ddl.go')}
        </button>
      </div>
    </form>
  );
}

/** Onglet « Opérations » de la base : créer une table, renommer, copier, interclassement, commentaire, supprimer. */
export function DatabaseOperations() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const navigate = useNavigate();
  const { db } = useParams() as { db: string };
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? undefined;
  const e = server.engine;
  const collations = useCollations(server.id, e === 'mysql');
  const d = useDdl();
  const [rename, setRename] = useState(db);
  const [copy, setCopy] = useState({ name: `${db}_copie`, mode: 'both' });
  const [collation, setCollation] = useState('');
  const [convert, setConvert] = useState(false);
  const [comment, setComment] = useState('');
  const [newTable, setNewTable] = useState({ name: '', n: 4 });
  const op = (body: Record<string, unknown>, onDone?: () => void, confirm = false) =>
    d.run((p) => ddl.databaseOperation(server.id, db, { ...body, preview: p }), {
      onDone,
      confirm,
      dropped: body.action === 'rename' ? { srv: server.id, dbs: [db] } : undefined,
    });

  return (
    <section className="operations">
      <DdlFeedback ddl={d} />
      <CreateTableForm srv={server.id} db={db} schema={schema} value={newTable} onChange={setNewTable} />

      {e !== 'sqlite' ? (
        <>
          <form
            className="panel"
            onSubmit={(ev) => {
              ev.preventDefault();
              op({ action: 'rename', name: rename }, () => navigate(paths.database(server.id, rename)), true);
            }}
          >
            <h2>{t('dbops.rename')}</h2>
            <div className="form-row">
              <input
                aria-label={t('dbops.rename')}
                value={rename}
                onChange={(ev) => setRename(ev.target.value)}
                required
              />
              <button type="submit" className="btn-primary" disabled={d.busy || rename === db}>
                {t('ddl.go')}
              </button>
            </div>
          </form>

          <form
            className="panel"
            onSubmit={(ev) => {
              ev.preventDefault();
              op({ action: 'copy', name: copy.name, mode: e === 'postgres' ? 'both' : copy.mode });
            }}
          >
            <h2>{t('dbops.copy')}</h2>
            {e === 'postgres' ? <p className="help">{t('dbops.pgCopy')}</p> : null}
            <div className="form-row">
              <input
                aria-label={t('dbops.copy')}
                value={copy.name}
                onChange={(ev) => setCopy({ ...copy, name: ev.target.value })}
                required
              />
            </div>
            {e === 'mysql' ? (
              <div className="form-row" role="radiogroup">
                {(['structure', 'both', 'data'] as const).map((m) => (
                  <label key={m} className="inline-check">
                    <input
                      type="radio"
                      name="dbcopy-mode"
                      checked={copy.mode === m}
                      onChange={() => setCopy({ ...copy, mode: m })}
                    />{' '}
                    {t(`tops.modes.${m}`)}
                  </label>
                ))}
              </div>
            ) : null}
            <div className="form-actions">
              <button type="submit" className="btn-primary" disabled={d.busy}>
                {t('ddl.go')}
              </button>
            </div>
          </form>
        </>
      ) : null}

      {e === 'mysql' ? (
        <form
          className="panel"
          onSubmit={(ev) => {
            ev.preventDefault();
            op({ action: 'collation', collation, convertTables: convert });
          }}
        >
          <h2>{t('dbops.collation')}</h2>
          <div className="form-row">
            <select
              aria-label={t('dbops.collation')}
              value={collation}
              onChange={(ev) => setCollation(ev.target.value)}
              required
            >
              <option value="" />
              {(collations.data ?? []).map((c) => (
                <option key={c.collation}>{c.collation}</option>
              ))}
            </select>
            <label className="inline-check">
              <input type="checkbox" checked={convert} onChange={(ev) => setConvert(ev.target.checked)} />{' '}
              {t('dbops.convertTables')}
            </label>
            <button type="submit" className="btn-primary" disabled={d.busy || !collation}>
              {t('ddl.go')}
            </button>
          </div>
        </form>
      ) : null}

      {e === 'postgres' ? (
        <form
          className="panel"
          onSubmit={(ev) => {
            ev.preventDefault();
            op({ action: 'comment', comment });
          }}
        >
          <h2>{t('dbops.comment')}</h2>
          <div className="form-row">
            <input
              aria-label={t('dbops.comment')}
              size={50}
              value={comment}
              onChange={(ev) => setComment(ev.target.value)}
            />
            <button type="submit" className="btn-primary" disabled={d.busy}>
              {t('ddl.go')}
            </button>
          </div>
        </form>
      ) : null}

      {server.engine === 'postgres' ? <PgVacuum db={db} /> : null}
      {e !== 'sqlite' ? (
        <div className="panel danger-zone">
          <h2>{t('tops.danger')}</h2>
          <button
            type="button"
            className="link-button danger"
            onClick={() =>
              d.run((p) => ddl.dropDatabases(server.id, [db], p), {
                confirm: true,
                dropped: { srv: server.id, dbs: [db] },
                onDone: () => navigate(paths.server(server.id, 'databases')),
              })
            }
          >
            {t('dbops.drop')}
          </button>
        </div>
      ) : null}
    </section>
  );
}

export function CreateTableForm(props: {
  srv: string;
  db: string;
  schema?: string;
  value: { name: string; n: number };
  onChange: (v: { name: string; n: number }) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <form
      className="panel"
      onSubmit={(ev) => {
        ev.preventDefault();
        const base = paths
          .database(props.srv, props.db, 'structure', props.schema)
          .replace(/\/structure(\?|$)/, '/create-table$1');
        navigate(
          `${base}${base.includes('?') ? '&' : '?'}name=${encodeURIComponent(props.value.name)}&n=${props.value.n}`,
        );
      }}
    >
      <h2>{t('dbops.createTable')}</h2>
      <div className="form-row">
        <label htmlFor="nt-name">{t('dbstruct.tableName')}</label>
        <input
          id="nt-name"
          value={props.value.name}
          onChange={(ev) => props.onChange({ ...props.value, name: ev.target.value })}
          required
        />
        <label htmlFor="nt-n">{t('dbstruct.columns')}</label>
        <input
          id="nt-n"
          type="number"
          min={1}
          max={100}
          value={props.value.n}
          onChange={(ev) => props.onChange({ ...props.value, n: Math.max(1, Number(ev.target.value) || 1) })}
          style={{ width: 70 }}
        />
        <button type="submit" className="btn-primary">
          {t('ddl.go')}
        </button>
      </div>
    </form>
  );
}

/** « Créer une vue » depuis un résultat SQL ou l'onglet Opérations (?sql=…). */
export function CreateView() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const navigate = useNavigate();
  const { db } = useParams() as { db: string };
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? undefined;
  const e = server.engine;
  const d = useDdl();
  const [v, setV] = useState({
    name: '',
    select: search.get('sql') ?? '',
    orReplace: false,
    materialized: false,
    algorithm: '',
    security: '',
    checkOption: '',
  });
  return (
    <form
      className="panel"
      onSubmit={(ev) => {
        ev.preventDefault();
        void d.run(
          (p) =>
            ddl.createView(server.id, db, schema, {
              name: v.name,
              select: v.select,
              orReplace: v.orReplace,
              materialized: v.materialized,
              algorithm: v.algorithm || undefined,
              security: v.security || undefined,
              checkOption: v.checkOption || null,
              preview: p,
            }),
          { onDone: () => navigate(paths.table(server.id, db, v.name, 'browse', schema)) },
        );
      }}
    >
      <h2>{t('view.title')}</h2>
      <DdlFeedback ddl={d} />
      {e === 'sqlite' ? (
        <Message kind="notice">SQLite : OR REPLACE supprime puis recrée la vue.</Message>
      ) : null}
      <div className="form-row">
        <label htmlFor="v-name">{t('view.name')}</label>
        <input id="v-name" value={v.name} onChange={(ev) => setV({ ...v, name: ev.target.value })} required />
        <label className="inline-check">
          <input
            type="checkbox"
            checked={v.orReplace}
            onChange={(ev) => setV({ ...v, orReplace: ev.target.checked })}
          />{' '}
          {t('view.orReplace')}
        </label>
        {e === 'postgres' ? (
          <label className="inline-check">
            <input
              type="checkbox"
              checked={v.materialized}
              onChange={(ev) => setV({ ...v, materialized: ev.target.checked })}
            />{' '}
            {t('view.materialized')}
          </label>
        ) : null}
      </div>
      {e === 'mysql' ? (
        <div className="form-row">
          <label htmlFor="v-algo">{t('view.algorithm')}</label>
          <select
            id="v-algo"
            value={v.algorithm}
            onChange={(ev) => setV({ ...v, algorithm: ev.target.value })}
          >
            {['', 'UNDEFINED', 'MERGE', 'TEMPTABLE'].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
          <label htmlFor="v-sec">{t('view.security')}</label>
          <select id="v-sec" value={v.security} onChange={(ev) => setV({ ...v, security: ev.target.value })}>
            {['', 'DEFINER', 'INVOKER'].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {e !== 'sqlite' && !v.materialized ? (
        <div className="form-row">
          <label htmlFor="v-check">{t('view.check')}</label>
          <select
            id="v-check"
            value={v.checkOption}
            onChange={(ev) => setV({ ...v, checkOption: ev.target.value })}
          >
            {['', 'CASCADED', 'LOCAL'].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <label htmlFor="v-select">{t('view.select')}</label>
      <textarea
        id="v-select"
        className="sql-textarea"
        rows={8}
        value={v.select}
        onChange={(ev) => setV({ ...v, select: ev.target.value })}
        required
      />
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={d.busy}>
          {t('view.create')}
        </button>
      </div>
    </form>
  );
}

/** PostgreSQL : VACUUM de toute la base (ANALYZE, FULL, FREEZE). */
function PgVacuum({ db }: { db: string }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [o, setO] = useState({ analyze: true, full: false, freeze: false });
  const action = useAdminAction();
  return (
    <form
      className="panel"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(
          async () => ({ sql: [(await admin.maintenance(server.id, { db, ...o })).sql], executed: true }),
          {
            confirm: o.full ? t('dbops.vacuumFullConfirm') : undefined,
          },
        );
      }}
    >
      <h2>{t('dbops.vacuum')}</h2>
      {action.feedback}
      {(['analyze', 'full', 'freeze'] as const).map((k) => (
        <label key={k} className="inline-check option-line">
          <input type="checkbox" checked={o[k]} onChange={(e) => setO({ ...o, [k]: e.target.checked })} />{' '}
          {k.toUpperCase()} — {t(`dbops.vacuumOpts.${k}`)}
        </label>
      ))}
      <button type="submit" className="btn-primary" disabled={action.busy}>
        VACUUM
      </button>
    </form>
  );
}
