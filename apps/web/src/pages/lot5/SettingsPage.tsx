import { THEMES, type ColorMode, type ThemeName } from '@jsmydata/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { lot5 } from '../../api5';
import { SubTabs, useView } from '../../components/AdminKit';
import { Icon } from '../../components/Icon';
import { ErrorMessage, Loading, Message } from '../../components/Message';
import { changeLanguage, LANGUAGES } from '../../i18n';
import { PREF_DEFAULTS, prefsKey, usePrefsQuery, type Prefs } from '../../prefs';
import { useCurrentServer } from '../../session';
import { useTheme } from '../../theme';
import { Field } from './common';

const VIEWS = ['general', 'features', 'manage'] as const;

/** Onglet « Paramètres » du serveur : apparence, double authentification, préférences, import/export. */
export function SettingsPage() {
  const { t } = useTranslation();
  const view = useView(VIEWS, 'general');
  const server = useCurrentServer()!;
  const q = usePrefsQuery(server.id);
  return (
    <section className="admin-page">
      <h2>
        <Icon name="gear" /> {t('tabs.settings')}
      </h2>
      <SubTabs current={view} items={VIEWS.map((k) => ({ key: k, label: t(`l5.settings.views.${k}`) }))} />
      {q.isLoading ? <Loading /> : null}
      {q.error ? <ErrorMessage error={q.error} /> : null}
      {q.data && !q.data.storage ? <Message kind="notice">{t('l5.settings.noStorage')}</Message> : null}
      {view === 'general' ? <General /> : null}
      {view === 'features' && q.data ? (
        <Features key={JSON.stringify(q.data.prefs)} initial={q.data.prefs as Prefs} />
      ) : null}
      {view === 'manage' && q.data ? <Manage prefs={q.data.prefs as Prefs} /> : null}
    </section>
  );
}

function General() {
  const { t, i18n } = useTranslation();
  const { mode, locked, setMode, skin, setSkin } = useTheme();
  return (
    <>
      <fieldset className="panel">
        <legend>{t('home.appearance')}</legend>
        <Field label={t('home.language')}>
          <select value={i18n.language} onChange={(e) => changeLanguage(e.target.value)}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('home.theme')}>
          <select value={skin} onChange={(e) => setSkin(e.target.value as ThemeName)}>
            {THEMES.map((th) => (
              <option key={th} value={th}>
                {th}
              </option>
            ))}
          </select>
        </Field>
        <div className="form-row">
          <span id="settings-mode">{t('home.colorMode')}</span>
          <div className="segmented" role="radiogroup" aria-labelledby="settings-mode">
            {(['auto', 'light', 'dark'] as ColorMode[]).map((m) => (
              <label key={m} className={mode === m ? 'checked' : undefined}>
                <input
                  type="radio"
                  name="settings-mode"
                  checked={mode === m}
                  disabled={locked}
                  onChange={() => setMode(m)}
                />
                {t(`home.modes.${m}`)}
              </label>
            ))}
          </div>
        </div>
      </fieldset>
      <TwoFactor />
    </>
  );
}

function TwoFactor() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const q = usePrefsQuery(server.id);
  const qc = useQueryClient();
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);
  const tf = q.data?.twofactor;
  if (!tf) return null;
  const reload = () => qc.invalidateQueries({ queryKey: prefsKey(server.id) });
  const wrap = async (fn: () => Promise<unknown>, message: string) => {
    setError(null);
    setDone(null);
    try {
      await fn();
      setDone(message);
      setCode('');
      setSetup(null);
      await reload();
    } catch (err) {
      setError(err);
    }
  };
  return (
    <fieldset className="panel">
      <legend>{t('l5.twofactor.title')}</legend>
      {error ? <ErrorMessage error={error} /> : null}
      {done ? <Message kind="success">{done}</Message> : null}
      {!tf.allowed ? (
        <p className="muted">{t('l5.twofactor.unavailable')}</p>
      ) : tf.enabled ? (
        <form
          onSubmit={(e) => (
            e.preventDefault(),
            void wrap(() => lot5.twofactorDisable(server.id, code), t('l5.twofactor.disabled'))
          )}
        >
          <p>
            <strong>{t('l5.twofactor.on')}</strong> {t('l5.twofactor.onHelp')}
          </p>
          <Field label={t('l5.twofactor.code')}>
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <div className="form-actions">
            <button type="submit">{t('l5.twofactor.disable')}</button>
          </div>
        </form>
      ) : setup ? (
        <form
          onSubmit={(e) => (
            e.preventDefault(),
            void wrap(() => lot5.twofactorEnable(server.id, code), t('l5.twofactor.enabled'))
          )}
        >
          <p>{t('l5.twofactor.scan')}</p>
          <div className="qr" dangerouslySetInnerHTML={{ __html: setup.qr }} />
          <p className="help">
            {t('l5.twofactor.manual')}{' '}
            <code className="secret">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          </p>
          <Field label={t('l5.twofactor.code')}>
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <div className="form-actions">
            <button type="button" onClick={() => setSetup(null)}>
              {t('l5.common.cancel')}
            </button>
            <button type="submit" className="btn-primary">
              {t('l5.twofactor.enable')}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p>{t('l5.twofactor.off')}</p>
          <button
            type="button"
            onClick={async () => {
              setError(null);
              try {
                setSetup(await lot5.twofactorSetup(server.id));
              } catch (err) {
                setError(err);
              }
            }}
          >
            {t('l5.twofactor.configure')}
          </button>
        </>
      )}
    </fieldset>
  );
}

