import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { JobStatus } from '@jsmydata/shared';

/** Tâche d'import en cours ou terminée : état, progression et annulation. */
export class Job extends EventEmitter {
  readonly status: JobStatus;
  cancelled = false;
  /** Annule l'instruction en cours côté SGBD (KILL QUERY, pg_cancel_backend). */
  onCancel: (() => Promise<void>) | null = null;
  private lastEmit = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    readonly sessionId: string,
    readonly serverId: string,
    bytesTotal: number,
  ) {
    super();
    this.setMaxListeners(50);
    this.status = {
      id: randomBytes(12).toString('base64url'),
      kind: 'import',
      state: 'running',
      bytesRead: 0,
      bytesTotal,
      statements: 0,
      rows: 0,
      position: 0,
      startedAt: Date.now(),
      created: [],
      warnings: [],
    };
  }

  /** Signale une progression (au plus 4 fois par seconde). */
  progress(): void {
    const now = Date.now();
    if (now - this.lastEmit >= 250) {
      this.lastEmit = now;
      this.emit('update', this.status);
    } else if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.lastEmit = Date.now();
        this.emit('update', this.status);
      }, 250);
    }
  }

  warn(message: string) {
    if (this.status.warnings.length < 50) this.status.warnings.push(message);
  }

  finish(state: JobStatus['state'], error?: JobStatus['error']) {
    if (this.timer) clearTimeout(this.timer);
    this.status.state = state;
    this.status.finishedAt = Date.now();
    if (error) this.status.error = error;
    this.emit('update', this.status);
    this.emit('done', this.status);
  }

  async cancel() {
    this.cancelled = true;
    await this.onCancel?.().catch(() => undefined);
  }
}

export class JobRegistry {
  private readonly jobs = new Map<string, Job>();

  add(job: Job) {
    this.sweep();
    this.jobs.set(job.status.id, job);
  }

  get(id: string, sessionId: string, serverId: string): Job | undefined {
    const j = this.jobs.get(id);
    return j && j.sessionId === sessionId && j.serverId === serverId ? j : undefined;
  }

  /** Les tâches terminées restent consultables une heure. */
  private sweep() {
    const limit = Date.now() - 3600_000;
    for (const [id, j] of this.jobs)
      if (j.status.finishedAt && j.status.finishedAt < limit) this.jobs.delete(id);
  }
}

export class JobCancelled extends Error {
  constructor() {
    super('Import annulé.');
  }
}
