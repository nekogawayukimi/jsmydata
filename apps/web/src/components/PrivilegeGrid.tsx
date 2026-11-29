import { useTranslation } from 'react-i18next';

/** Cases à cocher de privilèges par groupe (Données, Structure, Administration), avec « Tout cocher ». */
export function PrivilegeGrid({
  groups,
  value,
  onChange,
  idPrefix,
}: {
  groups: { key: string; label: string; privileges: string[] }[];
  value: string[];
  onChange: (v: string[]) => void;
  idPrefix: string;
}) {
  const { t } = useTranslation();
  const all = groups.flatMap((g) => g.privileges);
  const toggle = (p: string, on: boolean) =>
    onChange(on ? [...new Set([...value, p])] : value.filter((x) => x !== p));
  return (
    <div className="priv-grid">
      <label className="inline-check priv-all">
        <input
          type="checkbox"
          checked={all.length > 0 && all.every((p) => value.includes(p))}
          onChange={(e) =>
            onChange(
              e.target.checked ? [...new Set([...value, ...all])] : value.filter((p) => !all.includes(p)),
            )
          }
        />{' '}
        {t('adm.priv.checkAll')}
      </label>
      <div className="priv-groups">
        {groups
          .filter((g) => g.privileges.length)
          .map((g) => (
            <fieldset key={g.key} className="priv-group">
              <legend>
                <label className="inline-check">
                  <input
                    type="checkbox"
                    aria-label={`${g.label} : ${t('adm.priv.checkAll')}`}
                    checked={g.privileges.every((p) => value.includes(p))}
                    onChange={(e) =>
                      onChange(
                        e.target.checked
                          ? [...new Set([...value, ...g.privileges])]
                          : value.filter((p) => !g.privileges.includes(p)),
                      )
                    }
                  />{' '}
                  {g.label}
                </label>
              </legend>
              {g.privileges.map((p) => (
                <label
                  key={p}
                  className="inline-check option-line"
                  htmlFor={`${idPrefix}-${p}`}
                  title={t(`adm.privDesc.${p.replace(/ /g, '_')}`, { defaultValue: '' })}
                >
                  <input
                    id={`${idPrefix}-${p}`}
                    type="checkbox"
                    checked={value.includes(p)}
                    onChange={(e) => toggle(p, e.target.checked)}
                  />{' '}
                  <code>{p}</code>
                </label>
              ))}
            </fieldset>
          ))}
      </div>
    </div>
  );
}

/** Résumé des privilèges (« ALL PRIVILEGES », « USAGE » ou liste). */
export function privSummary(privs: string[], all: string[]): string {
  const p = privs.filter((x) => x !== 'GRANT');
  if (!p.length) return 'USAGE';
  if (all.length && all.every((x) => p.includes(x))) return 'ALL PRIVILEGES';
  return p.join(', ');
}

/** Générateur de mot de passe (phpMyAdmin : bouton « Générer »). */
export function generatePassword(length = 16): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_!@#%*+=';
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => chars[b % chars.length]).join('');
}

/** Force d'un mot de passe : 0 (très faible) à 4 (fort). */
export function passwordStrength(pw: string): number {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
  return Math.min(4, score);
}

export function PasswordFields({
  value,
  onChange,
  idPrefix,
}: {
  value: string;
  onChange: (v: string) => void;
  idPrefix: string;
}) {
  const { t } = useTranslation();
  const strength = passwordStrength(value);
  return (
    <>
      <label htmlFor={`${idPrefix}-pw`}>{t('adm.password')}</label>
      <span className="form-row">
        <input
          id={`${idPrefix}-pw`}
          type="text"
          autoComplete="new-password"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" onClick={() => onChange(generatePassword())}>
          {t('adm.priv.generate')}
        </button>
        <meter
          min={0}
          max={4}
          low={2}
          high={3}
          optimum={4}
          value={strength}
          aria-label={t('adm.priv.strength')}
        />
        <span className="help">{t(`adm.priv.strengths.${strength}`)}</span>
      </span>
    </>
  );
}
