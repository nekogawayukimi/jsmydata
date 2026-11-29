import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { admin, type ProcessListResult } from '../../api';
import {
  DataTable,
  formatDuration,
  KeyValues,
  LineChart,
  PieChart,
  SubTabs,
  useAdminAction,
  useView,
  type Column,
} from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { formatBytes, formatNumber } from '../../format';
import { useCurrentServer } from '../../session';

const VIEWS = ['server', 'processes', 'queries', 'all', 'monitor', 'advisor'] as const;

/** Onglet « État » : serveur, processus, statistiques, variables d'état, surveillance, conseiller. */
export function StatusPage() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const view = useView(VIEWS, 'server');
  const sqlite = server.engine === 'sqlite';
  return (
    <section className="admin-page">
      <h2>
        <Icon name="status" /> {t('tabs.status')}
      </h2>
      {!sqlite ? (
        <SubTabs items={VIEWS.map((k) => ({ key: k, label: t(`adm.status.views.${k}`) }))} current={view} />
      ) : null}
      {sqlite ? (
        <SqliteStatus />
      ) : view === 'server' ? (
        <ServerStatus />
      ) : view === 'processes' ? (
        <Processes />
      ) : view === 'queries' ? (
        <Queries />
      ) : view === 'all' ? (
        <AllStatus />
      ) : view === 'monitor' ? (
        <Monitor />
      ) : (
        <Advisor />
      )}
    </section>
  );
}

