import type { Engine, OptionDef } from '@jsmydata/shared';
import { useTranslation } from 'react-i18next';

export type OptionValues = Record<string, string | number | boolean>;

/** Valeurs par défaut des options d'un format, pour un moteur. */
export function defaultOptions(defs: readonly OptionDef[], engine: Engine): OptionValues {
  const out: OptionValues = {};
  for (const d of defs) if (!d.engines || d.engines.includes(engine)) out[d.key] = d.default;
  return out;
}

/** Libellés des choix : clé « <option>s » de xopt (insertTypes, syntaxes…), sinon la valeur brute. */
const CHOICE_LABELS: Record<string, string> = {
  insertType: 'insertTypes',
  syntax: 'syntaxes',
  edition: 'editions',
  moduleStyle: 'moduleStyles',
  target: 'targets',
};

/** Formulaire généré à partir des options d'un format d'import ou d'export. */
export function OptionsForm({
  defs,
  engine,
  values,
  onChange,
  idPrefix,
}: {
  defs: readonly OptionDef[];
  engine: Engine;
  values: OptionValues;
  onChange: (v: OptionValues) => void;
  idPrefix: string;
}) {
  const { t } = useTranslation();
  const visible = defs.filter(
    (d) => (!d.engines || d.engines.includes(engine)) && (!d.when || values[d.when.key] === d.when.value),
  );
  if (!visible.length) return null;
  const set = (key: string, v: string | number | boolean) => onChange({ ...values, [key]: v });
  return (
    <div className="options-form">
      {visible.map((d) => {
        const id = `${idPrefix}-${d.key}`;
        const label = t(`xopt.${d.key}`);
        if (d.type === 'bool') {
          return (
            <label key={d.key} className="inline-check option-line" htmlFor={id}>
              <input
                id={id}
                type="checkbox"
                checked={Boolean(values[d.key])}
                onChange={(e) => set(d.key, e.target.checked)}
              />{' '}
              {label}
            </label>
          );
        }
        return (
          <div key={d.key} className="form-row option-line">
            <label htmlFor={id}>{label}</label>
            {d.type === 'select' ? (
              <select
                id={id}
                value={String(values[d.key] ?? d.default)}
                onChange={(e) => set(d.key, e.target.value)}
              >
                {d.choices!.map((c) => (
                  <option key={c} value={c}>
                    {CHOICE_LABELS[d.key] ? t(`xopt.${CHOICE_LABELS[d.key]}.${c}`) : c}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={id}
                type={d.type === 'number' ? 'number' : 'text'}
                className={d.type === 'text' ? 'short-input' : undefined}
                value={String(values[d.key] ?? d.default)}
                onChange={(e) => set(d.key, d.type === 'number' ? Number(e.target.value) : e.target.value)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
