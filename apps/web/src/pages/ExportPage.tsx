import {
  EXPORT_CHARSETS,
  EXPORT_FORMAT_ORDER,
  EXPORT_FORMATS,
  type ExportFormat,
  type ExportRequest,
  type StructureOrData,
} from '@jsmydata/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { api, transfer, type ExportResult } from '../api';
import { Icon } from '../components/Icon';
import { ErrorMessage, Loading, Message } from '../components/Message';
import { defaultOptions, OptionsForm, type OptionValues } from '../components/OptionsForm';
import { formatBytes } from '../format';
import { useCurrentServer } from '../session';

type Scope = ExportRequest['scope'];

interface Pick {
  name: string;
  structure: boolean;
  data: boolean;
}

/** Onglet « Exporter » (serveur, base, table, ou résultat d'une requête), comme phpMyAdmin. */
export function ExportPage(props: { scope: Scope }) {
  const { db, table } = useParams();
  const [search] = useSearchParams();
  // Nouvelle base, table ou requête : formulaire réinitialisé.
  return <ExportPageInner key={`${db ?? ''}|${table ?? ''}|${search.toString()}`} {...props} />;
}

function ExportPageInner({ scope }: { scope: Scope }) {
  const { t, i18n } = useTranslation();
  const server = useCurrentServer()!;
  const engine = server.engine;
  const { db, table } = useParams();
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? undefined;
  const sql = search.get('sql') ?? undefined;

  // PostgreSQL sans schéma choisi : toute la base, schéma par schéma (pas de sélection de tables).
  const pgAllSchemas = engine === 'postgres' && !schema;
  const info = useQuery({ queryKey: ['transfer-info', server.id], queryFn: () => transfer.info(server.id) });
  const dbs = useQuery({
    queryKey: ['nav', server.id, 'dbs'],
    queryFn: () => api.databases(server.id),
    enabled: scope === 'server',
  });
  const tables = useQuery({
    queryKey: ['nav', server.id, 'tables', db ?? '', schema ?? ''],
    queryFn: () => api.tables(server.id, db!, schema),
    enabled: scope === 'database' && Boolean(db) && !pgAllSchemas,
  });

  const [quick, setQuick] = useState(true);
  const [format, setFormat] = useState<ExportFormat>('sql');
  const [what, setWhat] = useState<StructureOrData>('both');
  const [options, setOptions] = useState<OptionValues>(() =>
    defaultOptions(EXPORT_FORMATS.sql.options, engine),
  );
  const [selDbs, setSelDbs] = useState<string[] | null>(null);
  const [picks, setPicks] = useState<Pick[] | null>(null);
  const [allRows, setAllRows] = useState(true);
  const [rows, setRows] = useState({ start: 0, count: 25 });
  const [mode, setMode] = useState<'download' | 'text' | 'server'>('download');
  const [template, setTemplate] = useState(
    scope === 'server' ? '@SERVER@' : scope === 'database' ? '@DATABASE@' : '@TABLE@',
  );
  const [charset, setCharset] = useState('utf-8');
  const [compression, setCompression] = useState<'none' | 'zip' | 'gzip'>('none');
  const [perTable, setPerTable] = useState(false);
  const [skipLarger, setSkipLarger] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [copied, setCopied] = useState(false);

  const def = EXPORT_FORMATS[format];
  // Options par défaut du format choisi ; CREATE DATABASE au niveau serveur seulement.
  const changeFormat = (f: ExportFormat) => {
    const d = EXPORT_FORMATS[f];
    const o = defaultOptions(d.options, engine);
    if (f === 'sql') o.createDatabase = scope === 'server';
    setFormat(f);
    setOptions(o);
    setWhat(d.structure && d.data ? 'both' : d.data ? 'data' : 'structure');
  };

  const userDbs = useMemo(() => (dbs.data ?? []).filter((d) => !d.system).map((d) => d.name), [dbs.data]);
  const dbChoice = selDbs ?? userDbs;
  const tableChoice: Pick[] =
    picks ??
    (tables.data ?? []).map((tb) => ({
      name: tb.name,
      structure: true,
      data: tb.kind === 'table' || format !== 'sql',
    }));

  const title =
    sql !== undefined
      ? t('xport.titleQuery')
      : scope === 'server'
        ? t('xport.titleServer')
        : scope === 'database'
          ? t('xport.titleDb', { db })
          : t('xport.titleTable', { table });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);
    setCopied(false);
    const body: ExportRequest & { lang: string } = {
      scope,
      db,
      schema,
      format,
      quick,
      what: quick ? undefined : what,
      options: quick ? undefined : options,
      lang: i18n.language.startsWith('en') ? 'en' : 'fr',
    };
    if (sql) body.sql = sql;
    if (scope === 'server' && !quick) body.databases = dbChoice;
    if (scope === 'database' && !quick && picks) {
      const chosen = tableChoice.filter((p) => p.structure || p.data);
      if (!chosen.length) {
        setError(new Error(t('xport.noTable')));
        return;
      }
      body.tables = chosen;
    }
    if (scope === 'table') {
      body.tables = [{ name: table ?? 'resultat', structure: what !== 'data', data: what !== 'structure' }];
      if (!quick && !allRows) body.rows = rows;
    }
    body.output = quick
      ? { mode: 'download' }
      : { mode, filenameTemplate: template, charset, compression, perTable, skipLargerThanMb: skipLarger };
    setBusy(true);
    try {
      const r = await transfer.export(server.id, body);
      setResult(r);
      if (r.kind === 'download') {
        // Lien GET : le navigateur enregistre le flux directement, sans le charger dans la page.
        const a = document.createElement('a');
        a.href = r.start.url;
        a.download = r.start.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const setAllPicks = (key: 'structure' | 'data', v: boolean) =>
    setPicks(tableChoice.map((p) => ({ ...p, [key]: v })));

  return (
    <section className="export-page">
      <h2>
        <Icon name="export" /> {title}
      </h2>
      {sql ? (
        <Message kind="notice">
          {t('xport.queryNote')}
          <pre className="sql-box">{sql}</pre>
        </Message>
      ) : null}
      {error ? <ErrorMessage error={error} /> : null}
      {result?.kind === 'download' ? (
        <Message kind="success">{t('xport.started', { file: result.start.filename })}</Message>
      ) : null}
      {result?.kind === 'server' ? (
        <Message kind="success">
          {t('xport.saved', { file: result.path, size: formatBytes(result.bytes, i18n.language) })}
        </Message>
      ) : null}
      {result?.kind === 'text' ? (
        <div className="panel">
          <h2>{result.filename}</h2>
          <textarea
            className="sql-textarea export-text"
            readOnly
            rows={20}
            value={result.text}
            aria-label={result.filename}
          />
          <div className="form-row">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(result.text).then(() => setCopied(true));
              }}
            >
              {copied ? t('xport.copied') : t('xport.copy')}
            </button>
          </div>
        </div>
      ) : null}

      <form onSubmit={(e) => void submit(e)}>
        <fieldset className="panel">
          <legend>{t('xport.method')}</legend>
          <label className="inline-check option-line">
            <input type="radio" name="method" checked={quick} onChange={() => setQuick(true)} />{' '}
            {t('xport.quick')}
          </label>
          <label className="inline-check option-line">
            <input type="radio" name="method" checked={!quick} onChange={() => setQuick(false)} />{' '}
            {t('xport.custom')}
          </label>
        </fieldset>

        <fieldset className="panel">
          <legend>{t('xport.format')}</legend>
          <select
            aria-label={t('xport.format')}
            value={format}
            onChange={(e) => changeFormat(e.target.value as ExportFormat)}
          >
            {EXPORT_FORMAT_ORDER.map((f) => (
              <option key={f} value={f}>
                {t(`xformats.${f}`)}
              </option>
            ))}
          </select>
          {format === 'pdf' ? <div className="help">{t('xport.pdfLatin')}</div> : null}
          {format === 'sql' && engine === 'postgres' && scope === 'server' ? (
            <div className="help">{t('xport.pgMulti')}</div>
          ) : null}
        </fieldset>

        {!quick ? (
          <>
            {scope === 'server' && !sql ? (
              <fieldset className="panel">
                <legend>{t('xport.databases')}</legend>
                {dbs.isLoading ? <Loading /> : null}
                <div className="form-row">
                  <button type="button" className="link-button" onClick={() => setSelDbs(userDbs)}>
                    {t('xport.selectAll')}
                  </button>
                  <button type="button" className="link-button" onClick={() => setSelDbs([])}>
                    {t('xport.unselectAll')}
                  </button>
                </div>
                <select
                  multiple
                  size={Math.min(10, Math.max(3, userDbs.length))}
                  aria-label={t('xport.databases')}
                  value={dbChoice}
                  onChange={(e) => setSelDbs([...e.target.selectedOptions].map((o) => o.value))}
                >
                  {userDbs.map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </select>
              </fieldset>
            ) : null}

            {scope === 'database' && !sql && pgAllSchemas ? (
              <fieldset className="panel">
                <legend>{t('xport.tables')}</legend>
                <div className="help">{t('xport.pgAllSchemas')}</div>
              </fieldset>
            ) : null}
            {scope === 'database' && !sql && !pgAllSchemas ? (
              <fieldset className="panel">
                <legend>{t('xport.tables')}</legend>
                {tables.isLoading ? <Loading /> : null}
                <table className="data export-tables">
                  <thead>
                    <tr>
                      <th>{t('xport.tables')}</th>
                      {def.structure ? (
                        <th>
                          <label className="inline-check">
                            <input
                              type="checkbox"
                              aria-label={t('xport.structure')}
                              checked={tableChoice.length > 0 && tableChoice.every((p) => p.structure)}
                              onChange={(e) => setAllPicks('structure', e.target.checked)}
                            />{' '}
                            {t('xport.structure')}
                          </label>
                        </th>
                      ) : null}
                      {def.data ? (
                        <th>
                          <label className="inline-check">
                            <input
                              type="checkbox"
                              aria-label={t('xport.data')}
                              checked={tableChoice.length > 0 && tableChoice.every((p) => p.data)}
                              onChange={(e) => setAllPicks('data', e.target.checked)}
                            />{' '}
                            {t('xport.data')}
                          </label>
                        </th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody>
                    {tableChoice.map((p, i) => (
                      <tr key={p.name}>
                        <td>{p.name}</td>
                        {(['structure', 'data'] as const)
                          .filter((k) => def[k])
                          .map((k) => (
                            <td key={k} className="center">
                              <input
                                type="checkbox"
                                aria-label={`${p.name} ${t(`xport.${k}`)}`}
                                checked={p[k]}
                                onChange={(e) =>
                                  setPicks(
                                    tableChoice.map((x, j) =>
                                      j === i ? { ...x, [k]: e.target.checked } : x,
                                    ),
                                  )
                                }
                              />
                            </td>
                          ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </fieldset>
            ) : null}

            {scope === 'table' && !sql ? (
              <fieldset className="panel">
                <legend>{t('xport.rows')}</legend>
                <label className="inline-check option-line">
                  <input type="radio" name="rows" checked={allRows} onChange={() => setAllRows(true)} />{' '}
                  {t('xport.allRows')}
                </label>
                <label className="inline-check option-line">
                  <input type="radio" name="rows" checked={!allRows} onChange={() => setAllRows(false)} />{' '}
                  {t('xport.someRows')}
                </label>
                {!allRows ? (
                  <div className="form-row">
                    <label htmlFor="x-count">{t('xport.count')}</label>
                    <input
                      id="x-count"
                      type="number"
                      min={1}
                      value={rows.count}
                      onChange={(e) => setRows({ ...rows, count: Number(e.target.value) })}
                    />
                    <label htmlFor="x-start">{t('xport.start')}</label>
                    <input
                      id="x-start"
                      type="number"
                      min={0}
                      value={rows.start}
                      onChange={(e) => setRows({ ...rows, start: Number(e.target.value) })}
                    />
                  </div>
                ) : null}
              </fieldset>
            ) : null}

            <fieldset className="panel">
              <legend>{t('xport.output')}</legend>
              <label className="inline-check option-line">
                <input
                  type="radio"
                  name="mode"
                  checked={mode === 'download'}
                  onChange={() => setMode('download')}
                />{' '}
                {t('xport.toFile')}
              </label>
              {mode === 'download' || mode === 'server' ? (
                <div className="indent">
                  <div className="form-row">
                    <label htmlFor="x-template">{t('xport.template')}</label>
                    <input id="x-template" value={template} onChange={(e) => setTemplate(e.target.value)} />
                    <span className="help">{t('xport.templateHelp')}</span>
                  </div>
                  <div className="form-row">
                    <label htmlFor="x-charset">{t('xport.charset')}</label>
                    <select id="x-charset" value={charset} onChange={(e) => setCharset(e.target.value)}>
                      {EXPORT_CHARSETS.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-row">
                    <label htmlFor="x-compression">{t('xport.compression')}</label>
                    <select
                      id="x-compression"
                      value={compression}
                      onChange={(e) => setCompression(e.target.value as typeof compression)}
                    >
                      {(['none', 'zip', 'gzip'] as const).map((c) => (
                        <option key={c} value={c}>
                          {t(`xport.compressions.${c}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  {scope !== 'table' && !sql ? (
                    <label className="inline-check option-line">
                      <input
                        type="checkbox"
                        checked={perTable}
                        onChange={(e) => setPerTable(e.target.checked)}
                      />{' '}
                      {t('xport.perTable')}
                    </label>
                  ) : null}
                  {scope !== 'table' && !sql ? (
                    <div className="form-row">
                      <label htmlFor="x-skip">{t('xport.skipLarger')}</label>
                      <input
                        id="x-skip"
                        type="number"
                        min={0}
                        value={skipLarger || ''}
                        onChange={(e) => setSkipLarger(Number(e.target.value))}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
              <label className="inline-check option-line">
                <input type="radio" name="mode" checked={mode === 'text'} onChange={() => setMode('text')} />{' '}
                {t('xport.toText')}
              </label>
              {info.data?.saveDir ? (
                <label className="inline-check option-line">
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === 'server'}
                    onChange={() => setMode('server')}
                  />{' '}
                  {t('xport.toServer')}
                </label>
              ) : null}
            </fieldset>

            <fieldset className="panel">
              <legend>{t('xport.formatOptions')}</legend>
              {def.structure && def.data && !sql ? (
                <div className="form-row option-line">
                  <label htmlFor="x-what">{t('xport.what')}</label>
                  <select
                    id="x-what"
                    value={what}
                    onChange={(e) => setWhat(e.target.value as StructureOrData)}
                  >
                    {(['structure', 'data', 'both'] as const).map((w) => (
                      <option key={w} value={w}>
                        {t(`xport.whats.${w}`)}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <OptionsForm
                defs={def.options}
                engine={engine}
                values={options}
                onChange={setOptions}
                idPrefix="xopt"
              />
            </fieldset>
          </>
        ) : null}

        <div className="form-actions">
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? t('xport.preparing') : t('xport.go')}
          </button>
        </div>
      </form>
    </section>
  );
}