function ServerStatus() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const server = useCurrentServer()!;
  const q = useQuery({ queryKey: ['admin', server.id, 'status'], queryFn: () => admin.status(server.id) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data;
  const since = (
    <p>
      {t('adm.status.uptime', {
        product: d.product,
        version: d.version,
        duration: formatDuration(d.uptime, lang),
        date: new Date(d.startedAt).toLocaleString(lang),
      })}
    </p>
  );
  const rep =
    d.replication.primary || d.replication.replica ? (
      <Message kind="notice">
        {[
          d.replication.primary ? t('adm.status.isPrimary') : '',
          d.replication.replica ? t('adm.status.isReplica') : '',
        ]
          .filter(Boolean)
          .join(' ')}
      </Message>
    ) : null;
  const perHour = (v: number) => (d.uptime > 0 ? (v * 3600) / d.uptime : 0);

  if (d.engine === 'mysql') {
    const st = d.status as Record<string, string>;
    const n = (k: string) => Number(st[k] ?? 0);
    const rx = n('Bytes_received');
    const tx = n('Bytes_sent');
    const conns = Math.max(1, n('Connections'));
    return (
      <>
        {since}
        {rep}
        <div className="admin-grid">
          <table className="data">
            <caption>{t('adm.status.traffic')}</caption>
            <thead>
              <tr>
                <th />
                <th className="num">#</th>
                <th className="num">ø {t('adm.perHour')}</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  [t('adm.status.received'), rx],
                  [t('adm.status.sent'), tx],
                  [t('adm.status.total'), rx + tx],
                ] as const
              ).map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td className="num">{formatBytes(v, lang)}</td>
                  <td className="num">{formatBytes(perHour(v), lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="data">
            <caption>{t('adm.status.connections')}</caption>
            <thead>
              <tr>
                <th />
                <th className="num">#</th>
                <th className="num">ø {t('adm.perHour')}</th>
                <th className="num">%</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">{t('adm.status.maxUsed')}</th>
                <td className="num">{formatNumber(n('Max_used_connections'), lang)}</td>
                <td className="num">—</td>
                <td className="num">—</td>
              </tr>
              {(
                [
                  [t('adm.status.failed'), n('Aborted_connects')],
                  [t('adm.status.aborted'), n('Aborted_clients')],
                  [t('adm.status.total'), n('Connections')],
                ] as const
              ).map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td className="num">{formatNumber(v, lang)}</td>
                  <td className="num">{formatNumber(Math.round(perHour(v) * 100) / 100, lang)}</td>
                  <td className="num">{((v / conns) * 100).toFixed(2)} %</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <KeyValues
          caption={t('adm.status.serverInfo')}
          rows={Object.entries(d.variables as Record<string, string>).map(([k, v]) => [
            <code key={k}>{k}</code>,
            v,
          ])}
        />
      </>
    );
  }

  // PostgreSQL
  type Db = {
    name: string;
    backends: number;
    commits: number;
    rollbacks: number;
    blocksRead: number;
    blocksHit: number;
    deadlocks: number;
    tempFiles: number;
    tempBytes: number;
    size: number;
    inserted: number;
    updated: number;
    deleted: number;
  };
  const cols: Column<Db>[] = [
    { key: 'name', label: t('adm.database') },
    { key: 'size', label: t('adm.size'), num: true, render: (r) => formatBytes(r.size, lang) },
    { key: 'backends', label: t('adm.status.backends'), num: true },
    { key: 'commits', label: 'COMMIT', num: true, render: (r) => formatNumber(r.commits, lang) },
    { key: 'rollbacks', label: 'ROLLBACK', num: true, render: (r) => formatNumber(r.rollbacks, lang) },
    {
      key: 'hit',
      label: t('adm.status.cacheHit'),
      num: true,
      value: (r) => r.blocksHit / Math.max(1, r.blocksHit + r.blocksRead),
      render: (r) => `${((r.blocksHit / Math.max(1, r.blocksHit + r.blocksRead)) * 100).toFixed(2)} %`,
    },
    {
      key: 'writes',
      label: t('adm.status.rowsWritten'),
      num: true,
      value: (r) => r.inserted + r.updated + r.deleted,
      render: (r) => formatNumber(r.inserted + r.updated + r.deleted, lang),
    },
    { key: 'deadlocks', label: t('adm.status.deadlocks'), num: true },
    {
      key: 'tempBytes',
      label: t('adm.status.temp'),
      num: true,
      render: (r) => `${formatNumber(r.tempFiles, lang)} / ${formatBytes(r.tempBytes, lang)}`,
    },
  ];
  return (
    <>
      {since}
      {rep}
      <KeyValues
        caption={t('adm.status.connections')}
        rows={[
          [
            t('adm.status.current'),
            `${d.connections.current} / ${d.connections.max} (${((d.connections.current / Math.max(1, d.connections.max)) * 100).toFixed(1)} %)`,
          ],
          [t('adm.status.active'), d.connections.active],
          [t('adm.status.recovery'), d.recovery ? t('adm.yes') : t('adm.no')],
          ['data_directory', d.dataDirectory || '—'],
          ['port', d.port],
        ]}
      />
      <DataTable
        columns={cols}
        rows={d.databases as Db[]}
        rowKey={(r) => r.name}
        caption={t('adm.status.databases')}
      />
    </>
  );
}

function SqliteStatus() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const server = useCurrentServer()!;
  const q = useQuery({ queryKey: ['admin', server.id, 'status'], queryFn: () => admin.status(server.id) });
  const action = useAdminAction();
  const [report, setReport] = useState<{ sql: string; rows: Record<string, unknown>[] } | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data;
  const run = (a: string) =>
    action.run(async () => {
      const r = await admin.maintenance(server.id, { action: a });
      setReport(r);
      return { sql: [r.sql], executed: true };
    });
  return (
    <>
      <KeyValues
        caption={t('adm.sqlite.file')}
        rows={[
          [t('adm.sqlite.path'), <code key="f">{d.file || ':memory:'}</code>],
          ['SQLite', d.version],
          [t('adm.size'), formatBytes(d.size, lang)],
          [
            t('adm.sqlite.free'),
            `${formatBytes(d.free, lang)} (${formatNumber(d.freelist, lang)} ${t('adm.sqlite.pages')})`,
          ],
          ['page_size', formatNumber(d.pageSize, lang)],
          ['journal_mode', d.journalMode],
          ['encoding', d.encoding],
          ['auto_vacuum', d.autoVacuum],
          ['user_version', d.userVersion],
          ['foreign_keys', d.foreignKeys],
          [
            t('adm.sqlite.attached'),
            (d.databases as { name: string; file: string }[])
              .map((x) => `${x.name} (${x.file || '—'})`)
              .join(', '),
          ],
        ]}
      />
      <div className="panel">
        <h3>{t('adm.sqlite.maintenance')}</h3>
        <div className="op-buttons">
          {[
            'integrity_check',
            'quick_check',
            'foreign_key_check',
            'vacuum',
            'analyze',
            'optimize',
            'reindex',
            'wal_checkpoint',
          ].map((a) => (
            <button key={a} type="button" disabled={action.busy} onClick={() => void run(a)}>
              {t(`adm.sqlite.actions.${a}`)}
            </button>
          ))}
        </div>
        <div className="help">{t('adm.sqlite.help')}</div>
      </div>
      {action.feedback}
      {report?.rows.length ? (
        <DataTable
          columns={Object.keys(report.rows[0]!).map((k) => ({ key: k, label: k }))}
          rows={report.rows}
          rowKey={(_, i) => String(i)}
        />
      ) : null}
    </>
  );
}

function Processes() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [interval, setIntervalSec] = useState(0);
  const [full, setFull] = useState(false);
  const [hideIdle, setHideIdle] = useState(false);
  const q = useQuery({
    queryKey: ['admin', server.id, 'processes'],
    queryFn: () => admin.processes(server.id),
    refetchInterval: interval ? interval * 1000 : false,
  });
  const action = useAdminAction();
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data as ProcessListResult;
  const rows = hideIdle
    ? d.rows.filter((r) => !['Sleep', 'idle'].includes(String(r.Command ?? r.state ?? '')))
    : d.rows;
  const cols: Column<Record<string, unknown>>[] = [
    {
      key: '__actions',
      label: t('adm.actions'),
      render: (r) => (
        <span className="row-actions">
          <button
            type="button"
            className="link-button danger"
            onClick={() =>
              void action.run(() => admin.kill(server.id, String(r[d.idColumn]), 'connection'), {
                confirm: t('adm.proc.confirmKill', { id: r[d.idColumn] }),
                message: t('adm.proc.killed', { id: r[d.idColumn] }),
              })
            }
          >
            {t('adm.proc.kill')}
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() =>
              void action.run(() => admin.kill(server.id, String(r[d.idColumn]), 'query'), {
                message: t('adm.proc.cancelled', { id: r[d.idColumn] }),
              })
            }
          >
            {t('adm.proc.cancel')}
          </button>
        </span>
      ),
      value: () => '',
    },
    ...d.columns.map((c): Column<Record<string, unknown>> => ({
      key: c,
      label: c,
      num: ['Id', 'Time', 'pid', 'seconds'].includes(c),
      render:
        c === d.queryColumn
          ? (r) => {
              const sql = String(r[c] ?? '');
              return (
                <code className="proc-query">
                  {full || sql.length <= 100 ? sql : `${sql.slice(0, 100)}…`}
                </code>
              );
            }
          : undefined,
    })),
  ];
  return (
    <>
      {action.feedback}
      <div className="form-row">
        <label htmlFor="proc-refresh">{t('adm.proc.refresh')}</label>
        <select id="proc-refresh" value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))}>
          {[0, 2, 5, 10, 30, 60].map((s) => (
            <option key={s} value={s}>
              {s ? `${s} s` : t('adm.proc.manual')}
            </option>
          ))}
        </select>
        <button type="button" onClick={() => void q.refetch()}>
          {t('adm.refresh')}
        </button>
        <label className="inline-check">
          <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />{' '}
          {t('adm.proc.full')}
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={hideIdle} onChange={(e) => setHideIdle(e.target.checked)} />{' '}
          {t('adm.proc.hideIdle')}
        </label>
      </div>
      <DataTable columns={cols} rows={rows} rowKey={(r) => String(r[d.idColumn])} filter />
    </>
  );
}

