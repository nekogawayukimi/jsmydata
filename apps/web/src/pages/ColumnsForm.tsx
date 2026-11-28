import {
  columnInfoToDef,
  type ColumnPosition,
  type CreateTableRequest,
  type IndexKind,
} from '@jsmydata/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { ddl } from '../api';
import { ColumnsEditor, emptyColumn, type EditableColumn } from '../components/ColumnsEditor';
import { DdlFeedback, useDdl } from '../components/Ddl';
import { ErrorMessage, Loading, Message } from '../components/Message';
import { paths } from '../routes';
import { useCurrentServer } from '../session';

function useCollations(srv: string, enabled: boolean) {
  return useQuery({
    queryKey: ['nav', srv, 'collations'],
    queryFn: () => ddl.collations(srv),
    enabled,
    staleTime: 600_000,
  });
}

/** Regroupe les index déclarés ligne par ligne : une clé primaire composite, un index par colonne sinon. */
function indexesOf(rows: EditableColumn[]): CreateTableRequest['indexes'] {
  const pk = rows.filter((r) => r.index === 'PRIMARY').map((r) => r.def.name);
  const others = rows
    .filter((r) => r.index && r.index !== 'PRIMARY')
    .map((r) => ({ kind: r.index as IndexKind, columns: [r.def.name] }));
  return [...(pk.length ? [{ kind: 'PRIMARY' as const, columns: pk }] : []), ...others];
}