function Features({ initial }: { initial: Prefs }) {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const qc = useQueryClient();
  const [p, setP] = useState<Required<Prefs>>({ ...PREF_DEFAULTS, ...initial });
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await lot5.savePrefs(server.id, p);
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['l5', server.id] });
    } catch (err) {
      setError(err);
    }
  };
  const bool = (k: keyof Prefs) => (
    <Field label={t(`l5.settings.prefs.${k}`)}>
      <input
        type="checkbox"
        checked={Boolean(p[k])}
        onChange={(e) => setP({ ...p, [k]: e.target.checked })}
      />
    </Field>
  );
  const num = (k: keyof Prefs, help?: string) => (
    <Field label={t(`l5.settings.prefs.${k}`)} help={help}>
      <input
        type="number"
        min={0}
        className="short-input"
        value={Number(p[k])}
        onChange={(e) => setP({ ...p, [k]: Number(e.target.value) })}
      />
    </Field>
  );
  return (
    <form onSubmit={(e) => void save(e)}>
      {error ? <ErrorMessage error={error} /> : null}
      {saved ? <Message kind="success">{t('l5.settings.saved')}</Message> : null}
      <fieldset className="panel">
        <legend>{t('l5.settings.mainPanel')}</legend>
        {num('MaxRows', t('l5.settings.maxRowsHelp'))}
        {num('LimitChars', t('l5.settings.limitCharsHelp'))}
        {bool('BrowseTransformations')}
        {bool('ShowCharts')}
      </fieldset>
      <fieldset className="panel">
        <legend>{t('l5.settings.navigation')}</legend>
        {bool('NavShowRecent')}
        {bool('NavShowFavorites')}
      </fieldset>
      <fieldset className="panel">
        <legend>{t('l5.settings.sql')}</legend>
        {bool('ConfirmDangerous')}
      </fieldset>
      <div className="form-actions">
        <button type="button" onClick={() => setP({ ...PREF_DEFAULTS })}>
          {t('l5.settings.defaults')}
        </button>
        <button type="submit" className="btn-primary">
          {t('l5.common.save')}
        </button>
      </div>
    </form>
  );
}

function Manage({ prefs }: { prefs: Prefs }) {
  const { t, i18n } = useTranslation();
  const server = useCurrentServer()!;
  const qc = useQueryClient();
  const { mode, skin, setMode, setSkin } = useTheme();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const exportFile = () => {
    const data = { jsmydata: 1, prefs, local: { lang: i18n.language, theme: skin, colorMode: mode } };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `jsmydata-preferences-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const importFile = async (file: File) => {
    setError(null);
    setMsg(null);
    try {
      const data = JSON.parse(await file.text()) as {
        prefs?: Prefs;
        local?: { lang?: string; theme?: ThemeName; colorMode?: ColorMode };
      };
      if (!data || typeof data !== 'object' || (!data.prefs && !data.local))
        throw new Error(t('l5.settings.badFile'));
      if (data.prefs)
        await lot5.savePrefs(server.id, data.prefs as Record<string, string | number | boolean | null>);
      if (data.local?.lang) changeLanguage(data.local.lang);
      if (data.local?.theme && (THEMES as readonly string[]).includes(data.local.theme))
        setSkin(data.local.theme);
      if (data.local?.colorMode) setMode(data.local.colorMode);
      await qc.invalidateQueries({ queryKey: ['l5', server.id] });
      setMsg(t('l5.settings.imported'));
    } catch (err) {
      setError(err);
    }
  };
  const reset = async () => {
    if (!window.confirm(t('l5.settings.confirmReset'))) return;
    await lot5.savePrefs(server.id, {});
    await qc.invalidateQueries({ queryKey: ['l5', server.id] });
    setMsg(t('l5.settings.resetDone'));
  };
  return (
    <>
      {error ? <ErrorMessage error={error} /> : null}
      {msg ? <Message kind="success">{msg}</Message> : null}
      <fieldset className="panel">
        <legend>{t('l5.settings.export')}</legend>
        <p className="help">{t('l5.settings.exportHelp')}</p>
        <button type="button" onClick={exportFile}>
          <Icon name="export" /> {t('l5.settings.download')}
        </button>
      </fieldset>
      <fieldset className="panel">
        <legend>{t('l5.settings.import')}</legend>
        <input
          type="file"
          accept="application/json,.json"
          aria-label={t('l5.settings.import')}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importFile(f);
          }}
        />
      </fieldset>
      <fieldset className="panel">
        <legend>{t('l5.settings.reset')}</legend>
        <button type="button" onClick={() => void reset()}>
          {t('l5.settings.reset')}
        </button>
      </fieldset>
    </>
  );
}