function Queries() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const server = useCurrentServer()!;
  const q = useQuery({ queryKey: ['admin', server.id, 'queries'], queryFn: () => admin.queries(server.id) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const d = q.data!;
  const up = Math.max(1, d.uptime);
  const sum = d.commands.reduce((s, c) => s + c.count, 0) || 1;
  const label = (name: string) => (server.engine === 'postgres' ? t(`adm.queries.pg.${name}`) : name);
  return (
    <>
      <p>
        {t('adm.queries.since', {
          total: formatNumber(d.total, lang),
          duration: formatDuration(d.uptime, lang),
        })}
      </p>
      <KeyValues
        rows={[
          [`ø ${t('adm.perHour')}`, formatNumber(Math.round((d.total * 3600) / up), lang)],
          [`ø ${t('adm.perMinute')}`, formatNumber(Math.round((d.total * 60) / up), lang)],
          [`ø ${t('adm.perSecond')}`, formatNumber(Math.round((d.total / up) * 100) / 100, lang)],
        ]}
      />
      <div className="admin-grid">
        <DataTable
          columns={[
            { key: 'name', label: t('adm.queries.type'), render: (r) => label(r.name) },
            { key: 'count', label: '#', num: true, render: (r) => formatNumber(r.count, lang) },
            {
              key: 'hour',
              label: `ø ${t('adm.perHour')}`,
              num: true,
              value: (r) => r.count,
              render: (r) => formatNumber(Math.round((r.count * 3600) / up), lang),
            },
            {
              key: 'pct',
              label: '%',
              num: true,
              value: (r) => r.count,
              render: (r) => `${((r.count / sum) * 100).toFixed(2)} %`,
            },
          ]}
          rows={d.commands}
          rowKey={(r) => r.name}
          filter={d.commands.length > 15}
        />
        <PieChart
          title={t('adm.queries.chart')}
          data={d.commands.map((c) => ({ name: label(c.name), value: c.count }))}
          otherLabel={t('adm.other')}
        />
      </div>
      {d.top.length ? (
        <DataTable
          caption="pg_stat_statements"
          columns={Object.keys(d.top[0]!).map((k) => ({
            key: k,
            label: k,
            num: k !== 'query',
            render:
              k === 'query'
                ? (r: Record<string, unknown>) => <code className="proc-query">{String(r[k])}</code>
                : undefined,
          }))}
          rows={d.top}
          rowKey={(_, i) => String(i)}
        />
      ) : null}
    </>
  );
}

const ALERTS =
  /^(Aborted_|Slow_queries|Created_tmp_disk_tables|Select_full_join|Sort_merge_passes|Table_locks_waited|Innodb_buffer_pool_wait_free|Binlog_cache_disk_use|database\.deadlocks|database\.temp_files|database\.conflicts)/;

function AllStatus() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const q = useQuery({
    queryKey: ['admin', server.id, 'status-variables'],
    queryFn: () => admin.statusVariables(server.id),
  });
  const [nonZero, setNonZero] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const [category, setCategory] = useState('');
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const entries = Object.entries(q.data!).map(([name, value]) => ({ name, value }));
  const cat = (n: string) => (server.engine === 'postgres' ? n.split('.')[0]! : n.split('_')[0]!);
  const categories = [...new Set(entries.map((e) => cat(e.name)))].sort();
  const rows = entries.filter(
    (e) =>
      (!nonZero || (e.value !== '0' && e.value !== '' && e.value !== 'OFF')) &&
      (!alerts || (ALERTS.test(e.name) && Number(e.value) > 0)) &&
      (!category || cat(e.name) === category),
  );
  return (
    <>
      <div className="form-row">
        <label htmlFor="st-cat">{t('adm.all.category')}</label>
        <select id="st-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">{t('adm.all.allCategories')}</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <label className="inline-check">
          <input type="checkbox" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} />{' '}
          {t('adm.all.alerts')}
        </label>
        <label className="inline-check">
          <input type="checkbox" checked={nonZero} onChange={(e) => setNonZero(e.target.checked)} />{' '}
          {t('adm.all.nonZero')}
        </label>
      </div>
      <DataTable
        columns={[
          { key: 'name', label: t('adm.variable'), render: (r) => <code>{r.name}</code> },
          { key: 'value', label: t('adm.value'), num: true },
        ]}
        rows={rows}
        rowKey={(r) => r.name}
        rowClass={(r) => (ALERTS.test(r.name) && Number(r.value) > 0 ? 'alert-row' : undefined)}
        filter
      />
    </>
  );
}

