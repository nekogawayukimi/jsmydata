import {
  COLUMN_TYPES,
  type CollationInfo,
  type ColumnDef,
  type DefaultKind,
  type Engine,
  type IndexKind,
} from '@jsmydata/shared';
import { useTranslation } from 'react-i18next';

export interface EditableColumn {
  def: ColumnDef;
  /** Index déclaré dans le formulaire (création / ajout). */
  index?: IndexKind | '';
  /** Nom d'origine (modification) : sert de référence pour l'ALTER. */
  oldName?: string;
}

export const emptyColumn = (engine: Engine): EditableColumn => ({
  def: {
    name: '',
    type: engine === 'mysql' ? 'INT' : engine === 'postgres' ? 'integer' : 'INTEGER',
    nullable: false,
    default: { kind: 'none' },
  },
  index: '',
});

const TEXTUAL = /char|text|enum|set|clob/i;

/**
 * Grille de définition des colonnes, comme le formulaire de phpMyAdmin :
 * une ligne par colonne, attributs propres à chaque moteur.
 */
export function ColumnsEditor(props: {
  engine: Engine;
  rows: EditableColumn[];
  onChange: (rows: EditableColumn[]) => void;
  collations: CollationInfo[];
  /** Colonne « Index » : création de table ou ajout de colonnes. */
  withIndex: boolean;
}) {
  const { t } = useTranslation();
  const { engine, rows } = props;
  const set = (i: number, patch: Partial<ColumnDef>, extra: Partial<EditableColumn> = {}) =>
    props.onChange(rows.map((r, j) => (j === i ? { ...r, ...extra, def: { ...r.def, ...patch } } : r)));
  const groups = COLUMN_TYPES[engine];
  const known = new Set(groups.flatMap((g) => g.types.map((x) => x.toUpperCase())));
  const indexKinds: IndexKind[] =
    engine === 'mysql'
      ? ['PRIMARY', 'UNIQUE', 'INDEX', 'FULLTEXT', 'SPATIAL']
      : ['PRIMARY', 'UNIQUE', 'INDEX'];

  return (
    <div className="grid-scroll">
      <table className="data columns-editor">
        <thead>
          <tr>
            <th>{t('colform.name')}</th>
            <th>{t('colform.type')}</th>
            <th title={t('colform.lengthHelp')}>{t('colform.length')}</th>
            <th>{t('colform.default')}</th>
            {engine !== 'sqlite' ? <th>{t('colform.collation')}</th> : null}
            {engine === 'mysql' ? <th>{t('colform.attributes')}</th> : null}
            <th>{t('colform.null')}</th>
            {props.withIndex ? <th>{t('colform.index')}</th> : null}
            <th>{engine === 'postgres' ? t('colform.identity') : t('colform.ai')}</th>
            {engine !== 'sqlite' ? <th>{t('colform.comment')}</th> : null}
            <th>{t('colform.virtuality')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const c = r.def;
            const attr = c.onUpdateCurrentTimestamp
              ? 'onupdate'
              : c.zerofill
                ? 'zerofill'
                : c.unsigned
                  ? 'unsigned'
                  : c.binary
                    ? 'binary'
                    : 'none';
            const virt = c.generated ? (c.generated.stored ? 'stored' : 'virtual') : 'none';
            return (
              <tr key={i}>
                <td>
                  <input
                    aria-label={`${t('colform.name')} ${i + 1}`}
                    value={c.name}
                    size={16}
                    onChange={(e) => set(i, { name: e.target.value })}
                    required
                  />
                </td>
                <td>
                  <select
                    aria-label={`${t('colform.type')} ${i + 1}`}
                    value={c.type}
                    onChange={(e) => set(i, { type: e.target.value })}
                  >
                    {!known.has(c.type.toUpperCase()) ? <option value={c.type}>{c.type}</option> : null}
                    {groups.map((g) => (
                      <optgroup key={g.group} label={g.group}>
                        {g.types.map((ty) => (
                          <option key={ty} value={ty}>
                            {ty}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    aria-label={`${t('colform.length')} ${i + 1}`}
                    value={c.length ?? ''}
                    size={8}
                    onChange={(e) => set(i, { length: e.target.value || undefined })}
                  />
                </td>
                <td>
                  <select
                    aria-label={`${t('colform.default')} ${i + 1}`}
                    value={c.default.kind}
                    disabled={Boolean(c.generated)}
                    onChange={(e) =>
                      set(i, { default: { kind: e.target.value as DefaultKind, value: c.default.value } })
                    }
                  >
                    {(['none', 'value', 'null', 'current_timestamp', 'expression'] as DefaultKind[]).map(
                      (k) => (
                        <option key={k} value={k}>
                          {t(`colform.defaults.${k}`)}
                        </option>
                      ),
                    )}
                  </select>
                  {c.default.kind === 'value' || c.default.kind === 'expression' ? (
                    <input
                      aria-label={`${t('colform.default')} ${i + 1} (valeur)`}
                      value={c.default.value ?? ''}
                      size={12}
                      onChange={(e) => set(i, { default: { kind: c.default.kind, value: e.target.value } })}
                    />
                  ) : null}
                </td>
                {engine !== 'sqlite' ? (
                  <td>
                    <select
                      aria-label={`${t('colform.collation')} ${i + 1}`}
                      value={c.collation ?? ''}
                      disabled={!TEXTUAL.test(c.type)}
                      onChange={(e) => set(i, { collation: e.target.value || undefined })}
                    >
                      <option value="" />
                      {props.collations.map((co) => (
                        <option key={co.collation} value={co.collation}>
                          {co.collation}
                        </option>
                      ))}
                    </select>
                  </td>
                ) : null}
                {engine === 'mysql' ? (
                  <td>
                    <select
                      aria-label={`${t('colform.attributes')} ${i + 1}`}
                      value={attr}
                      onChange={(e) => {
                        const v = e.target.value;
                        set(i, {
                          unsigned: v === 'unsigned' || v === 'zerofill',
                          zerofill: v === 'zerofill',
                          binary: v === 'binary',
                          onUpdateCurrentTimestamp: v === 'onupdate',
                        });
                      }}
                    >
                      {(['none', 'binary', 'unsigned', 'zerofill', 'onupdate'] as const).map((a) => (
                        <option key={a} value={a}>
                          {t(`colform.attrs.${a}`)}
                        </option>
                      ))}
                    </select>
                  </td>
                ) : null}
                <td className="center">
                  <input
                    type="checkbox"
                    aria-label={`${t('colform.null')} ${i + 1}`}
                    checked={c.nullable}
                    onChange={(e) => set(i, { nullable: e.target.checked })}
                  />
                </td>
                {props.withIndex ? (
                  <td>
                    <select
                      aria-label={`${t('colform.index')} ${i + 1}`}
                      value={r.index ?? ''}
                      onChange={(e) => set(i, {}, { index: e.target.value as IndexKind | '' })}
                    >
                      <option value="">---</option>
                      {indexKinds.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </td>
                ) : null}
                <td className="center">
                  {engine === 'postgres' ? (
                    <select
                      aria-label={`${t('colform.identity')} ${i + 1}`}
                      value={c.identity ?? (c.autoIncrement ? 'by default' : 'none')}
                      onChange={(e) => {
                        const v = e.target.value;
                        set(i, {
                          identity: v === 'none' ? null : (v as 'always' | 'by default'),
                          autoIncrement: v !== 'none',
                        });
                      }}
                    >
                      {(['none', 'by default', 'always'] as const).map((k) => (
                        <option key={k} value={k}>
                          {t(`colform.identities.${k}`)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="checkbox"
                      aria-label={`${t('colform.ai')} ${i + 1}`}
                      checked={Boolean(c.autoIncrement)}
                      onChange={(e) =>
                        set(
                          i,
                          { autoIncrement: e.target.checked },
                          e.target.checked && props.withIndex && !r.index ? { index: 'PRIMARY' } : {},
                        )
                      }
                    />
                  )}
                </td>
                {engine !== 'sqlite' ? (
                  <td>
                    <input
                      aria-label={`${t('colform.comment')} ${i + 1}`}
                      value={c.comment ?? ''}
                      size={14}
                      onChange={(e) => set(i, { comment: e.target.value || undefined })}
                    />
                  </td>
                ) : null}
                <td>
                  <select
                    aria-label={`${t('colform.virtuality')} ${i + 1}`}
                    value={virt}
                    onChange={(e) => {
                      const v = e.target.value;
                      set(i, {
                        generated:
                          v === 'none'
                            ? null
                            : {
                                expression: c.generated?.expression ?? '',
                                stored: v === 'stored' || engine === 'postgres',
                              },
                      });
                    }}
                  >
                    {(engine === 'postgres'
                      ? (['none', 'stored'] as const)
                      : (['none', 'virtual', 'stored'] as const)
                    ).map((k) => (
                      <option key={k} value={k}>
                        {t(`colform.virtualities.${k}`)}
                      </option>
                    ))}
                  </select>
                  {c.generated ? (
                    <input
                      aria-label={`${t('colform.expression')} ${i + 1}`}
                      placeholder={t('colform.expression')}
                      value={c.generated.expression}
                      size={14}
                      onChange={(e) => set(i, { generated: { ...c.generated!, expression: e.target.value } })}
                    />
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
