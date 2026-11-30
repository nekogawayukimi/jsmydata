import { THEMES } from '@jsmydata/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { lot5, type SetupState } from '../../api5';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { ThemeToggle } from '../../components/ThemeToggle';
import { Field } from './common';

type ServerCfg = {
  verbose?: string;
  engine: 'mysql' | 'postgres' | 'sqlite';
  host?: string;
  port?: number;
  socket?: string;
  auth_type: 'cookie' | 'config' | 'http' | 'signon';
  user?: string;
  password?: string;
  database?: string;
  file?: string;
  SignonURL?: string;
  only_db?: string[];
  AllowRoot?: boolean;
  AllowNoPassword?: boolean;
  [k: string]: unknown;
};
type Cfg = Record<string, unknown> & { Servers?: ServerCfg[]; listen?: { host?: string; port?: number } };

const blankServer = (): ServerCfg => ({ engine: 'mysql', host: '127.0.0.1', auth_type: 'cookie' });

/**
 * Assistant de configuration (/setup) : construit jsmydata.config.json pas à pas,
 * comme le /setup de phpMyAdmin, puis l'affiche, le télécharge ou l'enregistre.
 */
export function SetupPage() {
  const q = useQuery({ queryKey: ['setup'], queryFn: lot5.setup, retry: false });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorMessage error={q.error} />;
  return <SetupForm state={q.data!} />;
}