type Sample = { t: number; values: Record<string, number> };

/** Surveillance temps réel : débits calculés entre deux échantillons de compteurs cumulés. */
function Monitor() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const [interval, setIntervalSec] = useState(5);
  const [running, setRunning] = useState(true);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [error, setError] = useState<unknown>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!running) return;
    let stop = false;
    const tick = async () => {
      try {
        const s = await admin.sample(server.id);
        if (!stop) setSamples((old) => [...old.slice(-60), s]);
      } catch (err) {
        if (!stop) setError(err);
      }
    };
    void tick();
    timer.current = window.setInterval(() => void tick(), interval * 1000);
    return () => {
      stop = true;
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [interval, running, server.id]);

  const rate = (key: string) =>
    samples.slice(1).map((s, i) => {
      const prev = samples[i]!;
      const dt = Math.max(0.001, (s.t - prev.t) / 1000);
      return { t: s.t, v: Math.max(0, (s.values[key]! - prev.values[key]!) / dt) };
    });
  const gauge = (key: string) => samples.map((s) => ({ t: s.t, v: s.values[key] ?? 0 }));

  const charts =
    server.engine === 'mysql'
      ? [
          {
            title: t('adm.mon.questions'),
            series: [{ name: 'Questions', points: rate('Questions') }],
            unit: '/s',
          },
          {
            title: t('adm.mon.connections'),
            series: [
              { name: 'Threads_connected', points: gauge('Threads_connected') },
              { name: 'Threads_running', points: gauge('Threads_running') },
            ],
          },
          {
            title: t('adm.mon.traffic'),
            series: [
              { name: t('adm.status.received'), points: rate('Bytes_received') },
              { name: t('adm.status.sent'), points: rate('Bytes_sent') },
            ],
            unit: ' o/s',
          },
          {
            title: t('adm.mon.commands'),
            series: ['Com_select', 'Com_insert', 'Com_update', 'Com_delete'].map((k) => ({
              name: k.slice(4),
              points: rate(k),
            })),
            unit: '/s',
          },
        ]
      : [
          { title: t('adm.mon.transactions'), series: [{ name: 'xact', points: rate('xact') }], unit: '/s' },
          {
            title: t('adm.mon.connections'),
            series: [
              { name: t('adm.status.backends'), points: gauge('backends') },
              { name: t('adm.status.active'), points: gauge('active') },
            ],
          },
          {
            title: t('adm.mon.rows'),
            series: [
              { name: t('adm.mon.read'), points: rate('reads') },
              { name: t('adm.mon.written'), points: rate('writes') },
            ],
            unit: '/s',
          },
          {
            title: t('adm.mon.blocks'),
            series: [
              { name: 'blks_hit', points: rate('blks_hit') },
              { name: 'blks_read', points: rate('blks_read') },
            ],
            unit: '/s',
          },
        ];

  return (
    <>
      {error ? <ErrorMessage error={error} /> : null}
      <div className="form-row">
        <button type="button" onClick={() => setRunning(!running)}>
          {running ? t('adm.mon.pause') : t('adm.mon.resume')}
        </button>
        <label htmlFor="mon-int">{t('adm.mon.interval')}</label>
        <select id="mon-int" value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))}>
          {[2, 5, 10, 30, 60].map((s) => (
            <option key={s} value={s}>
              {s} s
            </option>
          ))}
        </select>
        <button type="button" onClick={() => setSamples([])}>
          {t('adm.mon.clear')}
        </button>
      </div>
      <div className="charts-grid">
        {charts.map((c) => (
          <LineChart key={c.title} title={c.title} series={c.series} unit={c.unit} />
        ))}
      </div>
    </>
  );
}

