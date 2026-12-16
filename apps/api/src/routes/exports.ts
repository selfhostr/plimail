// "Export everything" (specs/api/exports.md). One archive job at a time per user, built in this process and
// kept in memory for a day. The container runs read-only and writes nothing to disk, so the archives stay in
// RAM under a global byte budget: the finished archives plus a full-size reservation for each build under
// way never pass `EXPORTS_MEMORY_BYTES`. A start that would pass it first drops archives already downloaded,
// oldest first, then answers 429. Builds run in `ExportBuilds`, which main.ts closes at shutdown.
import { randomUUID } from 'node:crypto';
import { type ExportScope, exportsRoutes } from '@plimail/contract';
import type { Logger } from '@plimail/core';
import type { z } from 'zod';
import { tooMany } from '../auth/http.ts';
import { buildExport, ExportTooLarge, MAX_ARCHIVE_BYTES } from '../exports/build.ts';
import type { Api, RouteModule } from '../route.ts';
import { byId } from './helpers.ts';

const R = byId(exportsRoutes);

/** How long a finished archive can be downloaded. */
export const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
/** How long a failed job is kept, so the client can read its error. */
const FAILED_TTL_MS = 60 * 60 * 1000;
/** Archives a user may start per hour, and builds running at once on the whole server. */
export const EXPORTS_PER_HOUR = 5;
export const EXPORTS_AT_ONCE = 2;
/** Bytes the finished archives and the builds under way (each counted at the largest archive) may hold. */
export const EXPORTS_MEMORY_BYTES = 256 * 1024 * 1024;
/** How often expired archives are dropped while some are held, besides on each request. */
const SWEEP_MS = 10 * 60 * 1000;

const BUSY = 'The server is busy with other exports. Try again in a moment.';
const FULL = 'The server holds too many export archives right now. Try again later.';
const STOPPING = 'The server is restarting. Try again in a moment.';

type Job = {
  id: string;
  userId: string;
  status: 'queued' | 'running' | 'ready' | 'failed';
  progress: number;
  archive: Buffer | null;
  error: string | null;
  expiresAt: number;
  /** When the archive became ready; the order in which downloaded archives are dropped. */
  readyAt: number;
  downloaded: boolean;
};

const view = (j: Job) => ({
  id: j.id,
  status: j.status,
  progress: j.progress,
  size: j.archive ? j.archive.length : null,
  error: j.error,
});

const live = (j: Job) => j.status === 'queued' || j.status === 'running';

/** The archive builds under way. main.ts closes it before the pool ends: a build reads the database. */
export class ExportBuilds {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly stopper = new AbortController();

  get pendingCount(): number {
    return this.pending.size;
  }

  /** Starts `task` with a signal aborted by `close`; false, and nothing started, once closed. */
  run(log: Logger, task: (signal: AbortSignal) => Promise<unknown>): boolean {
    if (this.stopper.signal.aborted) return false;
    const signal = this.stopper.signal;
    const p = Promise.resolve()
      .then(() => task(signal))
      .catch((err: unknown) => log.error({ err }, 'export build failed'))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
    return true;
  }

  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  /** At shutdown: aborts the builds, refuses new ones, and waits at most `budgetMs`; true when none is left. */
  async close(budgetMs: number): Promise<boolean> {
    this.stopper.abort();
    if (this.pending.size === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, budgetMs));
    });
    const ok = await Promise.race([this.idle().then(() => true as const), late]);
    clearTimeout(timer);
    return ok;
  }
}

export type ExportRouteOptions = {
  /** Default `EXPORTS_MEMORY_BYTES`. */
  memoryBytes?: number;
  /** What a build under way reserves. Default `MAX_ARCHIVE_BYTES`, the largest archive a build may end with. */
  reserveBytes?: number;
};

