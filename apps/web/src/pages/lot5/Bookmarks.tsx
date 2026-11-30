import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { lot5 } from '../../api5';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Message } from '../../components/Message';

/** Signets SQL de l'onglet SQL : enregistrer la requête, réutiliser ou exécuter un signet. */
export function BookmarkSave({ srv, db, sql }: { srv: string; db?: string; sql: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [label, setLabel] = useState('');
  const [shared, setShared] = useState(false);
  const [allDbs, setAllDbs] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const save = async () => {
    setError(null);
    setMsg(null);
    try {
      await lot5.saveBookmark(srv, { label: label.trim(), sql, db: allDbs ? undefined : db, shared });
      setMsg(t('l5.bookmarks.saved', { label: label.trim() }));
      setLabel('');
      await qc.invalidateQueries({ queryKey: ['l5', srv, 'bookmarks'] });
    } catch (err) {
      setError(err);
    }
  };
  return (
    <div className="bookmark-save">
      <label className="inline-check">
        <Icon name="bookmark" /> {t('l5.bookmarks.label')}
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          aria-label={t('l5.bookmarks.label')}
        />
      </label>
      <label className="inline-check">
        <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />{' '}
        {t('l5.bookmarks.shared')}
      </label>
      {db ? (
        <label className="inline-check">
          <input type="checkbox" checked={allDbs} onChange={(e) => setAllDbs(e.target.checked)} />{' '}
          {t('l5.bookmarks.allDbs')}
        </label>
      ) : null}
      <button type="button" disabled={!label.trim() || !sql.trim()} onClick={() => void save()}>
        {t('l5.bookmarks.save')}
      </button>
      {msg ? <Message kind="success">{msg}</Message> : null}
      {error ? <ErrorMessage error={error} /> : null}
    </div>
  );
}

export function BookmarkList({
  srv,
  db,
  onUse,
  onRun,
}: {
  srv: string;
  db?: string;
  onUse: (sql: string) => void;
  onRun: (sql: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['l5', srv, 'bookmarks', db ?? ''],
    queryFn: () => lot5.bookmarks(srv, db),
    retry: false,
  });
  const [error, setError] = useState<unknown>(null);
  const list = q.data ?? [];
  if (q.error) return null;
  return (
    <details className="panel bookmarks">
      <summary>
        <Icon name="bookmark" /> {t('l5.bookmarks.title')} ({list.length})
      </summary>
      {error ? <ErrorMessage error={error} /> : null}
      {!list.length ? <p className="help">{t('l5.bookmarks.none')}</p> : null}
      <ul className="history-list">
        {list.map((b) => (
          <li key={b.id}>
            <strong>{b.label}</strong>{' '}
            <span className="help">
              {b.db ? `${b.db} · ` : ''}
              {b.shared ? t('l5.bookmarks.sharedBy', { owner: b.owner }) : t('l5.bookmarks.private')}
            </span>
            <span className="row-actions">
              <button type="button" className="link-button" onClick={() => onUse(b.sql)}>
                {t('l5.bookmarks.use')}
              </button>
              <button type="button" className="link-button" onClick={() => onRun(b.sql)}>
                {t('l5.bookmarks.run')}
              </button>
              {b.mine ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={async () => {
                    if (!window.confirm(t('l5.bookmarks.confirmDrop', { label: b.label }))) return;
                    try {
                      await lot5.deleteBookmark(srv, b.id);
                      await qc.invalidateQueries({ queryKey: ['l5', srv, 'bookmarks'] });
                    } catch (err) {
                      setError(err);
                    }
                  }}
                >
                  {t('l5.common.drop')}
                </button>
              ) : null}
            </span>
            <code className="bookmark-sql">{b.sql.length > 160 ? b.sql.slice(0, 160) + '…' : b.sql}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}
