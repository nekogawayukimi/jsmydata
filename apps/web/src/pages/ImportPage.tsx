import {
  IMPORT_CHARSETS,
  IMPORT_FORMAT_ORDER,
  IMPORT_FORMATS,
  type ExportScope,
  type ImportFormat,
  type ImportOptions,
  type JobStatus,
} from '@jsmydata/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { transfer } from '../api';
import { Icon } from '../components/Icon';
import { ErrorMessage, Message } from '../components/Message';
import { defaultOptions, OptionsForm, type OptionValues } from '../components/OptionsForm';
import { formatBytes, formatNumber } from '../format';
import { useCurrentServer } from '../session';

/** Format proposé d'après l'extension du fichier (.sql.gz, .csv.zip…). */
function guessFormat(name: string, scope: ExportScope): ImportFormat | null {
  const parts = name.toLowerCase().split('.').slice(1);
  for (const ext of parts.reverse()) {
    for (const f of IMPORT_FORMAT_ORDER) {
      if (
        IMPORT_FORMATS[f].scopes.includes(scope) &&
        IMPORT_FORMATS[f].exts.includes(ext) &&
        ext !== 'zip' &&
        ext !== 'txt'
      )
        return f;
    }
  }
  return null;
}

/** Onglet « Importer » : téléversement en flux, progression en temps réel, annulation, reprise. */
export function ImportPage(props: { scope: ExportScope }) {
  const { db, table } = useParams();
  const [search] = useSearchParams();
  // Nouvelle base, table ou requête : formulaire réinitialisé.
  return <ImportPageInner key={`${db ?? ''}|${table ?? ''}|${search.toString()}`} {...props} />;
}

