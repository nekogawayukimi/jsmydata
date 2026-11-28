import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, isAbsolute } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import busboy from 'busboy';
import {
  EXPORT_CHARSETS,
  EXPORT_FORMATS,
  EXPORT_FORMAT_ORDER,
  IMPORT_CHARSETS,
  IMPORT_FORMAT_ORDER,
  IMPORT_FORMATS,
  type ExportRequest,
  type ExportStart,
  type ImportOptions,
} from '@jsmydata/shared';
import { getDialect, type Connection } from '@jsmydata/sql';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import type { Context } from '../context.js';
import { HttpError } from '../errors.js';
import { exportFilename, needsPerDatabaseZip, planExport, runExport } from '../transfer/export.js';
import { runImport } from '../transfer/import.js';
import { Job, JobRegistry } from '../transfer/jobs.js';
import { ExportTooLarge } from '../transfer/sink.js';
import { assertDbAllowed, filterDatabases } from './navigation.js';

const exportSchema = z.object({
  scope: z.enum(['server', 'database', 'table']),
  databases: z.array(z.string().min(1)).optional(),
  db: z.string().min(1).optional(),
  schema: z.string().min(1).optional(),
  tables: z
    .array(z.object({ name: z.string().min(1), structure: z.boolean(), data: z.boolean() }))
    .optional(),
  sql: z.string().min(1).optional(),
  format: z.enum(EXPORT_FORMAT_ORDER as unknown as [string, ...string[]]),
  quick: z.boolean().optional(),
  what: z.enum(['structure', 'data', 'both']).optional(),
  options: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  rows: z.object({ start: z.number().int().min(0), count: z.number().int().min(0) }).optional(),
  output: z
    .object({
      mode: z.enum(['download', 'text', 'server']).optional(),
      filenameTemplate: z.string().max(255).optional(),
      charset: z.enum(EXPORT_CHARSETS as unknown as [string, ...string[]]).optional(),
      compression: z.enum(['none', 'zip', 'gzip']).optional(),
      perTable: z.boolean().optional(),
      skipLargerThanMb: z.number().min(0).optional(),
    })
    .optional(),
  lang: z.enum(['fr', 'en']).optional(),
});

type ExportBody = z.infer<typeof exportSchema>;