export function exportRoutes(builds = new ExportBuilds(), opts: ExportRouteOptions = {}): RouteModule {
  const budget = opts.memoryBytes ?? EXPORTS_MEMORY_BYTES;
  const reserve = opts.reserveBytes ?? MAX_ARCHIVE_BYTES;
  return (api: Api) => {
    const { deps } = api;
    const now = () => deps.auth.now();
    const jobs = new Map<string, Job>();

    // A quiet server would hold the last archives until the next request: a timer sweeps too, armed only
    // while jobs are held, so an idle app (and each test app) keeps no timer.
    let sweeper: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      if (sweeper || jobs.size === 0) return;
      sweeper = setTimeout(() => {
        sweeper = null;
        purge();
        arm();
      }, SWEEP_MS);
      sweeper.unref();
    };
    const purge = () => {
      for (const [id, j] of jobs) {
        if (!live(j) && j.expiresAt <= now()) jobs.delete(id);
      }
    };

    /** Bytes held by the jobs of users other than `userId`. */
    const held = (userId: string) => {
      let bytes = 0;
      for (const j of jobs.values()) {
        if (j.userId === userId) continue;
        bytes += live(j) ? reserve : (j.archive?.length ?? 0);
      }
      return bytes;
    };

    /**
     * Makes room for one more build of `userId`, whose own previous archive is about to be replaced:
     * drops downloaded archives of others, oldest first. The wait in ms before room may come, or null.
     */
    const makeRoom = (userId: string): number | null => {
      let bytes = held(userId);
      if (bytes + reserve <= budget) return null;
      const downloaded = [...jobs.values()]
        .filter((j) => j.userId !== userId && j.status === 'ready' && j.downloaded)
        .sort((a, b) => a.readyAt - b.readyAt);
      for (const j of downloaded) {
        jobs.delete(j.id);
        bytes -= j.archive?.length ?? 0;
        if (bytes + reserve <= budget) return null;
      }
      // Still full: a build ends soon, else the oldest archive expires.
      const others = [...jobs.values()].filter((j) => j.userId !== userId);
      if (others.some(live)) return 30_000;
      const expiries = others.filter((j) => j.archive).map((j) => j.expiresAt - now());
      return Math.max(60_000, Math.min(...expiries, EXPORT_TTL_MS));
    };

    async function run(job: Job, scopes: z.infer<typeof ExportScope>[], signal: AbortSignal) {
      await new Promise<void>((r) => setImmediate(r));
      job.status = 'running';
      try {
        const { archive } = await buildExport(deps.db, {
          userId: job.userId,
          scopes,
          now: new Date(now()),
          signal,
          progress: (p) => {
            job.progress = p;
          },
        });
        job.archive = archive;
        job.progress = 100;
        job.status = 'ready';
        job.readyAt = now();
        job.expiresAt = job.readyAt + EXPORT_TTL_MS;
      } catch (err) {
        job.status = 'failed';
        job.error =
          err instanceof ExportTooLarge
            ? err.message
            : signal.aborted
              ? STOPPING
              : 'The export could not be built. Try again later.';
        job.expiresAt = now() + FAILED_TTL_MS;
        if (!(err instanceof ExportTooLarge) && !signal.aborted) deps.log.error({ err }, 'export failed');
      } finally {
        arm();
      }
    }

    api.route(R['exports.start'], async (c, { body }) => {
      purge();
      const userId = c.get('userId');
      const all = [...jobs.values()];
      if (all.some((j) => j.userId === userId && live(j))) {
        return c.json(
          { error: 'An export is already running. Wait for it to finish.', code: 'export_running' },
          409,
        );
      }
      if (all.filter(live).length >= EXPORTS_AT_ONCE) return tooMany(c, 30_000, { error: BUSY });
      // Checked before the hourly limit: a start refused for room does not count against the user.
      const wait = makeRoom(userId);
      if (wait !== null) {
        deps.log.warn({ budget }, 'export refused: the archive memory budget is full');
        return tooMany(c, wait, { error: FULL });
      }
      const limit = deps.auth.limiter.consume(`export:${userId}`, EXPORTS_PER_HOUR, 60 * 60 * 1000);
      if (limit.limited) {
        return tooMany(c, limit.resetMs, { error: 'Too many exports. Try again later.' });
      }
      const job: Job = {
        id: randomUUID(),
        userId,
        status: 'queued',
        progress: 0,
        archive: null,
        error: null,
        expiresAt: now() + EXPORT_TTL_MS,
        readyAt: 0,
        downloaded: false,
      };
      const scopes = [...new Set(body.scopes)];
      if (!builds.run(deps.log, (signal) => run(job, scopes, signal))) {
        return tooMany(c, 30_000, { error: STOPPING });
      }
      // A new archive replaces the user's previous one.
      for (const [id, j] of jobs) if (j.userId === userId) jobs.delete(id);
      jobs.set(job.id, job);
      arm();
      return c.json(view(job), 200);
    });

    const own = (userId: string, id: string): Job | null => {
      purge();
      const j = jobs.get(id);
      return j && j.userId === userId ? j : null;
    };

    api.route(R['exports.get'], (c, { params }) => {
      const job = own(c.get('userId'), params.id);
      return job ? c.json(view(job), 200) : c.json({ error: 'Export not found' }, 404);
    });

    api.route(R['exports.download'], (c, { params }) => {
      const job = own(c.get('userId'), params.id);
      if (!job) return c.json({ error: 'Export not found' }, 404);
      if (job.status !== 'ready' || !job.archive) {
        return c.json({ error: 'The archive is not ready yet', code: 'export_not_ready' }, 409);
      }
      job.downloaded = true;
      const stamp = new Date(job.readyAt).toISOString().slice(0, 10);
      // A view, not a copy: a download does not double the archive in memory.
      const bytes = new Uint8Array(
        job.archive.buffer as ArrayBuffer,
        job.archive.byteOffset,
        job.archive.length,
      );
      return c.body(bytes, 200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename="plimail-export-${stamp}.tar.gz"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
    });
  };
}
