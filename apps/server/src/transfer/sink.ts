import { once } from 'node:events';
import { Writable } from 'node:stream';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import iconv from 'iconv-lite';

/**
 * Sortie d'un export : chaînes (encodées dans le jeu de caractères choisi) ou octets (formats
 * binaires), écrites avec contre-pression pour ne jamais accumuler l'export en mémoire.
 */
export interface Sink {
  write(chunk: string | Uint8Array): Promise<void>;
  end(): Promise<void>;
}

export type Encoder = (s: string) => Uint8Array;

export function encoderFor(charset: string | undefined): Encoder {
  const cs = (charset ?? 'utf-8').toLowerCase();
  if (cs === 'utf-8' || cs === 'utf8') return (s) => Buffer.from(s, 'utf8');
  if (!iconv.encodingExists(cs)) throw new Error(`Jeu de caractères inconnu : ${charset}`);
  return (s) => iconv.encode(s, cs);
}

async function drain(w: Writable): Promise<void> {
  if (w.writableNeedDrain) await once(w, 'drain');
}

/** Sortie vers un flux Node (réponse HTTP, gzip, fichier). */
export function streamSink(w: Writable, encode: Encoder, endStream = true): Sink {
  return {
    async write(chunk) {
      if (w.destroyed) throw new ExportAborted();
      const data = typeof chunk === 'string' ? encode(chunk) : chunk;
      if (data.length === 0) return;
      w.write(data);
      await drain(w);
    },
    async end() {
      if (!endStream) return;
      w.end();
      if (!w.writableFinished) await once(w, 'finish');
    },
  };
}

/** Sortie tamponnée : texte affiché dans la page (« Afficher en texte »), avec plafond. */
export class BufferSink implements Sink {
  readonly parts: Uint8Array[] = [];
  size = 0;
  constructor(
    private readonly encode: Encoder,
    private readonly max = Infinity,
  ) {}
  async write(chunk: string | Uint8Array) {
    const data = typeof chunk === 'string' ? this.encode(chunk) : chunk;
    this.size += data.length;
    if (this.size > this.max) throw new ExportTooLarge(this.max);
    this.parts.push(data);
  }
  async end() {}
  toBuffer(): Buffer {
    return Buffer.concat(this.parts);
  }
}

export class ExportAborted extends Error {
  constructor() {
    super('Export interrompu par le client.');
  }
}

export class ExportTooLarge extends Error {
  constructor(readonly max: number) {
    super(
      `Résultat trop volumineux pour être affiché (plus de ${Math.round(max / 1048576)} Mo) : enregistrez-le dans un fichier.`,
    );
  }
}

/**
 * Archive zip écrite au fil de l'eau (fflate). Chaque entrée est une sortie ; les entrées sont
 * écrites l'une après l'autre (fflate les met en série).
 */
export class ZipArchive {
  private readonly zip: Zip;
  private failure: Error | null = null;
  private done: Promise<void>;

  constructor(private readonly dest: Writable) {
    let resolveDone!: () => void;
    let rejectDone!: (e: Error) => void;
    this.done = new Promise((res, rej) => {
      resolveDone = res;
      rejectDone = rej;
    });
    this.done.catch(() => undefined);
    this.zip = new Zip((err, data, final) => {
      if (err) {
        this.failure = err;
        rejectDone(err);
        return;
      }
      if (!dest.destroyed) dest.write(data);
      if (final) resolveDone();
    });
  }

  /** Entrée de l'archive ; `store` : sans compression (mimetype des documents OpenDocument). */
  entry(name: string, encode: Encoder, store = false): Sink {
    const file = store ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
    this.zip.add(file);
    const dest = this.dest;
    return {
      write: async (chunk) => {
        if (this.failure) throw this.failure;
        if (dest.destroyed) throw new ExportAborted();
        const data = typeof chunk === 'string' ? encode(chunk) : chunk;
        if (data.length === 0) return;
        file.push(data);
        await drain(dest);
      },
      end: async () => {
        file.push(new Uint8Array(0), true);
        await drain(dest);
      },
    };
  }

  async finish(endDest = true): Promise<void> {
    this.zip.end();
    await this.done;
    if (endDest) {
      this.dest.end();
      if (!this.dest.writableFinished) await once(this.dest, 'finish');
    }
  }
}

/** Flux Node qui écrit dans une sortie (pour imbriquer un zip dans un zip, ou pdfkit). */
export function sinkWritable(sink: Sink): Writable {
  return new Writable({
    write(chunk: Buffer, _enc, cb) {
      sink.write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)).then(() => cb(), cb);
    },
  });
}
