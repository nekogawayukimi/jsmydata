import { randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Router, type Request } from 'express';
import { parse as parseYaml, stringify as toYaml } from 'yaml';
import { z } from 'zod';
import { configSchema, isLoopback } from '../config.js';
import type { Context } from '../context.js';
import { HttpError } from '../errors.js';

/**
 * Assistant de configuration (équivalent de /setup de phpMyAdmin) : construit le fichier
 * jsmydata.config.json — serveurs, authentification, écoute, apparence, dossiers —,
 * l'affiche, le télécharge ou l'enregistre.
 *
 * Accès : configuration par défaut (écoute locale imposée), ou SetupEnabled: true et requête
 * venant de la machine elle-même. Les mots de passe ne sont jamais renvoyés au navigateur.
 */

const MASK = '********';

export function setupRoutes(ctx: Context): Router {
  const r = Router();

  const allowed = (req: Request) => {
    if (ctx.defaultConfig) return true;
    const ip = (req.ip ?? '').replace(/^::ffff:/, '');
    return ctx.config.SetupEnabled && isLoopback(ip);
  };
  const guard = (req: Request) => {
    if (!allowed(req))
      throw new HttpError(
        403,
        'SETUP_DISABLED',
        'Assistant de configuration désactivé : ajoutez « SetupEnabled: true » et ouvrez-le depuis le serveur lui-même.',
      );
  };

  const targetFile = () => ctx.configFile ?? resolve(process.cwd(), 'jsmydata.config.json');
  const readRaw = (): Record<string, unknown> => {
    const f = ctx.configFile;
    if (!f || !existsSync(f)) return {};
    const text = readFileSync(f, 'utf8');
    return (/\.ya?ml$/i.test(f) ? parseYaml(text) : JSON.parse(text)) as Record<string, unknown>;
  };
  const writable = (f: string) => {
    try {
      accessSync(existsSync(f) ? f : dirname(f), constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };

  /** Masque les secrets ; ils sont repris du fichier actuel si le champ revient masqué. */
  const mask = (raw: Record<string, unknown>) => {
    const out = structuredClone(raw);
    for (const s of (out.Servers as Record<string, unknown>[] | undefined) ?? [])
      if (s.password) s.password = MASK;
    for (const k of ['blowfishSecret', 'SignonSecret']) if (out[k]) out[k] = MASK;
    return out;
  };
  const unmask = (incoming: Record<string, unknown>) => {
    const current = readRaw();
    const out = structuredClone(incoming);
    for (const k of ['blowfishSecret', 'SignonSecret']) if (out[k] === MASK) out[k] = current[k];
    const cur = (current.Servers as Record<string, unknown>[] | undefined) ?? [];
    for (const s of (out.Servers as Record<string, unknown>[] | undefined) ?? []) {
      if (s.password !== MASK) continue;
      const same = cur.find(
        (c) =>
          (s.id && c.id === s.id) ||
          (c.host === s.host && c.port === s.port && c.user === s.user && c.engine === s.engine),
      );
      s.password = same?.password;
    }
    return out;
  };

  const validate = (raw: Record<string, unknown>) => {
    const clean = JSON.parse(
      JSON.stringify(raw, (_k, v) => (v === '' || v === null ? undefined : v)),
    ) as Record<string, unknown>;
    const parsed = configSchema.safeParse(clean);
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => `${i.path.join('.') || '(racine)'} : ${i.message}`);
      throw new HttpError(400, 'CONFIG_INVALID', `Configuration invalide :\n${details.join('\n')}`);
    }
    if (
      !isLoopback(String((clean.listen as { host?: string } | undefined)?.host ?? '127.0.0.1')) &&
      !clean.blowfishSecret
    )
      clean.blowfishSecret = randomBytes(32).toString('hex');
    return clean;
  };

  r.get('/setup', (req, res) => {
    const ok = allowed(req);
    if (!ok) return res.json({ allowed: false });
    const f = targetFile();
    res.json({
      allowed: true,
      file: f,
      exists: existsSync(f),
      writable: writable(f),
      defaultConfig: ctx.defaultConfig,
      config: mask(readRaw()),
      detected: ctx.defaultConfig
        ? ctx.servers.map((s) => ({
            verbose: s.verbose,
            engine: s.engine,
            host: s.host,
            port: s.port,
            socket: s.socket,
          }))
        : [],
    });
  });

  const bodySchema = z.object({
    config: z.record(z.string(), z.unknown()),
    format: z.enum(['json', 'yaml']).default('json'),
  });

  r.post('/setup/preview', (req, res) => {
    guard(req);
    const { config, format } = bodySchema.parse(req.body);
    const clean = validate(unmask(config));
    const text = format === 'yaml' ? toYaml(clean) : JSON.stringify(clean, null, 2) + '\n';
    // L'aperçu affiché masque les mots de passe ; le téléchargement les contient.
    res.json({
      text,
      masked: format === 'yaml' ? toYaml(mask(clean)) : JSON.stringify(mask(clean), null, 2) + '\n',
    });
  });

  r.post('/setup/save', (req, res) => {
    guard(req);
    const { config } = bodySchema.parse(req.body);
    const clean = validate(unmask(config));
    const f = targetFile();
    if (!writable(f))
      throw new HttpError(
        403,
        'NOT_WRITABLE',
        `Impossible d’écrire ${f} : téléchargez le fichier et copiez-le vous-même.`,
      );
    const text = /\.ya?ml$/i.test(f) ? toYaml(clean) : JSON.stringify(clean, null, 2) + '\n';
    if (existsSync(f)) renameSync(f, `${f}.bak`);
    writeFileSync(f, text, { mode: 0o600 });
    res.json({ file: f, saved: true, restartRequired: true });
  });

  return r;
}
