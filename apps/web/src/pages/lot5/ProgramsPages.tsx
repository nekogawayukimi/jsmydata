import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import {
  lot5,
  type EventForm,
  type EventInfo,
  type ExecuteResult,
  type PartitioningForm,
  type RoutineForm,
  type RoutineInfo,
  type TriggerForm,
  type TriggerInfo,
} from '../../api5';
import { DataTable, useAdminAction } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { Field, formatBytes, SqlBlock, usePlace, useSaveWithPreview } from './common';

// =================================================================== Routines

const emptyRoutine = (engine: string): RoutineForm => ({
  name: '',
  kind: 'PROCEDURE',
  params: [],
  returns: engine === 'postgres' ? 'void' : 'INT',
  body: engine === 'postgres' ? 'BEGIN\n  \nEND;' : 'BEGIN\n  \nEND',
  deterministic: false,
  security: engine === 'postgres' ? 'INVOKER' : 'DEFINER',
  dataAccess: 'CONTAINS SQL',
  language: 'plpgsql',
  volatility: 'VOLATILE',
  comment: '',
});

/** Onglet « Routines » : procédures et fonctions stockées. */
export function RoutinesPage() {
  const { t } = useTranslation();
  const { srv, db, schema, engine } = usePlace();
  const qc = useQueryClient();
  const key = ['l5', srv, 'routines', db, schema ?? ''];
  const q = useQuery({ queryKey: key, queryFn: () => lot5.routines(srv, db, schema) });
  const [edit, setEdit] = useState<{ form: RoutineForm; replace?: { id: string; kind: string } } | null>(
    null,
  );
  const [exec, setExec] = useState<RoutineInfo | null>(null);
  const [shown, setShown] = useState<{ name: string; sql: string } | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const action = useAdminAction();
  const reload = () => void qc.invalidateQueries({ queryKey: key });

  const open = async (r: RoutineInfo) => {
    const d = await lot5.routine(srv, db, r.id, r.kind, schema);
    setEdit({ form: d.form, replace: { id: r.id, kind: r.kind } });
  };
  const show = async (r: RoutineInfo) => {
    const d = await lot5.routine(srv, db, r.id, r.kind, schema);
    setShown({ name: r.name, sql: d.create });
  };

  if (edit)
    return (
      <RoutineEditor
        initial={edit.form}
        replace={edit.replace}
        onDone={() => {
          setEdit(null);
          reload();
        }}
      />
    );
  if (exec) return <RoutineExecute routine={exec} onBack={() => setExec(null)} />;

  return (
    <section className="admin-page">
      <h2>
        <Icon name="doc" /> {t('tabs.routines')}
      </h2>
      {q.isLoading ? <Loading /> : null}
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {action.feedback}
      {q.data ? (
        <DataTable<RoutineInfo>
          filter
          rows={q.data}
          rowKey={(r) => `${r.kind}:${r.id}`}
          empty={t('l5.routines.none')}
          columns={[
            {
              key: 'sel',
              label: '',
              render: (r) => (
                <input
                  type="checkbox"
                  aria-label={r.name}
                  checked={sel.includes(r.id)}
                  onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))}
                />
              ),
            },
            { key: 'name', label: t('l5.common.name'), render: (r) => <strong>{r.name}</strong> },
            {
              key: 'actions',
              label: t('l5.common.action'),
              render: (r) => (
                <span className="row-actions">
                  <button type="button" className="link-button" onClick={() => void open(r)}>
                    {t('l5.common.edit')}
                  </button>
                  <button type="button" className="link-button" onClick={() => setExec(r)}>
                    {t('l5.routines.execute')}
                  </button>
                  <button type="button" className="link-button" onClick={() => void show(r)}>
                    {t('l5.common.export')}
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void action.run(
                        () => lot5.dropRoutines(srv, db, [{ id: r.id, kind: r.kind }], schema),
                        {
                          confirm: t('l5.routines.confirmDrop', { name: r.name }),
                          onDone: reload,
                        },
                      )
                    }
                  >
                    {t('l5.common.drop')}
                  </button>
                </span>
              ),
            },
            { key: 'kind', label: t('l5.common.type') },
            { key: 'args', label: t('l5.routines.params') },
            { key: 'returns', label: t('l5.routines.returns') },
            ...(engine === 'postgres' ? [{ key: 'language', label: t('l5.routines.language') }] : []),
            { key: 'definer', label: engine === 'postgres' ? t('l5.common.owner') : t('l5.common.definer') },
            { key: 'comment', label: t('l5.common.comment') },
          ]}
        />
      ) : null}
      {sel.length ? (
        <div className="grid-bulk">
          <button
            type="button"
            onClick={() =>
              void action.run(
                () =>
                  lot5.dropRoutines(
                    srv,
                    db,
                    (q.data ?? []).filter((r) => sel.includes(r.id)).map((r) => ({ id: r.id, kind: r.kind })),
                    schema,
                  ),
                {
                  confirm: t('l5.common.confirmDropSelected', { count: sel.length }),
                  onDone: () => (setSel([]), reload()),
                },
              )
            }
          >
            {t('l5.common.dropSelected')}
          </button>
        </div>
      ) : null}
      {shown ? (
        <fieldset className="panel">
          <legend>{shown.name}</legend>
          <SqlBlock sql={shown.sql} />
          <button type="button" onClick={() => setShown(null)}>
            {t('l5.common.close')}
          </button>
        </fieldset>
      ) : null}
      <p className="link-bar">
        <button type="button" className="link-button" onClick={() => setEdit({ form: emptyRoutine(engine) })}>
          <Icon name="plus" /> {t('l5.routines.add')}
        </button>
      </p>
    </section>
  );
}

