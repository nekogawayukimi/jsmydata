import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { admin, api } from '../../api';
import { DataTable, KeyValues, useAdminAction } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { useCurrentServer } from '../../session';

type Row = Record<string, unknown>;

const rowsTable = (rows: Row[], caption?: string) =>
  rows.length ? (
    <DataTable
      caption={caption}
      columns={Object.keys(rows[0]!).map((k) => ({ key: k, label: k }))}
      rows={rows}
      rowKey={(_, i) => String(i)}
    />
  ) : null;

/** Onglet « Réplication » : source / réplica MySQL, réplication physique et logique PostgreSQL. */
export function ReplicationPage() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [db, setDb] = useState('');
  const q = useQuery({
    queryKey: ['admin', server.id, 'replication', db],
    queryFn: () => admin.replication(server.id, db || undefined),
  });
  return (
    <section className="admin-page">
      <h2>
        <Icon name="table" /> {t('tabs.replication')}
      </h2>
      {q.isLoading ? <Loading /> : null}
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {q.data?.engine === 'mysql' ? <MysqlReplication d={q.data} /> : null}
      {q.data?.engine === 'postgres' ? <PgReplication d={q.data} onDb={setDb} /> : null}
    </section>
  );
}

function MysqlReplication({
  d,
}: {
  d: {
    serverId: string;
    logBin: string;
    binlogFormat: string;
    gtidMode: string;
    primary: Row[];
    replicas: Row[];
    replica: Row[];
  };
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const action = useAdminAction();
  const dbs = useQuery({ queryKey: ['nav', server.id, 'dbs'], queryFn: () => api.databases(server.id) });
  const [cfg, setCfg] = useState({
    serverId: Number(d.serverId) || Math.floor(Math.random() * 1000) + 2,
    mode: 'all' as 'all' | 'only' | 'except',
    databases: [] as string[],
  });
  const [cnf, setCnf] = useState('');
  const [replUser, setReplUser] = useState({ user: 'replication', host: '%', password: '' });
  const [rep, setRep] = useState({
    host: '',
    port: 3306,
    user: 'replication',
    password: '',
    channel: '',
    autoPosition: true,
    logFile: '',
    logPos: 4,
  });
  const [skip, setSkip] = useState(1);
  const pick = (r: Row, ...keys: string[]) =>
    keys.map((k) => r[k]).find((v) => v !== undefined && v !== null && v !== '');

  const createReplUser = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const a = await admin.createUser(server.id, {
        user: replUser.user,
        host: replUser.host,
        password: replUser.password,
      });
      const b = await admin.setPrivileges(server.id, {
        user: replUser.user,
        host: replUser.host,
        level: 'global',
        privileges: ['REPLICATION SLAVE', 'REPLICATION CLIENT'],
      });
      return { sql: [...a.sql, ...b.sql], executed: true };
    });
  };

  return (
    <>
      {action.feedback}
      <KeyValues
        rows={[
          ['server_id', d.serverId],
          ['log_bin', d.logBin],
          ['binlog_format', d.binlogFormat || '—'],
          ['GTID', d.gtidMode || '—'],
        ]}
      />

      <div className="panel">
        <h3>{t('adm.rep.primary')}</h3>
        {d.primary.length && d.logBin === 'ON' ? (
          <>
            <p>{t('adm.rep.isPrimary')}</p>
            {rowsTable(d.primary, t('adm.rep.primaryStatus'))}
            {d.replicas.length ? (
              rowsTable(d.replicas, t('adm.rep.connectedReplicas'))
            ) : (
              <p className="help">{t('adm.rep.noReplica')}</p>
            )}
            <form className="form-row" onSubmit={createReplUser}>
              <strong>{t('adm.rep.replUser')}</strong>
              <input
                aria-label={t('adm.user')}
                value={replUser.user}
                onChange={(e) => setReplUser({ ...replUser, user: e.target.value })}
                required
              />
              <span>@</span>
              <input
                aria-label={t('adm.host')}
                className="short-input"
                value={replUser.host}
                onChange={(e) => setReplUser({ ...replUser, host: e.target.value })}
                required
              />
              <input
                aria-label={t('adm.password')}
                type="password"
                placeholder={t('adm.password')}
                value={replUser.password}
                onChange={(e) => setReplUser({ ...replUser, password: e.target.value })}
                required
              />
              <button type="submit" disabled={action.busy}>
                {t('adm.create')}
              </button>
            </form>
          </>
        ) : (
          <>
            <p>{t('adm.rep.notPrimary')}</p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void admin.primaryConfig(server.id, cfg).then((r) => setCnf(r.config));
              }}
            >
              <div className="form-row">
                <label htmlFor="rep-sid">server-id</label>
                <input
                  id="rep-sid"
                  type="number"
                  min={1}
                  value={cfg.serverId}
                  onChange={(e) => setCfg({ ...cfg, serverId: Number(e.target.value) })}
                />
                <select
                  aria-label={t('adm.rep.mode')}
                  value={cfg.mode}
                  onChange={(e) => setCfg({ ...cfg, mode: e.target.value as typeof cfg.mode })}
                >
                  <option value="all">{t('adm.rep.modes.all')}</option>
                  <option value="only">{t('adm.rep.modes.only')}</option>
                  <option value="except">{t('adm.rep.modes.except')}</option>
                </select>
              </div>
              {cfg.mode !== 'all' ? (
                <select
                  multiple
                  size={6}
                  aria-label={t('adm.databases')}
                  value={cfg.databases}
                  onChange={(e) =>
                    setCfg({ ...cfg, databases: [...e.target.selectedOptions].map((o) => o.value) })
                  }
                >
                  {(dbs.data ?? []).map((x) => (
                    <option key={x.name}>{x.name}</option>
                  ))}
                </select>
              ) : null}
              <div className="form-row">
                <button type="submit">{t('adm.rep.generate')}</button>
              </div>
            </form>
            {cnf ? (
              <>
                <p className="help">{t('adm.rep.cnfHelp')}</p>
                <pre className="sql-box">{cnf}</pre>
              </>
            ) : null}
          </>
        )}
      </div>

      <div className="panel">
        <h3>{t('adm.rep.replica')}</h3>
        {d.replica.map((r, i) => {
          const channel = String(pick(r, 'Channel_Name', 'Connection_name') ?? '');
          const run = (
            body: {
              action: 'start' | 'stop' | 'reset' | 'skip';
              thread?: 'io' | 'sql' | 'both';
              count?: number;
            },
            confirm?: string,
          ) =>
            action.run(() => admin.replicationAction(server.id, { ...body, channel: channel || undefined }), {
              confirm,
            });
          return (
            <div key={i} className="replica-channel">
              {channel ? <h4>{t('adm.rep.channel', { name: channel })}</h4> : null}
              <KeyValues
                rows={[
                  [
                    t('adm.rep.source'),
                    `${String(pick(r, 'Source_Host', 'Master_Host') ?? '')}:${String(pick(r, 'Source_Port', 'Master_Port') ?? '')}`,
                  ],
                  ['IO', String(pick(r, 'Replica_IO_Running', 'Slave_IO_Running') ?? '')],
                  ['SQL', String(pick(r, 'Replica_SQL_Running', 'Slave_SQL_Running') ?? '')],
                  [
                    t('adm.rep.lag'),
                    String(pick(r, 'Seconds_Behind_Source', 'Seconds_Behind_Master') ?? '—'),
                  ],
                  [
                    t('adm.rep.lastError'),
                    String(pick(r, 'Last_Error', 'Last_SQL_Error', 'Last_IO_Error') ?? '—'),
                  ],
                ]}
              />
              <div className="op-buttons">
                <button type="button" onClick={() => void run({ action: 'start' })}>
                  {t('adm.rep.start')}
                </button>
                <button type="button" onClick={() => void run({ action: 'stop' })}>
                  {t('adm.rep.stop')}
                </button>
                <button type="button" onClick={() => void run({ action: 'start', thread: 'sql' })}>
                  {t('adm.rep.startSql')}
                </button>
                <button type="button" onClick={() => void run({ action: 'stop', thread: 'sql' })}>
                  {t('adm.rep.stopSql')}
                </button>
                <button type="button" onClick={() => void run({ action: 'start', thread: 'io' })}>
                  {t('adm.rep.startIo')}
                </button>
                <button type="button" onClick={() => void run({ action: 'stop', thread: 'io' })}>
                  {t('adm.rep.stopIo')}
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => void run({ action: 'reset' }, t('adm.rep.confirmReset'))}
                >
                  {t('adm.rep.reset')}
                </button>
                <span>
                  <input
                    aria-label={t('adm.rep.skipCount')}
                    type="number"
                    min={1}
                    className="short-input"
                    value={skip}
                    onChange={(e) => setSkip(Number(e.target.value))}
                  />
                  <button type="button" onClick={() => void run({ action: 'skip', count: skip })}>
                    {t('adm.rep.skip')}
                  </button>
                </span>
              </div>
              <details>
                <summary>{t('adm.rep.fullStatus')}</summary>
                <KeyValues
                  rows={Object.entries(r).map(([k, v]) => [<code key={k}>{k}</code>, String(v ?? '')])}
                />
              </details>
            </div>
          );
        })}
        {!d.replica.length ? <p>{t('adm.rep.notReplica')}</p> : null}
        <details open={!d.replica.length}>
          <summary>{t('adm.rep.configure')}</summary>
          <form
            className="form-grid"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(() =>
                admin.configureReplica(server.id, {
                  ...rep,
                  channel: rep.channel || undefined,
                  logFile: rep.autoPosition ? undefined : rep.logFile || undefined,
                  logPos: rep.autoPosition ? undefined : rep.logPos,
                }),
              );
            }}
          >
            <label htmlFor="rp-host">{t('adm.host')}</label>
            <input
              id="rp-host"
              value={rep.host}
              onChange={(e) => setRep({ ...rep, host: e.target.value })}
              required
            />
            <label htmlFor="rp-port">{t('adm.port')}</label>
            <input
              id="rp-port"
              type="number"
              value={rep.port}
              onChange={(e) => setRep({ ...rep, port: Number(e.target.value) })}
            />
            <label htmlFor="rp-user">{t('adm.user')}</label>
            <input
              id="rp-user"
              value={rep.user}
              onChange={(e) => setRep({ ...rep, user: e.target.value })}
              required
            />
            <label htmlFor="rp-pw">{t('adm.password')}</label>
            <input
              id="rp-pw"
              type="password"
              value={rep.password}
              onChange={(e) => setRep({ ...rep, password: e.target.value })}
            />
            <label htmlFor="rp-ch">{t('adm.rep.channelName')}</label>
            <input
              id="rp-ch"
              value={rep.channel}
              onChange={(e) => setRep({ ...rep, channel: e.target.value })}
            />
            <span />
            <label className="inline-check">
              <input
                type="checkbox"
                checked={rep.autoPosition}
                onChange={(e) => setRep({ ...rep, autoPosition: e.target.checked })}
              />{' '}
              {t('adm.rep.gtid')}
            </label>
            {!rep.autoPosition ? (
              <>
                <label htmlFor="rp-file">{t('adm.rep.logFile')}</label>
                <input
                  id="rp-file"
                  value={rep.logFile}
                  onChange={(e) => setRep({ ...rep, logFile: e.target.value })}
                />
                <label htmlFor="rp-pos">{t('adm.rep.logPos')}</label>
                <input
                  id="rp-pos"
                  type="number"
                  value={rep.logPos}
                  onChange={(e) => setRep({ ...rep, logPos: Number(e.target.value) })}
                />
              </>
            ) : null}
            <span />
            <button type="submit" className="btn-primary" disabled={action.busy}>
              {t('adm.rep.apply')}
            </button>
          </form>
        </details>
      </div>
    </>
  );
}