function ImportPageInner({ scope }: { scope: ExportScope }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const server = useCurrentServer()!;
  const engine = server.engine;
  const { db, table } = useParams();
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? undefined;
  const lang = i18n.language;

  const info = useQuery({ queryKey: ['transfer-info', server.id], queryFn: () => transfer.info(server.id) });
  const formats = IMPORT_FORMAT_ORDER.filter((f) => f !== 'shp' && IMPORT_FORMATS[f].scopes.includes(scope));

  const [file, setFile] = useState<File | null>(null);
  const [serverFile, setServerFile] = useState('');
  const [charset, setCharset] = useState('utf-8');
  const [skip, setSkip] = useState(0);
  const [fkChecks, setFkChecks] = useState(true);
  const [format, setFormatState] = useState<ImportFormat>(formats[0]!);
  const [options, setOptions] = useState<OptionValues>(() =>
    defaultOptions(IMPORT_FORMATS[formats[0]!].options, engine),
  );
  const [dragging, setDragging] = useState(false);
  const [upload, setUpload] = useState<{ sent: number; total: number } | null>(null);
  const [job, setJob] = useState<JobStatus | null>(null);
  const [jobFile, setJobFile] = useState('');
  const [error, setError] = useState<unknown>(null);
  const stopWatch = useRef<(() => void) | null>(null);
  const abort = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const setFormat = (f: ImportFormat) => {
    setFormatState(f);
    setOptions(defaultOptions(IMPORT_FORMATS[f].options, engine));
  };
  useEffect(() => () => stopWatch.current?.(), []);

  const choose = (f: File | null) => {
    setFile(f);
    if (f) {
      setServerFile('');
      const g = guessFormat(f.name, scope);
      if (g) setFormat(g);
    }
  };

  const running = Boolean(upload) || job?.state === 'running';

  const onDone = (s: JobStatus) => {
    setJob(s);
    if (s.state !== 'running') {
      // Tables créées, lignes ajoutées : arbre, listes et grilles rechargés.
      void qc.invalidateQueries({ queryKey: ['nav'] });
      void qc.invalidateQueries({ queryKey: ['structure'] });
      void qc.invalidateQueries({ queryKey: ['rows'] });
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setJob(null);
    if (!file && !serverFile) {
      setError(new Error(t('mport.noFile')));
      return;
    }
    const opts: ImportOptions = {
      scope,
      db,
      schema,
      table: scope === 'table' ? table : undefined,
      format,
      charset,
      skip: skip || undefined,
      disableForeignKeys: !fkChecks,
      options,
    };
    try {
      let started: JobStatus;
      if (file) {
        abort.current = new AbortController();
        setUpload({ sent: 0, total: file.size });
        setJobFile(file.name);
        started = await transfer.upload(
          server.id,
          opts,
          file,
          (sent, total) => setUpload({ sent, total }),
          abort.current.signal,
        );
      } else {
        setJobFile(serverFile);
        started = await transfer.importServerFile(server.id, { ...opts, serverFile });
      }
      setUpload(null);
      setJob(started);
      stopWatch.current?.();
      stopWatch.current = transfer.watch(server.id, started.id, onDone);
    } catch (err) {
      setUpload(null);
      setError(err);
    }
  };

  const cancel = async () => {
    if (upload) abort.current?.abort();
    else if (job) await transfer.cancel(server.id, job.id).catch(setError);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    choose(e.dataTransfer.files[0] ?? null);
  };

  const title =
    scope === 'server'
      ? t('mport.titleServer')
      : scope === 'database'
        ? t('mport.titleDb', { db })
        : t('mport.titleTable', { table });
  const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const seconds = job?.finishedAt ? ((job.finishedAt - job.startedAt) / 1000).toFixed(1) : '';

  return (
    <section className="import-page">
      <h2>
        <Icon name="import" /> {title}
      </h2>
      {error ? <ErrorMessage error={error} /> : null}

      {upload ? (
        <div className="panel progress-panel" role="status">
          <div>{t('mport.uploading', { pct: pct(upload.sent, upload.total) })}</div>
          <progress max={100} value={pct(upload.sent, upload.total)} />
          <button type="button" onClick={() => void cancel()}>
            {t('mport.cancel')}
          </button>
        </div>
      ) : null}

      {job?.state === 'running' ? (
        <div className="panel progress-panel" role="status">
          <div>{t('mport.running')}</div>
          <progress max={100} value={pct(job.bytesRead, job.bytesTotal)} />
          <div className="help">
            {t('mport.progress', {
              read: formatBytes(job.bytesRead, lang),
              total: formatBytes(job.bytesTotal, lang),
              statements: formatNumber(job.statements, lang),
              rows: formatNumber(job.rows, lang),
            })}
          </div>
          <button type="button" onClick={() => void cancel()}>
            {t('mport.cancel')}
          </button>
        </div>
      ) : null}

      {job?.state === 'done' ? (
        <Message kind="success">
          <div>{t('mport.done', { count: job.statements, file: jobFile })}</div>
          <div>{t('mport.doneRows', { rows: formatNumber(job.rows, lang), seconds })}</div>
          {job.created.length ? <div>{t('mport.created', { list: job.created.join(', ') })}</div> : null}
        </Message>
      ) : null}
      {job?.state === 'cancelled' ? (
        <Message kind="notice">{t('mport.cancelled', { position: job.position })}</Message>
      ) : null}
      {job?.state === 'error' && job.error ? (
        <Message kind="error">
          <strong>{t('mport.failed', { n: job.error.position + 1 })}</strong>
          <div>{job.error.message}</div>
          {job.error.sql ? <pre className="sql-box">{job.error.sql}</pre> : null}
          {job.error.position > 0 ? (
            <button type="button" className="link-button" onClick={() => setSkip(job.error!.position)}>
              {t('mport.resume', { position: job.error.position })}
            </button>
          ) : null}
        </Message>
      ) : null}
      {job && job.state !== 'running' && job.warnings.length ? (
        <Message kind="notice">
          <strong>{t('mport.warnings')}</strong>
          <ul>
            {job.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Message>
      ) : null}

      <form onSubmit={(e) => void submit(e)}>
        <fieldset className="panel">
          <legend>{t('mport.file')}</legend>
          <div
            className={`dropzone${dragging ? ' dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <span>{file ? `${file.name} (${formatBytes(file.size, lang)})` : t('mport.drop')}</span>{' '}
            <button type="button" onClick={() => input.current?.click()}>
              {t('mport.browse')}
            </button>
            <input
              ref={input}
              type="file"
              hidden
              aria-label={t('mport.file')}
              onChange={(e) => choose(e.target.files?.[0] ?? null)}
            />
          </div>
          {info.data ? (
            <div className="help">
              {t('mport.maxSize', { size: formatBytes(info.data.maxUploadMb * 1048576, lang) })}
            </div>
          ) : null}
          <div className="help">{t('mport.compressed')}</div>
          {info.data?.uploadDir ? (
            <div className="form-row">
              <label htmlFor="m-server">{t('mport.serverFile')}</label>
              <select
                id="m-server"
                value={serverFile}
                onChange={(e) => {
                  setServerFile(e.target.value);
                  if (e.target.value) {
                    setFile(null);
                    const g = guessFormat(e.target.value, scope);
                    if (g) setFormat(g);
                  }
                }}
              >
                <option value="">{t('mport.none')}</option>
                {info.data.uploadFiles.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="form-row">
            <label htmlFor="m-charset">{t('mport.charset')}</label>
            <select id="m-charset" value={charset} onChange={(e) => setCharset(e.target.value)}>
              {IMPORT_CHARSETS.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
        </fieldset>

        <fieldset className="panel">
          <legend>{t('mport.partial')}</legend>
          <div className="form-row">
            <label htmlFor="m-skip">{t('mport.skip')}</label>
            <input
              id="m-skip"
              type="number"
              min={0}
              value={skip}
              onChange={(e) => setSkip(Math.max(0, Number(e.target.value)))}
            />
          </div>
        </fieldset>

        {engine !== 'postgres' ? (
          <fieldset className="panel">
            <legend>{t('mport.other')}</legend>
            <label className="inline-check option-line">
              <input type="checkbox" checked={fkChecks} onChange={(e) => setFkChecks(e.target.checked)} />{' '}
              {t('mport.fkChecks')}
            </label>
          </fieldset>
        ) : null}

        <fieldset className="panel">
          <legend>{t('mport.format')}</legend>
          <select
            aria-label={t('mport.format')}
            value={format}
            onChange={(e) => setFormat(e.target.value as ImportFormat)}
          >
            {formats.map((f) => (
              <option key={f} value={f}>
                {t(`mport.formats.${f}`)}
              </option>
            ))}
          </select>
          <OptionsForm
            defs={IMPORT_FORMATS[format].options}
            engine={engine}
            values={options}
            onChange={setOptions}
            idPrefix="mopt"
          />
        </fieldset>

        <div className="form-actions">
          <button type="submit" className="btn-primary" disabled={running}>
            {t('mport.go')}
          </button>
        </div>
      </form>
    </section>
  );
}
