import { describe, expect, it } from 'vitest';
import { CsvParser, type CsvOptions } from '../src/transfer/csv.js';
import { parseMediaWiki, TypeDetector } from '../src/transfer/import.js';

const parse = (text: string, o: Partial<CsvOptions> = {}, size = 0) => {
  const p = new CsvParser({
    separator: ',',
    enclosure: '"',
    escape: '"',
    terminator: 'auto',
    nullAs: '',
    ...o,
  });
  const rows = [];
  if (!size) rows.push(...p.push(text));
  else for (let i = 0; i < text.length; i += size) rows.push(...p.push(text.slice(i, i + size)));
  rows.push(...p.end());
  return rows;
};

describe('lecture CSV', () => {
  const text = 'a,"b,1","c ""q"""\r\n"multi\nligne",,NULL\n\nx,y';
  it('délimiteurs, guillemets doublés, fins de ligne mixtes, lignes vides', () => {
    expect(parse(text)).toEqual([
      ['a', 'b,1', 'c "q"'],
      ['multi\nligne', '', 'NULL'],
      ['x', 'y'],
    ]);
  });
  it('résultat identique quel que soit le découpage', () => {
    for (const size of [1, 2, 3, 5]) expect(parse(text, {}, size), String(size)).toEqual(parse(text));
  });
  it('NULL non délimité, échappement par barre oblique, séparateur multi-caractères', () => {
    expect(parse('NULL,"NULL"\n', { nullAs: 'NULL' })).toEqual([[null, 'NULL']]);
    expect(parse('"a\\"b"|"c"\n', { escape: '\\', separator: '|' })).toEqual([['a"b', 'c']]);
    expect(parse('a::b::c\n', { separator: '::', enclosure: '' }, 1)).toEqual([['a', 'b', 'c']]);
  });
});

describe('détection des types', () => {
  it('entiers, grands entiers, décimaux, textes', () => {
    const d = new TypeDetector();
    for (const r of [
      ['1', '3000000000', '1.5', 'abc', ''],
      ['-20', '1', '12.25', 'é', ''],
    ])
      d.add(r);
    expect(d.types('mysql', 5)).toEqual(['INT', 'BIGINT', 'DECIMAL(4,2)', 'VARCHAR(3)', 'VARCHAR(10)']);
    expect(d.types('postgres', 5)).toEqual([
      'integer',
      'bigint',
      'numeric(4,2)',
      'varchar(3)',
      'varchar(10)',
    ]);
    expect(d.types('sqlite', 5)).toEqual(['INTEGER', 'INTEGER', 'NUMERIC', 'TEXT', 'TEXT']);
  });
});

describe('MediaWiki', () => {
  it('légende, en-têtes et cellules', () => {
    const t = parseMediaWiki(
      "{| class=\"wikitable\"\n|+'''villes'''\n|- style=\"x\"\n! nom !! pop\n|-\n| Paris || 2100000\n|-\n| Lyon<br />Rhône || 520000\n|}",
    );
    expect(t).toEqual([
      {
        name: 'villes',
        header: ['nom', 'pop'],
        rows: [
          ['Paris', '2100000'],
          ['Lyon\nRhône', '520000'],
        ],
      },
    ]);
  });
});