function SetupForm({ state }: { state: SetupState }) {
  const { t } = useTranslation();
  const q = { data: state };
  const [cfg, setCfg] = useState<Cfg>(() => (state.config ?? {}) as Cfg);
  const [editing, setEditing] = useState<number | null>(null);
  const [format, setFormat] = useState<'json' | 'yaml'>('json');
  const [preview, setPreview] = useState<{ text: string; masked: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);

  if (!q.data.allowed)
    return (
      <div className="login-page">
        <div className="login-box">
          <Message kind="error">{t('l5.setup.disabled')}</Message>
          <Link to="/login">{t('l5.common.back')}</Link>
        </div>
      </div>
    );

  const servers = cfg.Servers ?? [];
  const setServers = (list: ServerCfg[]) => setCfg({ ...cfg, Servers: list });
  const set = (k: string, v: unknown) => setCfg({ ...cfg, [k]: v === '' ? undefined : v });
  const listen = cfg.listen ?? {};

  const run = async (fn: () => Promise<void>) => {
    setError(null);
    setMsg(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    }
  };
  const download = async () =>
    run(async () => {
      const r = await lot5.setupPreview(cfg, format);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(
        new Blob([r.text], { type: format === 'json' ? 'application/json' : 'text/yaml' }),
      );
      a.download = `jsmydata.config.${format === 'json' ? 'json' : 'yaml'}`;
      a.click();
      URL.revokeObjectURL(a.href);
    });

  const s = editing !== null ? servers[editing] : null;
  const setS = (patch: Partial<ServerCfg>) =>
    editing !== null && setServers(servers.map((x, i) => (i === editing ? { ...x, ...patch } : x)));

  return (
    <div className="setup-page">
      <header className="setup-header">
        <h1 className="logo">
          <span className="logo-js">Js</span>
          <span className="logo-my">My</span>
          <span className="logo-data">Data</span>
        </h1>
        <span>{t('l5.setup.title')}</span>
        <ThemeToggle />
        <Link to="/login">{t('l5.setup.toLogin')}</Link>
      </header>
      <main className="content">
        <p className="help">
          {t('l5.setup.intro')} <code>{q.data.file}</code>
          {q.data.exists ? ` (${t('l5.setup.exists')})` : ` (${t('l5.setup.notExists')})`}
        </p>
        {error ? <ErrorMessage error={error} /> : null}
        {msg ? <Message kind="success">{msg}</Message> : null}

        <fieldset className="panel">
          <legend>{t('l5.setup.servers')}</legend>
          <table className="data">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('l5.setup.verbose')}</th>
                <th>{t('l5.setup.engine')}</th>
                <th>{t('l5.setup.host')}</th>
                <th>{t('l5.setup.auth')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {servers.map((x, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>{x.verbose ?? ''}</td>
                  <td>{x.engine}</td>
                  <td>
                    {x.engine === 'sqlite'
                      ? String(x.file ?? cfg.SqliteDir ?? '')
                      : `${x.host ?? x.socket ?? ''}${x.port ? `:${x.port}` : ''}`}
                  </td>
                  <td>{x.auth_type}</td>
                  <td className="row-actions">
                    <button type="button" className="link-button" onClick={() => setEditing(i)}>
                      {t('l5.common.edit')}
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => {
                        setServers(servers.filter((_, j) => j !== i));
                        setEditing(null);
                      }}
                    >
                      {t('l5.common.drop')}
                    </button>
                  </td>
                </tr>
              ))}
              {!servers.length ? (
                <tr>
                  <td colSpan={6} className="muted">
                    {t('l5.setup.noServers')}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          <p className="link-bar">
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setServers([...servers, blankServer()]);
                setEditing(servers.length);
              }}
            >
              {t('l5.setup.addServer')}
            </button>
            {(q.data.detected ?? []).map((d, i) => (
              <button
                key={i}
                type="button"
                className="link-button"
                onClick={() =>
                  setServers([
                    ...servers,
                    {
                      engine: d.engine as ServerCfg['engine'],
                      host: d.socket ? undefined : d.host,
                      port: d.port,
                      socket: d.socket,
                      verbose: d.verbose,
                      auth_type: 'cookie',
                    },
                  ])
                }
              >
                + {t('l5.setup.detected', { name: d.verbose ?? d.engine })}
              </button>
            ))}
          </p>
          {s ? (
            <fieldset className="panel">
              <legend>{t('l5.setup.serverN', { n: (editing ?? 0) + 1 })}</legend>
              <Field label={t('l5.setup.verbose')}>
                <input
                  value={s.verbose ?? ''}
                  onChange={(e) => setS({ verbose: e.target.value || undefined })}
                />
              </Field>
              <Field label={t('l5.setup.engine')}>
                <select
                  value={s.engine}
                  onChange={(e) => setS({ engine: e.target.value as ServerCfg['engine'] })}
                >
                  <option value="mysql">MySQL / MariaDB</option>
                  <option value="postgres">PostgreSQL</option>
                  <option value="sqlite">SQLite</option>
                </select>
              </Field>
              {s.engine === 'sqlite' ? (
                <Field label={t('l5.setup.file')} help={t('l5.setup.fileHelp')}>
                  <input value={s.file ?? ''} onChange={(e) => setS({ file: e.target.value || undefined })} />
                </Field>
              ) : (
                <>
                  <Field label={t('l5.setup.host')}>
                    <input
                      value={s.host ?? ''}
                      onChange={(e) => setS({ host: e.target.value || undefined })}
                    />
                  </Field>
                  <Field label={t('l5.setup.port')}>
                    <input
                      type="number"
                      className="short-input"
                      value={s.port ?? ''}
                      placeholder={s.engine === 'postgres' ? '5432' : '3306'}
                      onChange={(e) => setS({ port: e.target.value ? Number(e.target.value) : undefined })}
                    />
                  </Field>
                  <Field label={t('l5.setup.socket')}>
                    <input
                      value={s.socket ?? ''}
                      onChange={(e) => setS({ socket: e.target.value || undefined })}
                    />
                  </Field>
                  {s.engine === 'postgres' ? (
                    <Field label={t('l5.setup.database')}>
                      <input
                        value={s.database ?? ''}
                        placeholder="postgres"
                        onChange={(e) => setS({ database: e.target.value || undefined })}
                      />
                    </Field>
                  ) : null}
                  <Field label={t('l5.setup.auth')}>
                    <select
                      value={s.auth_type}
                      onChange={(e) => setS({ auth_type: e.target.value as ServerCfg['auth_type'] })}
                    >
                      <option value="cookie">cookie</option>
                      <option value="config">config</option>
                      <option value="http">http</option>
                      <option value="signon">signon</option>
                    </select>
                  </Field>
                  {s.auth_type === 'config' || s.auth_type === 'cookie' ? (
                    <Field
                      label={t('l5.setup.user')}
                      help={s.auth_type === 'cookie' ? t('l5.setup.userHelp') : undefined}
                    >
                      <input
                        value={s.user ?? ''}
                        onChange={(e) => setS({ user: e.target.value || undefined })}
                      />
                    </Field>
                  ) : null}
                  {s.auth_type === 'config' ? (
                    <Field label={t('l5.setup.password')}>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={s.password ?? ''}
                        onChange={(e) => setS({ password: e.target.value || undefined })}
                      />
                    </Field>
                  ) : null}
                  {s.auth_type === 'signon' ? (
                    <Field label="SignonURL">
                      <input
                        className="wide-input"
                        value={s.SignonURL ?? ''}
                        onChange={(e) => setS({ SignonURL: e.target.value || undefined })}
                      />
                    </Field>
                  ) : null}
                  <Field label={t('l5.setup.onlyDb')} help={t('l5.setup.onlyDbHelp')}>
                    <input
                      value={(s.only_db ?? []).join(', ')}
                      onChange={(e) =>
                        setS({
                          only_db: e.target.value.trim()
                            ? e.target.value
                                .split(',')
                                .map((x) => x.trim())
                                .filter(Boolean)
                            : undefined,
                        })
                      }
                    />
                  </Field>
                  <Field label={t('l5.setup.allowRoot')}>
                    <input
                      type="checkbox"
                      checked={s.AllowRoot !== false}
                      onChange={(e) => setS({ AllowRoot: e.target.checked ? undefined : false })}
                    />
                  </Field>
                </>
              )}
              <button type="button" onClick={() => setEditing(null)}>
                {t('l5.common.close')}
              </button>
            </fieldset>
          ) : null}
        </fieldset>

        <fieldset className="panel">
          <legend>{t('l5.setup.general')}</legend>
          <Field label={t('l5.setup.listenHost')} help={t('l5.setup.listenHelp')}>
            <input
              value={listen.host ?? ''}
              placeholder="127.0.0.1"
              onChange={(e) => set('listen', { ...listen, host: e.target.value || undefined })}
            />
          </Field>
          <Field label={t('l5.setup.listenPort')}>
            <input
              type="number"
              className="short-input"
              value={listen.port ?? ''}
              placeholder="8080"
              onChange={(e) =>
                set('listen', { ...listen, port: e.target.value ? Number(e.target.value) : undefined })
              }
            />
          </Field>
          <Field label="TrustProxy" help={t('l5.setup.trustProxyHelp')}>
            <input
              type="checkbox"
              checked={Boolean(cfg.TrustProxy)}
              onChange={(e) => set('TrustProxy', e.target.checked || undefined)}
            />
          </Field>
          <Field label="DefaultLang">
            <select
              value={String(cfg.DefaultLang ?? 'auto')}
              onChange={(e) => set('DefaultLang', e.target.value === 'auto' ? undefined : e.target.value)}
            >
              <option value="auto">auto</option>
              <option value="fr">fr</option>
              <option value="en">en</option>
            </select>
          </Field>
          <Field label="ThemeDefault">
            <select
              value={String(cfg.ThemeDefault ?? 'jmd-default')}
              onChange={(e) =>
                set('ThemeDefault', e.target.value === 'jmd-default' ? undefined : e.target.value)
              }
            >
              {THEMES.map((th) => (
                <option key={th}>{th}</option>
              ))}
            </select>
          </Field>
          <Field label="ThemeColorMode">
            <select
              value={String(cfg.ThemeColorMode ?? 'auto')}
              onChange={(e) => set('ThemeColorMode', e.target.value === 'auto' ? undefined : e.target.value)}
            >
              <option>auto</option>
              <option>light</option>
              <option>dark</option>
            </select>
          </Field>
          <Field label="LoginCookieValidity" help={t('l5.setup.secondsHelp')}>
            <input
              type="number"
              className="short-input"
              value={Number(cfg.LoginCookieValidity ?? '') || ''}
              placeholder="1440"
              onChange={(e) =>
                set('LoginCookieValidity', e.target.value ? Number(e.target.value) : undefined)
              }
            />
          </Field>
          <Field label="MaxRows">
            <input
              type="number"
              className="short-input"
              value={Number(cfg.MaxRows ?? '') || ''}
              placeholder="25"
              onChange={(e) => set('MaxRows', e.target.value ? Number(e.target.value) : undefined)}
            />
          </Field>
          <Field label="AllowArbitraryServer">
            <input
              type="checkbox"
              checked={Boolean(cfg.AllowArbitraryServer)}
              onChange={(e) => set('AllowArbitraryServer', e.target.checked || undefined)}
            />
          </Field>
          <Field label="SqliteDir">
            <input value={String(cfg.SqliteDir ?? '')} onChange={(e) => set('SqliteDir', e.target.value)} />
          </Field>
          <Field label="UploadDir">
            <input value={String(cfg.UploadDir ?? '')} onChange={(e) => set('UploadDir', e.target.value)} />
          </Field>
          <Field label="SaveDir">
            <input value={String(cfg.SaveDir ?? '')} onChange={(e) => set('SaveDir', e.target.value)} />
          </Field>
          <Field label="ConfigStorage" help={t('l5.setup.storageHelp')}>
            <input
              value={cfg.ConfigStorage === false ? '' : String(cfg.ConfigStorage ?? '')}
              placeholder="~/.jsmydata/storage.json"
              onChange={(e) => set('ConfigStorage', e.target.value)}
            />
          </Field>
          <Field label="TwoFactorAllowed">
            <input
              type="checkbox"
              checked={cfg.TwoFactorAllowed !== false}
              onChange={(e) => set('TwoFactorAllowed', e.target.checked ? undefined : false)}
            />
          </Field>
          <Field label="SetupEnabled" help={t('l5.setup.setupEnabledHelp')}>
            <input
              type="checkbox"
              checked={Boolean(cfg.SetupEnabled)}
              onChange={(e) => set('SetupEnabled', e.target.checked || undefined)}
            />
          </Field>
        </fieldset>

        <fieldset className="panel">
          <legend>{t('l5.setup.output')}</legend>
          <div className="form-row">
            <span>{t('l5.setup.format')}</span>
            <select value={format} onChange={(e) => setFormat(e.target.value as 'json' | 'yaml')}>
              <option value="json">JSON</option>
              <option value="yaml">YAML</option>
            </select>
          </div>
          <div className="form-actions">
            <button
              type="button"
              onClick={() => void run(async () => setPreview(await lot5.setupPreview(cfg, format)))}
            >
              {t('l5.setup.display')}
            </button>
            <button type="button" onClick={() => void download()}>
              {t('l5.setup.download')}
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={!q.data.writable}
              title={q.data.writable ? undefined : t('l5.setup.notWritable')}
              onClick={() =>
                void run(async () => {
                  const r = await lot5.setupSave(cfg);
                  setMsg(t('l5.setup.saved', { file: r.file }));
                })
              }
            >
              {t('l5.common.save')}
            </button>
          </div>
          {preview ? <pre className="sql-box">{preview.masked}</pre> : null}
        </fieldset>
      </main>
    </div>
  );
}
