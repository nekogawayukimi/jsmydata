import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MaintenanceReport, StructureResult } from '../api';
import { ErrorMessage, Message } from './Message';

type Call = (preview: boolean) => Promise<StructureResult>;

/** Objets supprimés ou renommés : bases, ou tables d'une base. */
export type Dropped = { srv: string; dbs: string[] } | { srv: string; db: string; tables: string[] };

interface Options {
  /** Confirmation (DROP, TRUNCATE…) : le SQL exact est affiché avant exécution. */
  confirm?: boolean;
  onDone?: (r: StructureResult) => void;
  /** Bases supprimées : leurs requêtes sont oubliées au lieu d'être rechargées (sinon 400). */
  dropped?: Dropped;
}

/**
 * Exécution d'une opération de structure : aperçu SQL, confirmation des opérations destructives,
 * puis rafraîchissement de la navigation (arbre, listes, structure).
 */
export function useDdl() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<StructureResult | null>(null);
  const [preview, setPreview] = useState<{ sql: string[]; run: () => void } | null>(null);

  /**
   * Rafraîchit la navigation. Les requêtes d'une base supprimée ou renommée ne sont pas rechargées
   * (elles échoueraient) : la base est retirée de la liste, les écrans qui l'affichent se démontent
   * et le cache les oublie ensuite.
   */
  const refresh = (dropped?: Dropped) => {
    const gone = ({ queryKey: k }: { queryKey: readonly unknown[] }) => {
      if (!dropped || k[1] !== dropped.srv) return false;
      if ('tables' in dropped) {
        const i = k.indexOf(dropped.db);
        return i >= 2 && k.slice(i + 1).some((x) => typeof x === 'string' && dropped.tables.includes(x));
      }
      return (
        !(k[0] === 'nav' && k[2] === 'dbs') &&
        k.slice(2).some((x) => typeof x === 'string' && dropped.dbs.includes(x))
      );
    };
    if (dropped && 'dbs' in dropped) {
      qc.setQueryData<{ name: string }[]>(['nav', dropped.srv, 'dbs'], (old) =>
        old?.filter((x) => !dropped.dbs.includes(x.name)),
      );
    }
    for (const root of ['nav', 'structure', 'rows']) {
      void qc.invalidateQueries({ queryKey: [root], predicate: (q) => !gone(q) });
    }
  };

  const run = async (call: Call, opts: Options = {}) => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      if (opts.confirm) {
        const p = await call(true);
        if (!window.confirm(t('ddl.confirm', { sql: p.sql.join(';\n') }))) return;
      }
      const r = await call(false);
      setDone(r);
      refresh(opts.dropped);
      opts.onDone?.(r);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const showPreview = async (call: Call, opts: Options = {}) => {
    setBusy(true);
    setError(null);
    try {
      const p = await call(true);
      setPreview({ sql: p.sql, run: () => void run(call, opts) });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    error,
    done,
    preview,
    run,
    showPreview,
    clear: () => (setDone(null), setError(null), setPreview(null)),
  };
}

export type Ddl = ReturnType<typeof useDdl>;

/** Retour d'une opération : SQL exécuté, rapports de maintenance, erreur avec l'instruction fautive, aperçu. */
export function DdlFeedback({ ddl }: { ddl: Ddl }) {
  const { t } = useTranslation();
  return (
    <>
      {ddl.error ? <ErrorMessage error={ddl.error} /> : null}
      {ddl.preview ? (
        <Message kind="notice">
          <strong>{t('ddl.previewTitle')}</strong>
          {ddl.preview.sql.length === 0 ? <div>{t('ddl.nothing')}</div> : null}
          {ddl.preview.sql.map((s, i) => (
            <pre key={i} className="sql-box">
              {s}
            </pre>
          ))}
          <div className="form-actions">
            <button type="button" onClick={() => ddl.clear()}>
              {t('ddl.back')}
            </button>{' '}
            <button type="button" className="btn-primary" disabled={ddl.busy} onClick={ddl.preview.run}>
              {t('ddl.go')}
            </button>
          </div>
        </Message>
      ) : null}
      {ddl.done ? (
        <Message kind="success">
          {ddl.done.executed ? <div>{t('ddl.done')}</div> : null}
          {ddl.done.sql.map((s, i) => (
            <pre key={i} className="sql-box">
              {s}
            </pre>
          ))}
          {ddl.done.reports?.map((r, i) => (
            <Report key={i} report={r} />
          ))}
        </Message>
      ) : null}
    </>
  );
}

function Report({ report }: { report: MaintenanceReport }) {
  if (!report.rows.length) return null;
  return (
    <table className="data compact">
      <thead>
        <tr>
          {report.fields.map((f) => (
            <th key={f}>{f}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {report.rows.map((row, i) => (
          <tr key={i}>
            {row.map((v, j) => (
              <td key={j}>{v === null ? 'NULL' : String(v)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
