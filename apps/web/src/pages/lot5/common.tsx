import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import type { ActionResult } from '../../api';
import { ErrorMessage, Message } from '../../components/Message';
import { useCurrentServer } from '../../session';

/** Contexte courant : serveur, base, schéma PostgreSQL, table. */
export function usePlace() {
  const server = useCurrentServer()!;
  const { db = '', table } = useParams();
  const [search] = useSearchParams();
  const schema = server.engine === 'postgres' ? (search.get('schema') ?? 'public') : undefined;
  return { server, srv: server.id, engine: server.engine, db, table, schema };
}

/** Bloc SQL repliable (« Exporter » de phpMyAdmin pour une routine, un événement…). */
export function SqlBlock({ sql }: { sql: string }) {
  return <pre className="sql-box">{sql}</pre>;
}

/**
 * Formulaire d'édition avec aperçu du SQL : « Aperçu SQL » puis « Exécuter ».
 * save(preview) appelle l'API ; onSaved après exécution.
 */
export function useSaveWithPreview(save: (preview: boolean) => Promise<ActionResult>, onSaved: () => void) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const go = async (p: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await save(p);
      if (p) setPreview(r.sql);
      else {
        setPreview(null);
        onSaved();
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const buttons = (extra?: ReactNode) => (
    <div className="form-actions">
      {extra}
      <button type="button" disabled={busy} onClick={() => void go(true)}>
        {t('l5.common.previewSql')}
      </button>
      <button type="submit" className="btn-primary" disabled={busy}>
        {t('l5.common.go')}
      </button>
    </div>
  );
  const feedback = (
    <>
      {error ? <ErrorMessage error={error} /> : null}
      {preview ? (
        <Message kind="notice">
          <pre className="sql-box">{preview.join(';\n')};</pre>
        </Message>
      ) : null}
    </>
  );
  return { submit: () => void go(false), buttons, feedback, busy };
}

export function Field({
  label,
  children,
  help,
}: {
  label: ReactNode;
  children: ReactNode;
  help?: ReactNode;
}) {
  return (
    <label className="form-row">
      <span>{label}</span>
      {children}
      {help ? <span className="help">{help}</span> : null}
    </label>
  );
}

export function formatBytes(n: number | null | undefined) {
  if (n === null || n === undefined) return '';
  const u = ['o', 'Kio', 'Mio', 'Gio', 'Tio'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i ? v.toFixed(1) : v} ${u[i]}`;
}