const importSchema = z.object({
  scope: z.enum(['server', 'database', 'table']),
  db: z.string().min(1).optional(),
  schema: z.string().min(1).optional(),
  table: z.string().min(1).optional(),
  format: z.enum(IMPORT_FORMAT_ORDER as unknown as [string, ...string[]]),
  charset: z.enum(IMPORT_CHARSETS as unknown as [string, ...string[]]).optional(),
  skip: z.number().int().min(0).optional(),
  disableForeignKeys: z.boolean().optional(),
  serverFile: z.string().min(1).optional(),
  options: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

interface PendingExport {
  sessionId: string;
  serverId: string;
  req: ExportRequest;
  lang: 'fr' | 'en';
  filename: string;
  expires: number;
}

/** Taille maximale d'un export « Afficher en texte ». */
const TEXT_MAX = 16 * 1048576;

const MIME: Record<string, string> = {
  zip: 'application/zip',
  gz: 'application/gzip',
};

export function hostLabel(server: ServerConfig): string {
  return server.verbose ?? server.host ?? server.file ?? server.id ?? 'jsmydata';
}

/** Chemin confiné dans un dossier configuré (SaveDir, UploadDir). */
export function insideDir(dir: string, name: string): string {
  const full = resolve(dir, name);
  const rel = relative(dir, full);
  if (!name || rel.startsWith('..') || isAbsolute(rel))
    throw new HttpError(403, 'OUTSIDE_DIR', 'Chemin hors du dossier autorisé.');
  return full;
}

/** Export (lot 3) : formats, flux, compression ; l'import est dans import.ts. */
export function transferRoutes(ctx: Context) {
  const r = Router();
  const pending = new Map<string, PendingExport>();
  const sweep = () => {
    const now = Date.now();
    for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
  };

  /** Connexion dédiée : un export long ne bloque pas la navigation de l'utilisateur. */
  async function dedicated(req: Request): Promise<{ conn: Connection; server: ServerConfig }> {
    const { server, params } = await ctx.useConnection(req);
    const conn = await getDialect(server.engine).connect(params);
    return { conn, server };
  }

  function checkAccess(server: ServerConfig, body: ExportBody) {
    if (body.db) assertDbAllowed(server, body.db);
    for (const d of body.databases ?? []) assertDbAllowed(server, d);
    if (body.scope === 'table' && !body.tables?.length && !body.sql) {
      throw new HttpError(400, 'TABLE_REQUIRED', 'Table requise.');
    }
  }

  async function withServerDbs(
    conn: Connection,
    server: ServerConfig,
    body: ExportBody,
  ): Promise<ExportRequest> {
    const req = { ...body } as ExportRequest;
    if (body.scope === 'server' && !body.databases?.length) {
      req.databases = filterDatabases(server, await conn.listDatabases())
        .filter((d) => !d.system)
        .map((d) => d.name);
    }
    return req;
  }

  r.get('/srv/:srv/transfer/info', async (req, res) => {
    await ctx.useConnection(req);
    const upload = ctx.config.UploadDir;
    let files: string[] = [];
    if (upload) {
      files = await readdir(upload, { withFileTypes: true })
        .then((list) =>
          list
            .filter((e) => e.isFile() && !e.name.startsWith('.'))
            .map((e) => e.name)
            .sort(),
        )
        .catch(() => []);
    }
    res.json({
      saveDir: Boolean(ctx.config.SaveDir),
      uploadDir: Boolean(upload),
      uploadFiles: files,
      maxUploadMb: ctx.config.UploadMaxSizeMb,
    });
  });

  r.post('/srv/:srv/export', async (req, res) => {
    const body = exportSchema.parse(req.body);
    const lang = body.lang ?? 'fr';
    const { conn, server } = await dedicated(req);
    try {
      checkAccess(server, body);
      const exportReq = await withServerDbs(conn, server, body);
      // Erreurs de sélection (table inconnue, rien à exporter) signalées avant le téléchargement.
      if (!exportReq.sql) await planExport(conn, exportReq);
      const host = hostLabel(server);
      const mode = body.output?.mode ?? 'download';

      if (mode === 'text') {
        const textReq: ExportRequest = {
          ...exportReq,
          output: { ...exportReq.output, compression: 'none', perTable: false, charset: 'utf-8' },
        };
        const chunks: Buffer[] = [];
        let size = 0;
        const dest = new Writable({
          write(chunk: Buffer, _e, cb) {
            size += chunk.length;
            if (size > TEXT_MAX) return cb(new ExportTooLarge(TEXT_MAX));
            chunks.push(chunk);
            cb();
          },
        });
        if (needsPerDatabaseZip(textReq, conn.engine)) {
          throw new HttpError(
            400,
            'TEXT_MULTI_DB',
            'PostgreSQL : un export de plusieurs bases produit une archive, il ne peut pas être affiché en texte.',
          );
        }
        await runExport(conn, textReq, dest, { host, lang }).catch((err: unknown) => {
          if (err instanceof ExportTooLarge) throw new HttpError(413, 'TOO_LARGE', err.message);
          throw err;
        });
        res.json({ text: Buffer.concat(chunks).toString('utf8'), filename: exportFilename(textReq, host) });
        return;
      }

      const filename = exportFilename(exportReq, host, needsPerDatabaseZip(exportReq, conn.engine));
      if (mode === 'server') {
        const dir = ctx.config.SaveDir;
        if (!dir)
          throw new HttpError(403, 'NO_SAVEDIR', 'Aucun dossier d’enregistrement (SaveDir) n’est configuré.');
        await mkdir(dir, { recursive: true });
        const path = insideDir(dir, filename);
        const file = createWriteStream(path);
        await runExport(conn, exportReq, file, { host, lang });
        const s = await stat(path);
        res.json({ path: filename, bytes: s.size });
        return;
      }

      sweep();
      const id = randomBytes(18).toString('base64url');
      pending.set(id, {
        sessionId: req.sessionID,
        serverId: server.id!,
        req: exportReq,
        lang,
        filename,
        expires: Date.now() + 10 * 60_000,
      });
      const out: ExportStart = {
        id,
        filename,
        url: `/api/v1/srv/${encodeURIComponent(server.id!)}/export/${id}`,
      };
      res.json(out);
    } finally {
      await conn.close();
    }
  });

  /** Téléchargement en flux (GET : le navigateur l'enregistre sans passer par la mémoire de la page). */
  r.get('/srv/:srv/export/:id', async (req, res) => {
    sweep();
    const job = pending.get(String(req.params.id));
    if (!job || job.sessionId !== req.sessionID || job.serverId !== req.params.srv) {
      throw new HttpError(404, 'EXPORT_EXPIRED', 'Export expiré ou inconnu : relancez-le.');
    }
    pending.delete(String(req.params.id));
    const { conn, server } = await dedicated(req);
    const ext = job.filename.split('.').pop()!;
    const def = EXPORT_FORMATS[job.req.format];
    res.setHeader('Content-Type', MIME[ext] ?? `${def.mime}; charset=${job.req.output?.charset ?? 'utf-8'}`);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(job.filename)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const pass = new PassThrough();
    pass.pipe(res);
    req.on('close', () => {
      if (!res.writableFinished) pass.destroy();
    });
    try {
      await runExport(conn, job.req, pass, { host: hostLabel(server), lang: job.lang });
    } catch (err) {
      ctx.logger.warn({ err }, 'export interrompu');
      // En-têtes déjà envoyés : le téléchargement est coupé, le navigateur le signale en échec.
      res.destroy(err instanceof Error ? err : undefined);
    } finally {
      await conn.close();
    }
  });

  // ------------------------------------------------------------------ Import

  const jobs = new JobRegistry();
  const tempRoot = () => ctx.config.TempDir ?? tmpdir();

  /** Téléversement en flux vers un fichier temporaire (taille plafonnée), options dans le champ « options ». */
  function receiveUpload(
    req: Request,
  ): Promise<{ options: unknown; path: string; name: string; dir: string }> {
    return new Promise((resolvePromise, reject) => {
      let bb: busboy.Busboy;
      try {
        bb = busboy({
          headers: req.headers,
          limits: { files: 1, fileSize: ctx.config.UploadMaxSizeMb * 1048576, fields: 5 },
        });
      } catch {
        reject(new HttpError(400, 'BAD_UPLOAD', 'Téléversement invalide.'));
        return;
      }
      let options: unknown = null;
      let saving: Promise<{ path: string; name: string; dir: string }> | null = null;
      let tooLarge = false;
      bb.on('field', (name, value) => {
        if (name === 'options') {
          try {
            options = JSON.parse(value);
          } catch {
            reject(new HttpError(400, 'BAD_OPTIONS', 'Options d’import invalides.'));
          }
        }
      });
      bb.on('file', (_field, stream, info) => {
        saving = (async () => {
          const dir = await mkdtemp(join(tempRoot(), 'jsmydata-import-'));
          const name = basename(info.filename || 'import');
          const path = join(dir, 'upload');
          stream.on('limit', () => {
            tooLarge = true;
          });
          await pipeline(stream, createWriteStream(path));
          return { path, name, dir };
        })();
        saving.catch(() => undefined);
      });
      bb.on('error', (err) => reject(err));
      bb.on('close', () => {
        if (!saving) return reject(new HttpError(400, 'NO_FILE', 'Aucun fichier reçu.'));
        saving.then(async (f) => {
          if (tooLarge) {
            await rm(f.dir, { recursive: true, force: true });
            return reject(
              new HttpError(
                413,
                'TOO_LARGE',
                `Fichier trop volumineux (maximum ${ctx.config.UploadMaxSizeMb} Mo).`,
              ),
            );
          }
          resolvePromise({ options, ...f });
        }, reject);
      });
      req.pipe(bb);
    });
  }

  r.post('/srv/:srv/import', async (req, res) => {
    const { server, params } = await ctx.useConnection(req);
    let upload: { options: unknown; path: string; name: string; dir: string } | null = null;
    let file: { path: string; name: string };
    let opts: ImportOptions;
    try {
      if (req.is('multipart/form-data')) {
        upload = await receiveUpload(req);
        opts = importSchema.parse(upload.options) as ImportOptions;
        file = { path: upload.path, name: upload.name };
      } else {
        opts = importSchema.parse(req.body) as ImportOptions;
        if (!opts.serverFile) throw new HttpError(400, 'NO_FILE', 'Aucun fichier indiqué.');
        if (!ctx.config.UploadDir)
          throw new HttpError(403, 'NO_UPLOADDIR', 'Aucun dossier d’import (UploadDir) n’est configuré.');
        file = { path: insideDir(ctx.config.UploadDir, opts.serverFile), name: opts.serverFile };
        await stat(file.path).catch(() => {
          throw new HttpError(404, 'FILE_NOT_FOUND', `Fichier introuvable : ${opts.serverFile}`);
        });
      }
      if (opts.db) assertDbAllowed(server, opts.db);
      if (!IMPORT_FORMATS[opts.format].scopes.includes(opts.scope)) {
        throw new HttpError(400, 'BAD_SCOPE', 'Ce format ne peut pas être importé à ce niveau.');
      }
      if (opts.scope !== 'server' && !opts.db)
        throw new HttpError(400, 'DB_REQUIRED', 'Base de données requise.');
      if (opts.scope === 'table' && !opts.table) throw new HttpError(400, 'TABLE_REQUIRED', 'Table requise.');
    } catch (err) {
      if (upload) await rm(upload.dir, { recursive: true, force: true });
      throw err;
    }
    const dialect = getDialect(server.engine);
    const conn = await dialect.connect(params).catch(async (err: unknown) => {
      if (upload) await rm(upload.dir, { recursive: true, force: true });
      throw err;
    });
    const size = (await stat(file.path)).size;
    const job = new Job(req.sessionID, server.id!, size);
    job.onCancel = async () => {
      const id = conn.backendId(opts.db);
      if (id !== null && server.engine !== 'sqlite') await dialect.cancel(params, id);
    };
    jobs.add(job);
    void runImport({ conn, job, opts, file }).finally(async () => {
      await conn.close().catch(() => undefined);
      if (upload) await rm(upload.dir, { recursive: true, force: true }).catch(() => undefined);
    });
    res.status(202).json(job.status);
  });

  const findJob = (req: Request) => {
    const job = jobs.get(String(req.params.id), req.sessionID, String(req.params.srv));
    if (!job) throw new HttpError(404, 'JOB_NOT_FOUND', 'Tâche inconnue ou expirée.');
    return job;
  };

  r.get('/srv/:srv/jobs/:id', (req, res) => {
    res.json(findJob(req).status);
  });

  /** Progression en temps réel (Server-Sent Events). */
  r.get('/srv/:srv/jobs/:id/events', (req, res) => {
    const job = findJob(req);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (s: unknown) => res.write(`data: ${JSON.stringify(s)}\n\n`);
    send(job.status);
    if (job.status.state !== 'running') {
      res.end();
      return;
    }
    const onUpdate = (s: unknown) => send(s);
    const onDone = () => res.end();
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    job.on('update', onUpdate);
    job.once('done', onDone);
    req.on('close', () => {
      clearInterval(ping);
      job.off('update', onUpdate);
      job.off('done', onDone);
    });
  });

  r.delete('/srv/:srv/jobs/:id', async (req, res) => {
    const job = findJob(req);
    await job.cancel();
    res.json(job.status);
  });

  return r;
}

export function uploadsDir(ctx: Context): string | undefined {
  return ctx.config.UploadDir ? join(ctx.config.UploadDir) : undefined;
}
