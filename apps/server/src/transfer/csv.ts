/**
 * Lecture CSV au fil de l'eau : séparateur, délimiteur et caractère d'échappement configurables
 * (comme phpMyAdmin), fins de ligne \n, \r\n ou \r, champs multilignes entre délimiteurs.
 */
export interface CsvOptions {
  separator: string;
  enclosure: string;
  escape: string;
  /** 'auto' : \n, \r\n ou \r. */
  terminator: string;
  /** Valeur non délimitée lue comme NULL ('' : aucune). */
  nullAs: string;
}

export type CsvRow = (string | null)[];

const unescape = (s: string) => s.replace(/\\t/g, '\t').replace(/\\n/g, '\n').replace(/\\r/g, '\r');

export class CsvParser {
  private readonly sep: string;
  private readonly encl: string;
  private readonly esc: string;
  private readonly term: string | null;
  private buf = '';
  private row: CsvRow = [];
  private field = '';
  private quoted = false;
  private inQuotes = false;
  private fieldStarted = false;

  constructor(private readonly o: CsvOptions) {
    this.sep = unescape(o.separator || ',');
    this.encl = unescape(o.enclosure);
    this.esc = unescape(o.escape || o.enclosure);
    this.term = !o.terminator || o.terminator.toLowerCase() === 'auto' ? null : unescape(o.terminator);
  }

  private endField() {
    const v = this.field;
    this.row.push(!this.quoted && this.o.nullAs !== '' && v === this.o.nullAs ? null : v);
    this.field = '';
    this.quoted = false;
    this.fieldStarted = false;
  }

  private endRow(out: CsvRow[]) {
    this.endField();
    // Ligne vide : ignorée.
    if (!(this.row.length === 1 && this.row[0] === '')) out.push(this.row);
    this.row = [];
  }

  push(text: string): CsvRow[] {
    return this.parse(text, false);
  }

  end(): CsvRow[] {
    const out = this.parse('', true);
    if (this.fieldStarted || this.field !== '' || this.row.length) this.endRow(out);
    return out;
  }

  private parse(text: string, final: boolean): CsvRow[] {
    const s = this.buf + text;
    this.buf = '';
    const out: CsvRow[] = [];
    const { sep, encl, esc } = this;
    // Nombre de caractères à garder en réserve si un jeton peut être coupé en fin de morceau.
    const reserve = final ? 0 : Math.max(sep.length, encl.length, esc.length, this.term?.length ?? 2);
    let i = 0;
    while (i < s.length) {
      if (!final && s.length - i < reserve) break;
      if (this.inQuotes) {
        if (esc !== encl && s.startsWith(esc, i)) {
          if (i + esc.length >= s.length && !final) break;
          this.field += s.charAt(i + esc.length);
          i += esc.length + 1;
          continue;
        }
        if (s.startsWith(encl, i)) {
          if (esc === encl) {
            if (i + encl.length >= s.length && !final) break;
            if (s.startsWith(encl, i + encl.length)) {
              this.field += encl;
              i += encl.length * 2;
              continue;
            }
          }
          this.inQuotes = false;
          i += encl.length;
          continue;
        }
        this.field += s[i];
        i++;
        continue;
      }
      if (encl && !this.fieldStarted && s.startsWith(encl, i)) {
        this.inQuotes = true;
        this.quoted = true;
        this.fieldStarted = true;
        i += encl.length;
        continue;
      }
      if (s.startsWith(sep, i)) {
        this.endField();
        i += sep.length;
        continue;
      }
      if (this.term) {
        if (s.startsWith(this.term, i)) {
          this.endRow(out);
          i += this.term.length;
          continue;
        }
      } else if (s[i] === '\n' || s[i] === '\r') {
        if (s[i] === '\r' && i + 1 >= s.length && !final) break;
        this.endRow(out);
        i += s[i] === '\r' && s[i + 1] === '\n' ? 2 : 1;
        continue;
      }
      this.field += s[i];
      this.fieldStarted = true;
      i++;
    }
    this.buf = s.slice(i);
    return out;
  }
}