/** « Créer une table » : nom, colonnes, options de table. */
export function CreateTable() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const navigate = useNavigate();
  const { db } = useParams() as { db: string };
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? undefined;
  const engine = server.engine;
  const collations = useCollations(server.id, engine !== 'sqlite');
  const [name, setName] = useState(search.get('name') ?? '');
  const [rows, setRows] = useState<EditableColumn[]>(() =>
    Array.from({ length: Math.min(100, Math.max(1, Number(search.get('n') ?? 4) || 4)) }, () =>
      emptyColumn(engine),
    ),
  );
  const [comment, setComment] = useState('');
  const [collation, setCollation] = useState('');
  const [engineName, setEngineName] = useState(engine === 'mysql' ? 'InnoDB' : '');
  const [strict, setStrict] = useState(false);
  const [withoutRowid, setWithoutRowid] = useState(false);
  const [more, setMore] = useState(1);
  const d = useDdl();

  const call = (preview: boolean) =>
    ddl.createTable(server.id, db, schema, {
      name,
      columns: rows.filter((r) => r.def.name.trim()).map((r) => r.def),
      indexes: indexesOf(rows.filter((r) => r.def.name.trim())),
      comment: comment || undefined,
      collation: collation || undefined,
      engine: engineName || undefined,
      strict: strict || undefined,
      withoutRowid: withoutRowid || undefined,
      preview,
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void d.run(call, { onDone: () => navigate(paths.table(server.id, db, name, 'structure', schema)) });
  };

  return (
    <form onSubmit={submit}>
      <h2>{t('colform.titleCreate', { name: name || '…' })}</h2>
      <DdlFeedback ddl={d} />
      <div className="form-row">
        <label htmlFor="ct-name">{t('dbstruct.tableName')}</label>
        <input id="ct-name" value={name} onChange={(e) => setName(e.target.value)} required />
        <span>
          <button
            type="button"
            onClick={() => setRows([...rows, ...Array.from({ length: more }, () => emptyColumn(engine))])}
          >
            {t('colform.addColumns', { count: more })}
          </button>{' '}
          <input
            type="number"
            min={1}
            max={50}
            value={more}
            aria-label={t('dbstruct.columns')}
            onChange={(e) => setMore(Math.max(1, Number(e.target.value) || 1))}
            style={{ width: 60 }}
          />
        </span>
      </div>
      {collations.error ? <ErrorMessage error={collations.error} /> : null}
      <ColumnsEditor
        engine={engine}
        rows={rows}
        onChange={setRows}
        collations={collations.data ?? []}
        withIndex
      />
      <fieldset className="panel">
        {engine !== 'sqlite' ? (
          <div className="form-row">
            <label htmlFor="ct-comment">{t('colform.tableComment')}</label>
            <input id="ct-comment" size={40} value={comment} onChange={(e) => setComment(e.target.value)} />
          </div>
        ) : null}
        {engine === 'mysql' ? (
          <>
            <div className="form-row">
              <label htmlFor="ct-coll">{t('dbs.collation')}</label>
              <select id="ct-coll" value={collation} onChange={(e) => setCollation(e.target.value)}>
                <option value="" />
                {(collations.data ?? []).map((c) => (
                  <option key={c.collation}>{c.collation}</option>
                ))}
              </select>
            </div>
            <div className="form-row">
              <label htmlFor="ct-engine">{t('colform.engine')}</label>
              <select id="ct-engine" value={engineName} onChange={(e) => setEngineName(e.target.value)}>
                {['InnoDB', 'MyISAM', 'Aria', 'MEMORY', 'ARCHIVE', 'CSV'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </div>
          </>
        ) : null}
        {engine === 'sqlite' ? (
          <div className="form-row">
            <label className="inline-check">
              <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />{' '}
              {t('colform.strict')}
            </label>
            <label className="inline-check">
              <input
                type="checkbox"
                checked={withoutRowid}
                onChange={(e) => setWithoutRowid(e.target.checked)}
              />{' '}
              {t('colform.withoutRowid')}
            </label>
          </div>
        ) : null}
      </fieldset>
      <div className="form-actions">
        <button
          type="button"
          disabled={d.busy || !name}
          onClick={() =>
            void d.showPreview(call, {
              onDone: () => navigate(paths.table(server.id, db, name, 'structure', schema)),
            })
          }
        >
          {t('ddl.preview')}
        </button>{' '}
        <button type="submit" className="btn-primary" disabled={d.busy || !name}>
          {t('ddl.save')}
        </button>
      </div>
    </form>
  );
}

/** Ajouter ou modifier des colonnes d'une table (?mode=add&n=2&pos=after:col | ?mode=edit&cols=a,b). */
export function TableColumns() {
  const { t } = useTranslation();
  const server = useCurrentServer()!;
  const navigate = useNavigate();
  const { db, table } = useParams() as { db: string; table: string };
  const [search] = useSearchParams();
  const schema = search.get('schema') ?? undefined;
  const mode = search.get('mode') === 'edit' ? 'edit' : 'add';
  const engine = server.engine;
  const collations = useCollations(server.id, engine !== 'sqlite');
  const structure = useQuery({
    queryKey: ['structure', server.id, db, schema ?? '', table],
    queryFn: () => ddl.structure(server.id, db, table, schema),
  });

  if (structure.isLoading) return <Loading />;
  if (structure.error) return <ErrorMessage error={structure.error} />;
  const cols = structure.data!.columns;
  let initial: EditableColumn[];
  if (mode === 'edit') {
    const wanted = (search.get('cols') ?? '').split(',').filter(Boolean);
    initial = cols
      .filter((c) => wanted.includes(c.name))
      .map((c) => ({ def: columnInfoToDef(engine, c), oldName: c.name }));
    if (!initial.length) return <Message kind="error">{t('insert.notFound')}</Message>;
  } else {
    initial = Array.from({ length: Math.min(50, Math.max(1, Number(search.get('n') ?? 1) || 1)) }, () =>
      emptyColumn(engine),
    );
  }
  const pos = search.get('pos') ?? 'end';
  const position: ColumnPosition =
    pos === 'first' ? { first: true } : pos.startsWith('after:') ? { after: pos.slice(6) } : null;

  return (
    <ColumnsFormInner
      key={`${mode}-${search.toString()}`}
      srv={server.id}
      engine={engine}
      db={db}
      table={table}
      schema={schema}
      mode={mode}
      initial={initial}
      position={position}
      collations={collations.data ?? []}
      onDone={() => navigate(paths.table(server.id, db, table, 'structure', schema))}
      title={
        mode === 'edit' ? t('colform.titleEdit', { name: table }) : t('colform.titleAdd', { name: table })
      }
    />
  );
}

function ColumnsFormInner(props: {
  srv: string;
  engine: 'mysql' | 'postgres' | 'sqlite';
  db: string;
  table: string;
  schema?: string;
  mode: 'add' | 'edit';
  initial: EditableColumn[];
  position: ColumnPosition;
  collations: { collation: string }[];
  onDone: () => void;
  title: string;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState(props.initial);
  const d = useDdl();
  const { srv, db, table, schema } = props;

  const call = async (preview: boolean) => {
    if (props.mode === 'edit') {
      return ddl.changeColumns(
        srv,
        db,
        table,
        schema,
        rows.map((r) => ({ oldName: r.oldName!, def: r.def })),
        preview,
      );
    }
    const res = await ddl.addColumns(
      srv,
      db,
      table,
      schema,
      rows.map((r) => r.def),
      props.position,
      preview,
    );
    // Index demandés dans le formulaire : créés après l'ajout des colonnes.
    const pk = rows.filter((r) => r.index === 'PRIMARY').map((r) => ({ name: r.def.name }));
    const extra = [
      ...(pk.length ? [{ kind: 'PRIMARY' as IndexKind, columns: pk }] : []),
      ...rows
        .filter((r) => r.index && r.index !== 'PRIMARY')
        .map((r) => ({ kind: r.index as IndexKind, columns: [{ name: r.def.name }] })),
    ];
    for (const idx of extra) {
      if (preview) res.sql.push(`-- puis : ${idx.kind} (${idx.columns.map((c) => c.name).join(', ')})`);
      else res.sql.push(...(await ddl.createIndex(srv, db, table, schema, idx)).sql);
    }
    return res;
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void d.run(call, { onDone: props.onDone });
      }}
    >
      <h2>{props.title}</h2>
      <DdlFeedback ddl={d} />
      {props.engine === 'sqlite' && props.mode === 'edit' ? (
        <Message kind="notice">{t('ddl.rebuild')}</Message>
      ) : null}
      <ColumnsEditor
        engine={props.engine}
        rows={rows}
        onChange={setRows}
        collations={props.collations as never}
        withIndex={props.mode === 'add'}
      />
      <div className="form-actions">
        <button
          type="button"
          disabled={d.busy}
          onClick={() => void d.showPreview(call, { onDone: props.onDone })}
        >
          {t('ddl.preview')}
        </button>{' '}
        <button type="submit" className="btn-primary" disabled={d.busy}>
          {t('ddl.save')}
        </button>
      </div>
    </form>
  );
}