function PgReplication({
  d,
  onDb,
}: {
  d: {
    database: string;
    recovery: boolean;
    walLevel: string;
    maxWalSenders: string;
    maxSlots: string;
    lsn: string | null;
    senders: Row[];
    receiver: Row[];
    slots: Row[];
    publications: Row[];
    subscriptions: Row[];
  };
  onDb: (db: string) => void;
}) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const action = useAdminAction();
  const dbs = useQuery({ queryKey: ['nav', server.id, 'dbs'], queryFn: () => api.databases(server.id) });
  const [pub, setPub] = useState({
    name: '',
    allTables: true,
    tables: '',
    operations: ['insert', 'update', 'delete', 'truncate'],
  });
  const [sub, setSub] = useState({ name: '', conninfo: '', publications: '' });
  const P = (body: Record<string, unknown>, confirm?: string) =>
    action.run(() => admin.publication(server.id, { db: d.database, ...body }), { confirm });
  const S = (body: Record<string, unknown>, confirm?: string) =>
    action.run(() => admin.subscription(server.id, { db: d.database, ...body }), { confirm });
  return (
    <>
      {action.feedback}
      <KeyValues
        rows={[
          [t('adm.rep.role'), d.recovery ? t('adm.rep.standby') : t('adm.rep.primaryRole')],
          ['wal_level', d.walLevel],
          ['max_wal_senders', d.maxWalSenders],
          ['max_replication_slots', d.maxSlots],
          ['LSN', d.lsn ?? '—'],
        ]}
      />
      {d.walLevel !== 'logical' ? <Message kind="notice">{t('adm.rep.walLevel')}</Message> : null}
      <div className="panel">
        <h3>{t('adm.rep.physical')}</h3>
        {rowsTable(d.senders, 'pg_stat_replication') ?? <p className="help">{t('adm.rep.noReplica')}</p>}
        {rowsTable(d.receiver, 'pg_stat_wal_receiver')}
        {rowsTable(d.slots, 'pg_replication_slots')}
      </div>
      <div className="panel">
        <h3>{t('adm.rep.logical')}</h3>
        <div className="form-row">
          <label htmlFor="rep-db">{t('adm.database')}</label>
          <select id="rep-db" value={d.database} onChange={(e) => onDb(e.target.value)}>
            {(dbs.data ?? [{ name: d.database }]).map((x) => (
              <option key={x.name}>{x.name}</option>
            ))}
          </select>
        </div>
        <h4>{t('adm.rep.publications')}</h4>
        <DataTable
          columns={[
            { key: 'pubname', label: t('adm.name') },
            {
              key: 'puballtables',
              label: t('adm.rep.allTables'),
              render: (r: Row) => (r.puballtables ? t('adm.yes') : t('adm.no')),
            },
            { key: 'tables', label: t('adm.rep.tables') },
            {
              key: 'ops',
              label: t('adm.rep.operations'),
              value: () => '',
              render: (r: Row) =>
                ['insert', 'update', 'delete', 'truncate'].filter((o) => r[`pub${o}`]).join(', '),
            },
            {
              key: '__a',
              label: t('adm.actions'),
              value: () => '',
              render: (r: Row) => (
                <button
                  type="button"
                  className="link-button danger"
                  onClick={() =>
                    void P(
                      { action: 'drop', name: r.pubname },
                      t('adm.rep.confirmDropPub', { name: r.pubname }),
                    )
                  }
                >
                  {t('adm.drop')}
                </button>
              ),
            },
          ]}
          rows={d.publications}
          rowKey={(r) => String(r.pubname)}
        />
        <form
          className="form-row"
          onSubmit={(e) => {
            e.preventDefault();
            void P({
              action: 'create',
              name: pub.name,
              allTables: pub.allTables,
              tables: pub.allTables
                ? undefined
                : pub.tables
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean),
              operations: pub.operations,
            });
          }}
        >
          <input
            aria-label={t('adm.rep.pubName')}
            placeholder={t('adm.rep.pubName')}
            value={pub.name}
            onChange={(e) => setPub({ ...pub, name: e.target.value })}
            required
          />
          <label className="inline-check">
            <input
              type="checkbox"
              checked={pub.allTables}
              onChange={(e) => setPub({ ...pub, allTables: e.target.checked })}
            />{' '}
            {t('adm.rep.allTables')}
          </label>
          {!pub.allTables ? (
            <input
              aria-label={t('adm.rep.tables')}
              placeholder="schema.table, …"
              value={pub.tables}
              onChange={(e) => setPub({ ...pub, tables: e.target.value })}
            />
          ) : null}
          {['insert', 'update', 'delete', 'truncate'].map((o) => (
            <label key={o} className="inline-check">
              <input
                type="checkbox"
                checked={pub.operations.includes(o)}
                onChange={(e) =>
                  setPub({
                    ...pub,
                    operations: e.target.checked
                      ? [...pub.operations, o]
                      : pub.operations.filter((x) => x !== o),
                  })
                }
              />{' '}
              {o}
            </label>
          ))}
          <button type="submit" disabled={action.busy}>
            {t('adm.rep.createPub')}
          </button>
        </form>

        <h4>{t('adm.rep.subscriptions')}</h4>
        <DataTable
          columns={[
            { key: 'subname', label: t('adm.name') },
            {
              key: 'subenabled',
              label: t('adm.rep.enabled'),
              render: (r: Row) => (r.subenabled ? t('adm.yes') : t('adm.no')),
            },
            { key: 'publications', label: t('adm.rep.publications') },
            { key: 'received_lsn', label: 'LSN' },
            {
              key: '__a',
              label: t('adm.actions'),
              value: () => '',
              render: (r: Row) => (
                <span className="row-actions">
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => void S({ action: r.subenabled ? 'disable' : 'enable', name: r.subname })}
                  >
                    {r.subenabled ? t('adm.rep.disable') : t('adm.rep.enable')}
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => void S({ action: 'refresh', name: r.subname })}
                  >
                    {t('adm.refresh')}
                  </button>
                  <button
                    type="button"
                    className="link-button danger"
                    onClick={() =>
                      void S(
                        { action: 'drop', name: r.subname },
                        t('adm.rep.confirmDropSub', { name: r.subname }),
                      )
                    }
                  >
                    {t('adm.drop')}
                  </button>
                </span>
              ),
            },
          ]}
          rows={d.subscriptions}
          rowKey={(r) => String(r.subname)}
        />
        <form
          className="form-row"
          onSubmit={(e) => {
            e.preventDefault();
            void S({
              action: 'create',
              name: sub.name,
              conninfo: sub.conninfo,
              publications: sub.publications
                .split(',')
                .map((x) => x.trim())
                .filter(Boolean),
            });
          }}
        >
          <input
            aria-label={t('adm.rep.subName')}
            placeholder={t('adm.rep.subName')}
            value={sub.name}
            onChange={(e) => setSub({ ...sub, name: e.target.value })}
            required
          />
          <input
            aria-label={t('adm.rep.conninfo')}
            className="wide-input"
            placeholder="host=… port=5432 dbname=… user=… password=…"
            value={sub.conninfo}
            onChange={(e) => setSub({ ...sub, conninfo: e.target.value })}
            required
          />
          <input
            aria-label={t('adm.rep.publications')}
            placeholder={t('adm.rep.publications')}
            value={sub.publications}
            onChange={(e) => setSub({ ...sub, publications: e.target.value })}
            required
          />
          <button type="submit" disabled={action.busy}>
            {t('adm.rep.createSub')}
          </button>
        </form>
      </div>
    </>
  );
}