function RoutineEditor({
  initial,
  replace,
  onDone,
}: {
  initial: RoutineForm;
  replace?: { id: string; kind: string };
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { srv, db, schema, engine } = usePlace();
  const [f, setF] = useState<RoutineForm>(initial);
  const set = (patch: Partial<RoutineForm>) => setF((x) => ({ ...x, ...patch }));
  const saver = useSaveWithPreview(
    (preview) => lot5.saveRoutine(srv, db, { form: f, replace, preview }, schema),
    onDone,
  );
  const my = engine === 'mysql';
  return (
    <section className="admin-page">
      <h2>
        <Icon name="doc" />{' '}
        {replace ? t('l5.routines.editTitle', { name: replace.id }) : t('l5.routines.add')}
      </h2>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          saver.submit();
        }}
      >
        <fieldset className="panel">
          <legend>{t('l5.routines.details')}</legend>
          <Field label={t('l5.routines.name')}>
            <input required value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('l5.common.type')}>
            <select value={f.kind} onChange={(e) => set({ kind: e.target.value as RoutineForm['kind'] })}>
              <option value="PROCEDURE">PROCEDURE</option>
              <option value="FUNCTION">FUNCTION</option>
            </select>
          </Field>
          <div className="form-row">
            <span>{t('l5.routines.params')}</span>
            <table className="data">
              <thead>
                <tr>
                  {f.kind === 'PROCEDURE' || !my ? <th>{t('l5.routines.direction')}</th> : null}
                  <th>{t('l5.common.name')}</th>
                  <th>{t('l5.common.type')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {f.params.map((p, i) => (
                  <tr key={i}>
                    {f.kind === 'PROCEDURE' || !my ? (
                      <td>
                        <select
                          aria-label={t('l5.routines.direction')}
                          value={p.mode}
                          onChange={(e) =>
                            set({
                              params: f.params.map((x, j) =>
                                j === i ? { ...x, mode: e.target.value as typeof p.mode } : x,
                              ),
                            })
                          }
                        >
                          {['IN', 'OUT', 'INOUT', ...(my ? [] : ['VARIADIC'])].map((m) => (
                            <option key={m}>{m}</option>
                          ))}
                        </select>
                      </td>
                    ) : null}
                    <td>
                      <input
                        aria-label={t('l5.common.name')}
                        value={p.name}
                        onChange={(e) =>
                          set({
                            params: f.params.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                          })
                        }
                      />
                    </td>
                    <td>
                      <input
                        aria-label={t('l5.common.type')}
                        value={p.type}
                        placeholder={my ? 'INT, VARCHAR(255)…' : 'integer, text…'}
                        onChange={(e) =>
                          set({
                            params: f.params.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)),
                          })
                        }
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => set({ params: f.params.filter((_, j) => j !== i) })}
                      >
                        {t('l5.common.remove')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button
              type="button"
              onClick={() =>
                set({ params: [...f.params, { mode: 'IN', name: '', type: my ? 'INT' : 'integer' }] })
              }
            >
              {t('l5.routines.addParam')}
            </button>
          </div>
          {f.kind === 'FUNCTION' ? (
            <Field label={t('l5.routines.returns')}>
              <input value={f.returns ?? ''} onChange={(e) => set({ returns: e.target.value })} />
            </Field>
          ) : null}
          <Field label={t('l5.routines.definition')}>
            <textarea
              className="sql-textarea"
              rows={12}
              required
              spellCheck={false}
              value={f.body}
              onChange={(e) => set({ body: e.target.value })}
            />
          </Field>
          {my ? (
            <>
              <Field label={t('l5.routines.deterministic')}>
                <input
                  type="checkbox"
                  checked={Boolean(f.deterministic)}
                  onChange={(e) => set({ deterministic: e.target.checked })}
                />
              </Field>
              <Field label={t('l5.common.definer')} help={t('l5.common.definerHelp')}>
                <input value={f.definer ?? ''} onChange={(e) => set({ definer: e.target.value })} />
              </Field>
              <Field label={t('l5.routines.dataAccess')}>
                <select
                  value={f.dataAccess}
                  onChange={(e) => set({ dataAccess: e.target.value as RoutineForm['dataAccess'] })}
                >
                  {['CONTAINS SQL', 'NO SQL', 'READS SQL DATA', 'MODIFIES SQL DATA'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </Field>
            </>
          ) : (
            <>
              <Field label={t('l5.routines.language')}>
                <input value={f.language ?? ''} onChange={(e) => set({ language: e.target.value })} />
              </Field>
              {f.kind === 'FUNCTION' ? (
                <Field label={t('l5.routines.volatility')}>
                  <select
                    value={f.volatility}
                    onChange={(e) => set({ volatility: e.target.value as RoutineForm['volatility'] })}
                  >
                    {['VOLATILE', 'STABLE', 'IMMUTABLE'].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </Field>
              ) : null}
            </>
          )}
          <Field label={t('l5.routines.security')}>
            <select
              value={f.security}
              onChange={(e) => set({ security: e.target.value as RoutineForm['security'] })}
            >
              <option>DEFINER</option>
              <option>INVOKER</option>
            </select>
          </Field>
          <Field label={t('l5.common.comment')}>
            <input
              className="wide-input"
              value={f.comment ?? ''}
              onChange={(e) => set({ comment: e.target.value })}
            />
          </Field>
        </fieldset>
        {saver.feedback}
        {saver.buttons(
          <button type="button" onClick={onDone}>
            {t('l5.common.cancel')}
          </button>,
        )}
      </form>
    </section>
  );
}

function RoutineExecute({ routine, onBack }: { routine: RoutineInfo; onBack: () => void }) {
  const { t } = useTranslation();
  const { srv, db, schema } = usePlace();
  const detail = useQuery({
    queryKey: ['l5', srv, 'routine', db, schema ?? '', routine.id],
    queryFn: () => lot5.routine(srv, db, routine.id, routine.kind, schema),
  });
  const [values, setValues] = useState<Record<string, string | null>>({});
  const [res, setRes] = useState<ExecuteResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setRes(await lot5.executeRoutine(srv, db, routine.id, routine.kind, values, schema));
    } catch (err) {
      setError(err);
    }
  };
  const inputs = (detail.data?.form.params ?? []).filter((p) => p.mode !== 'OUT');
  return (
    <section className="admin-page">
      <h2>
        <Icon name="doc" /> {t('l5.routines.executeTitle', { name: routine.name })}
      </h2>
      {detail.isLoading ? <Loading /> : null}
      <form onSubmit={(e) => void run(e)}>
        <fieldset className="panel">
          <legend>{t('l5.routines.params')}</legend>
          {!inputs.length ? <p className="muted">{t('l5.routines.noParams')}</p> : null}
          {inputs.map((p) => (
            <Field key={p.name} label={`${p.name} (${p.type})`}>
              <input
                value={values[p.name] ?? ''}
                disabled={values[p.name] === null}
                onChange={(e) => setValues({ ...values, [p.name]: e.target.value })}
              />
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={values[p.name] === null}
                  onChange={(e) => setValues({ ...values, [p.name]: e.target.checked ? null : '' })}
                />
                NULL
              </label>
            </Field>
          ))}
        </fieldset>
        <div className="form-actions">
          <button type="button" onClick={onBack}>
            {t('l5.common.back')}
          </button>
          <button type="submit" className="btn-primary">
            {t('l5.common.go')}
          </button>
        </div>
      </form>
      {error ? <ErrorMessage error={error} /> : null}
      {res?.results.map((r, i) => (
        <div key={i} className="statement-result">
          <pre className="sql-box">{r.sql}</pre>
          {r.returnsRows && r.fields ? (
            <table className="data">
              <thead>
                <tr>
                  {r.fields.map((f) => (
                    <th key={f.name}>{f.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(r.rows ?? []).map((row, j) => (
                  <tr key={j}>
                    {row.map((c, k) => (
                      <td key={k}>
                        {c === null ? <i>NULL</i> : typeof c === 'object' ? JSON.stringify(c) : String(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Message kind="success">{t('l5.routines.affected', { count: r.affectedRows ?? 0 })}</Message>
          )}
        </div>
      ))}
    </section>
  );
}

// =================================================================== Événements

const INTERVALS = [
  'YEAR',
  'QUARTER',
  'MONTH',
  'DAY',
  'HOUR',
  'MINUTE',
  'WEEK',
  'SECOND',
  'YEAR_MONTH',
  'DAY_HOUR',
  'DAY_MINUTE',
  'DAY_SECOND',
  'HOUR_MINUTE',
  'HOUR_SECOND',
  'MINUTE_SECOND',
];
const emptyEvent = (): EventForm => ({
  name: '',
  status: 'ENABLED',
  type: 'RECURRING',
  intervalValue: '1',
  intervalField: 'DAY',
  executeAt: '',
  starts: '',
  ends: '',
  body: '',
  preserve: false,
  definer: '',
  comment: '',
});

/** Onglet « Événements » (MySQL / MariaDB) et état du planificateur. */
export function EventsPage() {
  const { t } = useTranslation();
  const { srv, db } = usePlace();
  const qc = useQueryClient();
  const key = ['l5', srv, 'events', db];
  const q = useQuery({ queryKey: key, queryFn: () => lot5.events(srv, db) });
  const [edit, setEdit] = useState<{ form: EventForm; replace?: string } | null>(null);
  const [shown, setShown] = useState<{ name: string; sql: string } | null>(null);
  const action = useAdminAction();
  const reload = () => void qc.invalidateQueries({ queryKey: key });
  const sched = q.data?.scheduler;

  if (edit)
    return (
      <EventEditor initial={edit.form} replace={edit.replace} onDone={() => (setEdit(null), reload())} />
    );

  return (
    <section className="admin-page">
      <h2>
        <Icon name="doc" /> {t('tabs.events')}
      </h2>
      {q.isLoading ? <Loading /> : null}
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {action.feedback}
      {sched ? (
        <p>
          {t('l5.events.scheduler')}{' '}
          <strong>{sched === 'ON' ? t('l5.common.on') : sched === 'OFF' ? t('l5.common.off') : sched}</strong>{' '}
          {sched === 'ON' || sched === 'OFF' ? (
            <button
              type="button"
              className="link-button"
              onClick={() =>
                void action.run(() => lot5.scheduler(srv, db, sched !== 'ON'), { onDone: reload })
              }
            >
              {sched === 'ON' ? t('l5.events.turnOff') : t('l5.events.turnOn')}
            </button>
          ) : null}
        </p>
      ) : null}
      {q.data ? (
        <DataTable<EventInfo>
          filter
          rows={q.data.events}
          rowKey={(r) => r.name}
          empty={t('l5.events.none')}
          columns={[
            { key: 'name', label: t('l5.common.name'), render: (r) => <strong>{r.name}</strong> },
            {
              key: 'actions',
              label: t('l5.common.action'),
              render: (r) => (
                <span className="row-actions">
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void lot5.event(srv, db, r.name).then((d) => setEdit({ form: d.form, replace: r.name }))
                    }
                  >
                    {t('l5.common.edit')}
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void lot5.event(srv, db, r.name).then((d) => setShown({ name: r.name, sql: d.create }))
                    }
                  >
                    {t('l5.common.export')}
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void action.run(() => lot5.dropEvents(srv, db, [r.name]), {
                        confirm: t('l5.events.confirmDrop', { name: r.name }),
                        onDone: reload,
                      })
                    }
                  >
                    {t('l5.common.drop')}
                  </button>
                </span>
              ),
            },
            { key: 'status', label: t('l5.events.status') },
            { key: 'type', label: t('l5.common.type') },
            { key: 'schedule', label: t('l5.events.schedule') },
            { key: 'lastExecuted', label: t('l5.events.lastExecuted') },
            { key: 'comment', label: t('l5.common.comment') },
          ]}
        />
      ) : null}
      {shown ? (
        <fieldset className="panel">
          <legend>{shown.name}</legend>
          <SqlBlock sql={shown.sql} />
          <button type="button" onClick={() => setShown(null)}>
            {t('l5.common.close')}
          </button>
        </fieldset>
      ) : null}
      <p className="link-bar">
        <button type="button" className="link-button" onClick={() => setEdit({ form: emptyEvent() })}>
          <Icon name="plus" /> {t('l5.events.add')}
        </button>
      </p>
    </section>
  );
}

function EventEditor({
  initial,
  replace,
  onDone,
}: {
  initial: EventForm;
  replace?: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { srv, db } = usePlace();
  const [f, setF] = useState<EventForm>(initial);
  const set = (patch: Partial<EventForm>) => setF((x) => ({ ...x, ...patch }));
  const clean = () => ({
    ...f,
    executeAt: f.executeAt || undefined,
    starts: f.starts || undefined,
    ends: f.ends || undefined,
  });
  const saver = useSaveWithPreview(
    (preview) => lot5.saveEvent(srv, db, { form: clean(), replace, preview }),
    onDone,
  );
  return (
    <section className="admin-page">
      <h2>
        <Icon name="doc" /> {replace ? t('l5.events.editTitle', { name: replace }) : t('l5.events.add')}
      </h2>
      <form onSubmit={(e) => (e.preventDefault(), saver.submit())}>
        <fieldset className="panel">
          <legend>{t('l5.events.details')}</legend>
          <Field label={t('l5.events.name')}>
            <input required value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('l5.events.status')}>
            <select value={f.status} onChange={(e) => set({ status: e.target.value as EventForm['status'] })}>
              <option value="ENABLED">ENABLED</option>
              <option value="DISABLED">DISABLED</option>
              <option value="SLAVESIDE_DISABLED">SLAVESIDE_DISABLED</option>
            </select>
          </Field>
          <Field label={t('l5.events.eventType')}>
            <select value={f.type} onChange={(e) => set({ type: e.target.value as EventForm['type'] })}>
              <option value="ONE TIME">ONE TIME</option>
              <option value="RECURRING">RECURRING</option>
            </select>
          </Field>
          {f.type === 'ONE TIME' ? (
            <Field label={t('l5.events.executeAt')}>
              <input
                type="datetime-local"
                step={1}
                value={f.executeAt ?? ''}
                onChange={(e) => set({ executeAt: e.target.value })}
              />
            </Field>
          ) : (
            <>
              <div className="form-row">
                <span>{t('l5.events.every')}</span>
                <input
                  className="short-input"
                  aria-label={t('l5.events.every')}
                  value={f.intervalValue ?? ''}
                  onChange={(e) => set({ intervalValue: e.target.value })}
                />
                <select
                  aria-label={t('l5.events.unit')}
                  value={f.intervalField}
                  onChange={(e) => set({ intervalField: e.target.value })}
                >
                  {INTERVALS.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </div>
              <Field label={t('l5.events.starts')}>
                <input
                  type="datetime-local"
                  step={1}
                  value={f.starts ?? ''}
                  onChange={(e) => set({ starts: e.target.value })}
                />
              </Field>
              <Field label={t('l5.events.ends')}>
                <input
                  type="datetime-local"
                  step={1}
                  value={f.ends ?? ''}
                  onChange={(e) => set({ ends: e.target.value })}
                />
              </Field>
            </>
          )}
          <Field label={t('l5.routines.definition')}>
            <textarea
              className="sql-textarea"
              rows={8}
              required
              spellCheck={false}
              value={f.body}
              onChange={(e) => set({ body: e.target.value })}
            />
          </Field>
          <Field label={t('l5.events.preserve')}>
            <input
              type="checkbox"
              checked={f.preserve}
              onChange={(e) => set({ preserve: e.target.checked })}
            />
          </Field>
          <Field label={t('l5.common.definer')} help={t('l5.common.definerHelp')}>
            <input value={f.definer ?? ''} onChange={(e) => set({ definer: e.target.value })} />
          </Field>
          <Field label={t('l5.common.comment')}>
            <input
              className="wide-input"
              value={f.comment ?? ''}
              onChange={(e) => set({ comment: e.target.value })}
            />
          </Field>
        </fieldset>
        {saver.feedback}
        {saver.buttons(
          <button type="button" onClick={onDone}>
            {t('l5.common.cancel')}
          </button>,
        )}
      </form>
    </section>
  );
}

// =================================================================== Déclencheurs

/** Onglet « Déclencheurs » (base, ou table si :table est présent). */
export function TriggersPage() {
  const { t } = useTranslation();
  const { srv, db, schema, table, engine } = usePlace();
  const qc = useQueryClient();
  const key = ['l5', srv, 'triggers', db, schema ?? '', table ?? ''];
  const q = useQuery({ queryKey: key, queryFn: () => lot5.triggers(srv, db, schema, table) });
  const [edit, setEdit] = useState<{ form: TriggerForm; replace?: { name: string; table: string } } | null>(
    null,
  );
  const [shown, setShown] = useState<{ name: string; sql: string } | null>(null);
  const action = useAdminAction();
  const reload = () => void qc.invalidateQueries({ queryKey: key });

  const blank: TriggerForm = {
    name: '',
    table: table ?? '',
    timing: 'BEFORE',
    events: ['INSERT'],
    forEach: 'ROW',
    body: engine === 'postgres' ? (q.data?.functions?.[0] ?? '') : '',
    when: '',
    definer: '',
  };

  if (edit)
    return (
      <TriggerEditor
        initial={edit.form}
        replace={edit.replace}
        functions={q.data?.functions}
        onDone={() => (setEdit(null), reload())}
      />
    );

  return (
    <section className="admin-page">
      <h2>
        <Icon name="doc" /> {t('tabs.triggers')}
      </h2>
      {q.isLoading ? <Loading /> : null}
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {action.feedback}
      {q.data ? (
        <DataTable<TriggerInfo>
          filter
          rows={q.data.triggers}
          rowKey={(r) => `${r.table}.${r.name}`}
          empty={t('l5.triggers.none')}
          columns={[
            { key: 'name', label: t('l5.common.name'), render: (r) => <strong>{r.name}</strong> },
            ...(table ? [] : [{ key: 'table', label: t('l5.common.table') }]),
            {
              key: 'actions',
              label: t('l5.common.action'),
              render: (r) => (
                <span className="row-actions">
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void lot5
                        .trigger(srv, db, r.name, schema)
                        .then((d) => setEdit({ form: d.form, replace: { name: r.name, table: r.table } }))
                    }
                  >
                    {t('l5.common.edit')}
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void lot5
                        .trigger(srv, db, r.name, schema)
                        .then((d) => setShown({ name: r.name, sql: d.create }))
                    }
                  >
                    {t('l5.common.export')}
                  </button>
                  {engine === 'postgres' ? (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        void action.run(
                          () => lot5.toggleTrigger(srv, db, r.name, r.table, !r.enabled, schema),
                          { onDone: reload },
                        )
                      }
                    >
                      {r.enabled ? t('l5.triggers.disable') : t('l5.triggers.enable')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void action.run(
                        () => lot5.dropTriggers(srv, db, [{ name: r.name, table: r.table }], schema),
                        {
                          confirm: t('l5.triggers.confirmDrop', { name: r.name }),
                          onDone: reload,
                        },
                      )
                    }
                  >
                    {t('l5.common.drop')}
                  </button>
                </span>
              ),
            },
            { key: 'timing', label: t('l5.triggers.time') },
            { key: 'event', label: t('l5.triggers.event') },
            ...(engine === 'postgres'
              ? [
                  {
                    key: 'enabled',
                    label: t('l5.events.status'),
                    render: (r: TriggerInfo) => (r.enabled ? t('l5.common.on') : t('l5.common.off')),
                  },
                ]
              : []),
            ...(engine === 'mysql' ? [{ key: 'definer', label: t('l5.common.definer') }] : []),
          ]}
        />
      ) : null}
      {shown ? (
        <fieldset className="panel">
          <legend>{shown.name}</legend>
          <SqlBlock sql={shown.sql} />
          <button type="button" onClick={() => setShown(null)}>
            {t('l5.common.close')}
          </button>
        </fieldset>
      ) : null}
      <p className="link-bar">
        <button type="button" className="link-button" onClick={() => setEdit({ form: blank })}>
          <Icon name="plus" /> {t('l5.triggers.add')}
        </button>
      </p>
    </section>
  );
}

function TriggerEditor({
  initial,
  replace,
  functions,
  onDone,
}: {
  initial: TriggerForm;
  replace?: { name: string; table: string };
  functions?: string[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { srv, db, schema, engine } = usePlace();
  const [f, setF] = useState<TriggerForm>(initial);
  const set = (patch: Partial<TriggerForm>) => setF((x) => ({ ...x, ...patch }));
  const tables = useQuery({
    queryKey: ['nav', srv, 'tables', db, schema ?? ''],
    queryFn: () => api.tables(srv, db, schema),
  });
  const columns = useQuery({
    queryKey: ['nav', srv, 'columns', db, schema ?? '', f.table],
    queryFn: () => api.columns(srv, db, f.table, schema),
    enabled: Boolean(f.table) && engine !== 'mysql',
  });
  const saver = useSaveWithPreview(
    (preview) =>
      lot5.saveTrigger(
        srv,
        db,
        {
          form: {
            ...f,
            columns: f.columns?.length ? f.columns : undefined,
            when: f.when || undefined,
            definer: f.definer || undefined,
          },
          replace,
          preview,
        },
        schema,
      ),
    onDone,
  );
  const multi = engine === 'postgres';
  const events: TriggerForm['events'] = multi
    ? ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']
    : ['INSERT', 'UPDATE', 'DELETE'];
  return (
    <section className="admin-page">
      <h2>
        <Icon name="doc" />{' '}
        {replace ? t('l5.triggers.editTitle', { name: replace.name }) : t('l5.triggers.add')}
      </h2>
      <form onSubmit={(e) => (e.preventDefault(), saver.submit())}>
        <fieldset className="panel">
          <legend>{t('l5.triggers.details')}</legend>
          <Field label={t('l5.triggers.name')}>
            <input required value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t('l5.common.table')}>
            <select required value={f.table} onChange={(e) => set({ table: e.target.value, columns: [] })}>
              <option value="" />
              {(tables.data ?? []).map((x) => (
                <option key={x.name}>{x.name}</option>
              ))}
            </select>
          </Field>
          <Field label={t('l5.triggers.time')}>
            <select
              value={f.timing}
              onChange={(e) => set({ timing: e.target.value as TriggerForm['timing'] })}
            >
              <option>BEFORE</option>
              <option>AFTER</option>
              {engine !== 'mysql' ? <option>INSTEAD OF</option> : null}
            </select>
          </Field>
          <div className="form-row">
            <span>{t('l5.triggers.event')}</span>
            {multi ? (
              events.map((ev) => (
                <label key={ev} className="inline-check">
                  <input
                    type="checkbox"
                    checked={f.events.includes(ev)}
                    onChange={(e) =>
                      set({ events: e.target.checked ? [...f.events, ev] : f.events.filter((x) => x !== ev) })
                    }
                  />
                  {ev}
                </label>
              ))
            ) : (
              <select
                aria-label={t('l5.triggers.event')}
                value={f.events[0]}
                onChange={(e) => set({ events: [e.target.value as TriggerForm['events'][number]] })}
              >
                {events.map((ev) => (
                  <option key={ev}>{ev}</option>
                ))}
              </select>
            )}
          </div>
          {engine !== 'mysql' && f.events.includes('UPDATE') ? (
            <div className="form-row">
              <span>{t('l5.triggers.updateOf')}</span>
              {(columns.data ?? []).map((c) => (
                <label key={c.name} className="inline-check">
                  <input
                    type="checkbox"
                    checked={(f.columns ?? []).includes(c.name)}
                    onChange={(e) =>
                      set({
                        columns: e.target.checked
                          ? [...(f.columns ?? []), c.name]
                          : (f.columns ?? []).filter((x) => x !== c.name),
                      })
                    }
                  />
                  {c.name}
                </label>
              ))}
            </div>
          ) : null}
          {engine === 'postgres' ? (
            <Field label={t('l5.triggers.forEach')}>
              <select
                value={f.forEach}
                onChange={(e) => set({ forEach: e.target.value as TriggerForm['forEach'] })}
              >
                <option>ROW</option>
                <option>STATEMENT</option>
              </select>
            </Field>
          ) : null}
          {engine !== 'mysql' ? (
            <Field label="WHEN">
              <input
                className="wide-input"
                value={f.when ?? ''}
                onChange={(e) => set({ when: e.target.value })}
                placeholder="NEW.col > 0"
              />
            </Field>
          ) : null}
          {engine === 'postgres' ? (
            <Field label={t('l5.triggers.function')} help={t('l5.triggers.functionHelp')}>
              <input
                list="trigger-functions"
                required
                value={f.body}
                onChange={(e) => set({ body: e.target.value })}
              />
              <datalist id="trigger-functions">
                {(functions ?? []).map((fn) => (
                  <option key={fn} value={fn} />
                ))}
              </datalist>
            </Field>
          ) : (
            <Field label={t('l5.routines.definition')}>
              <textarea
                className="sql-textarea"
                rows={8}
                required
                spellCheck={false}
                value={f.body}
                onChange={(e) => set({ body: e.target.value })}
                placeholder={engine === 'mysql' ? 'SET NEW.updated_at = NOW()' : 'UPDATE log SET n = n + 1;'}
              />
            </Field>
          )}
          {engine === 'mysql' ? (
            <Field label={t('l5.common.definer')} help={t('l5.common.definerHelp')}>
              <input value={f.definer ?? ''} onChange={(e) => set({ definer: e.target.value })} />
            </Field>
          ) : null}
        </fieldset>
        {saver.feedback}
        {saver.buttons(
          <button type="button" onClick={onDone}>
            {t('l5.common.cancel')}
          </button>,
        )}
      </form>
    </section>
  );
}

// =================================================================== Partitions (onglet Structure de la table)

const ACTIONS = ['ANALYZE', 'CHECK', 'OPTIMIZE', 'REBUILD', 'REPAIR', 'TRUNCATE', 'DROP'] as const;

export function PartitionsPanel() {
  const { t } = useTranslation();
  const { srv, db, schema, table, engine } = usePlace();
  const qc = useQueryClient();
  const key = ['l5', srv, 'partitions', db, schema ?? '', table ?? ''];
  const q = useQuery({
    queryKey: key,
    queryFn: () => lot5.partitions(srv, db, table!, schema),
    enabled: Boolean(table),
  });
  const action = useAdminAction();
  const [sel, setSel] = useState<string[]>([]);
  const [form, setForm] = useState<PartitioningForm | null>(null);
  const [result, setResult] = useState<{ fields: { name: string }[]; rows: unknown[][] } | null>(null);
  const reload = () => void qc.invalidateQueries({ queryKey: key });
  if (engine === 'sqlite' || !q.data?.supported) return null;
  const d = q.data;
  const run = (body: Record<string, unknown>, confirm?: string) =>
    void action.run(
      async () => {
        const r = await lot5.partitionAction(srv, db, table!, body, schema);
        setResult(r.result ?? null);
        return r;
      },
      { confirm, onDone: () => (setSel([]), reload()) },
    );

  return (
    <fieldset className="panel">
      <legend>{t('l5.partitions.title')}</legend>
      {action.feedback}
      {d.partitioned ? (
        <>
          <p>
            {t('l5.partitions.key')} <code>{d.key}</code>
          </p>
          <table className="data">
            <thead>
              <tr>
                <th />
                <th>{t('l5.common.name')}</th>
                <th>{t('l5.partitions.values')}</th>
                <th className="num">{t('l5.partitions.rows')}</th>
                <th className="num">{t('l5.partitions.data')}</th>
                <th className="num">{t('l5.partitions.index')}</th>
              </tr>
            </thead>
            <tbody>
              {d.parts.map((p) => (
                <tr key={`${p.name}.${p.subpartition ?? ''}`}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={p.name}
                      checked={sel.includes(p.name)}
                      onChange={(e) =>
                        setSel(
                          e.target.checked ? [...new Set([...sel, p.name])] : sel.filter((x) => x !== p.name),
                        )
                      }
                    />
                  </td>
                  <td>
                    {p.name}
                    {p.subpartition ? ` / ${p.subpartition}` : ''}
                  </td>
                  <td>
                    <code>{p.description}</code>
                  </td>
                  <td className="num">{p.rows ?? ''}</td>
                  <td className="num">{formatBytes(p.dataLength)}</td>
                  <td className="num">{formatBytes(p.indexLength)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="grid-bulk">
            <span>{t('l5.partitions.withSelected')}</span>
            {(engine === 'mysql'
              ? ACTIONS
              : (['ANALYZE', 'REBUILD', 'TRUNCATE', 'DETACH', 'DROP'] as const)
            ).map((a) => (
              <button
                key={a}
                type="button"
                disabled={!sel.length}
                onClick={() =>
                  run(
                    { action: a, partitions: sel },
                    ['TRUNCATE', 'DROP', 'DETACH'].includes(a)
                      ? t('l5.partitions.confirm', { action: a, list: sel.join(', ') })
                      : undefined,
                  )
                }
              >
                {a}
              </button>
            ))}
          </div>
          {result ? (
            <table className="data">
              <thead>
                <tr>
                  {result.fields.map((f) => (
                    <th key={f.name}>{f.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((c, j) => (
                      <td key={j}>{String(c ?? '')}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <p className="link-bar">
            <button
              type="button"
              className="link-button"
              onClick={() =>
                setForm({
                  method: (d.parts[0]?.method.replace(/\s.*$/, '') as PartitioningForm['method']) || 'RANGE',
                  expression: '',
                  partitions: [{ name: '', values: '' }],
                })
              }
            >
              <Icon name="plus" /> {t('l5.partitions.add')}
            </button>
            {engine === 'mysql' ? (
              <button
                type="button"
                className="link-button"
                onClick={() => run({ action: 'REMOVE' }, t('l5.partitions.confirmRemove'))}
              >
                {t('l5.partitions.remove')}
              </button>
            ) : null}
          </p>
        </>
      ) : (
        <>
          <p className="muted">{t('l5.partitions.none')}</p>
          {engine === 'mysql' ? (
            <p className="link-bar">
              <button
                type="button"
                className="link-button"
                onClick={() =>
                  setForm({ method: 'RANGE', expression: '', partitions: [{ name: 'p0', values: '' }] })
                }
              >
                {t('l5.partitions.partition')}
              </button>
            </p>
          ) : (
            <p className="help">{t('l5.partitions.pgHelp')}</p>
          )}
        </>
      )}
      {form ? (
        <PartitioningEditor
          form={form}
          adding={d.partitioned}
          onChange={setForm}
          onCancel={() => setForm(null)}
          onSubmit={(preview) =>
            lot5.partitionAction(
              srv,
              db,
              table!,
              { action: d.partitioned ? 'ADD' : 'PARTITION', form, preview },
              schema,
            )
          }
          onDone={() => (setForm(null), reload())}
        />
      ) : null}
    </fieldset>
  );
}

function PartitioningEditor(props: {
  form: PartitioningForm;
  adding: boolean;
  onChange: (f: PartitioningForm) => void;
  onCancel: () => void;
  onSubmit: (preview: boolean) => ReturnType<typeof lot5.partitionAction>;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { engine } = usePlace();
  const f = props.form;
  const set = (patch: Partial<PartitioningForm>) => props.onChange({ ...f, ...patch });
  const saver = useSaveWithPreview(props.onSubmit, props.onDone);
  const hash = /HASH|KEY/.test(f.method);
  return (
    <form onSubmit={(e) => (e.preventDefault(), saver.submit())}>
      {engine === 'mysql' && !props.adding ? (
        <>
          <Field label={t('l5.partitions.method')}>
            <select
              value={f.method}
              onChange={(e) => set({ method: e.target.value as PartitioningForm['method'] })}
            >
              {[
                'RANGE',
                'LIST',
                'HASH',
                'KEY',
                'RANGE COLUMNS',
                'LIST COLUMNS',
                'LINEAR HASH',
                'LINEAR KEY',
              ].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </Field>
          <Field label={t('l5.partitions.expression')} help={t('l5.partitions.expressionHelp')}>
            <input
              className="wide-input"
              value={f.expression}
              onChange={(e) => set({ expression: e.target.value })}
            />
          </Field>
        </>
      ) : null}
      {hash && engine === 'mysql' ? (
        <Field label={t('l5.partitions.count')}>
          <input
            type="number"
            min={1}
            value={f.count ?? 2}
            onChange={(e) => set({ count: Number(e.target.value) })}
          />
        </Field>
      ) : (
        <table className="data">
          <thead>
            <tr>
              <th>{t('l5.common.name')}</th>
              <th>
                {engine === 'postgres'
                  ? t('l5.partitions.bound')
                  : f.method.startsWith('RANGE')
                    ? 'VALUES LESS THAN'
                    : 'VALUES IN'}
              </th>
              <th />
            </tr>
          </thead>
          <tbody>
            {f.partitions.map((p, i) => (
              <tr key={i}>
                <td>
                  <input
                    aria-label={t('l5.common.name')}
                    value={p.name}
                    onChange={(e) =>
                      set({
                        partitions: f.partitions.map((x, j) =>
                          j === i ? { ...x, name: e.target.value } : x,
                        ),
                      })
                    }
                  />
                </td>
                <td>
                  <input
                    className="wide-input"
                    aria-label={t('l5.partitions.values')}
                    placeholder={
                      engine === 'postgres'
                        ? 'FROM (2024) TO (2025) | IN (…) | DEFAULT'
                        : f.method.startsWith('RANGE')
                          ? '2024 | MAXVALUE'
                          : '1, 2, 3'
                    }
                    value={p.values}
                    onChange={(e) =>
                      set({
                        partitions: f.partitions.map((x, j) =>
                          j === i ? { ...x, values: e.target.value } : x,
                        ),
                      })
                    }
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => set({ partitions: f.partitions.filter((_, j) => j !== i) })}
                  >
                    {t('l5.common.remove')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!hash || engine !== 'mysql' ? (
        <button
          type="button"
          onClick={() => set({ partitions: [...f.partitions, { name: '', values: '' }] })}
        >
          {t('l5.partitions.addRow')}
        </button>
      ) : null}
      {saver.feedback}
      {saver.buttons(
        <button type="button" onClick={props.onCancel}>
          {t('l5.common.cancel')}
        </button>,
      )}
    </form>
  );
}