function Advisor() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const q = useQuery({ queryKey: ['admin', server.id, 'advisor'], queryFn: () => admin.advisor(server.id) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  const rules = q.data!;
  const bad = rules.filter((r) => r.triggered);
  const ok = rules.filter((r) => !r.triggered);
  return (
    <>
      <Message kind="notice">{t('adm.adv.intro')}</Message>
      <h3>{t('adm.adv.problems', { count: bad.length })}</h3>
      {bad.length === 0 ? <Message kind="success">{t('adm.adv.allGood')}</Message> : null}
      {bad.map((r) => (
        <div key={r.id} className="panel advisor-rule">
          <h4>{t(`adm.rules.${r.id}.name`)}</h4>
          <p>
            <strong>{t('adm.adv.issue')}</strong> {t(`adm.rules.${r.id}.issue`)}
          </p>
          <p>
            <strong>{t('adm.adv.recommendation')}</strong> {t(`adm.rules.${r.id}.rec`)}
          </p>
          <p className="help">
            {t('adm.adv.value')} <code>{r.value}</code>
          </p>
        </div>
      ))}
      <details>
        <summary>{t('adm.adv.passed', { count: ok.length })}</summary>
        <ul>
          {ok.map((r) => (
            <li key={r.id}>
              {t(`adm.rules.${r.id}.name`)} — <code>{r.value}</code>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
