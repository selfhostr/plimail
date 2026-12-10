// "Export everything" (specs/api/exports.md). One archive job at a time per user, built in this process and
// kept in memory for a day: at most one archive per user, each bounded (exports/build.ts), so the memory
// held is bounded by the number of users who asked in the last 24 hours.
import { randomUUID } from 'node:crypto';
import { type ExportScope, exportsRoutes } from '@plimail/contract';
import type { z } from 'zod';
import { tooMany } from '../auth/http.ts';
import { buildExport, ExportTooLarge } from '../exports/build.ts';
import type { Api, RouteModule } from '../route.ts';
import { byId } from './helpers.ts';

const R = byId(exportsRoutes);

/** How long a finished archive can be downloaded. */
export const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
/** Archives a user may start per hour, and builds running at once on the whole server. */
export const EXPORTS_PER_HOUR = 5;
export const EXPORTS_AT_ONCE = 2;

type Job = {
  id: string;
  userId: string;
  status: 'queued' | 'running' | 'ready' | 'failed';
  progress: number;
  archive: Buffer | null;
  error: string | null;
  expiresAt: number;
};

const view = (j: Job) => ({
  id: j.id,
  status: j.status,
  progress: j.progress,
  size: j.archive ? j.archive.length : null,
  error: j.error,
});

const live = (j: Job) => j.status === 'queued' || j.status === 'running';

export const registerExportRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  const now = () => deps.auth.now();
  const jobs = new Map<string, Job>();

  const purge = () => {
    for (const [id, j] of jobs) {
      if (!live(j) && j.expiresAt <= now()) jobs.delete(id);
    }
  };
  // A quiet server would hold the last archives until the next request: sweep on a timer too.
  setInterval(purge, 10 * 60 * 1000).unref();

  async function run(job: Job, scopes: z.infer<typeof ExportScope>[]) {
    await new Promise<void>((r) => setImmediate(r));
    job.status = 'running';
    try {
      const { archive } = await buildExport(deps.db, {
        userId: job.userId,
        scopes,
        now: new Date(now()),
        progress: (p) => {
          job.progress = p;
        },
      });
      job.archive = archive;
      job.progress = 100;
      job.status = 'ready';
      job.expiresAt = now() + EXPORT_TTL_MS;
    } catch (err) {
      job.status = 'failed';
      job.error =
        err instanceof ExportTooLarge ? err.message : 'The export could not be built. Try again later.';
      job.expiresAt = now() + 60 * 60 * 1000;
      if (!(err instanceof ExportTooLarge)) deps.log.error({ err }, 'export failed');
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
    const limit = deps.auth.limiter.consume(`export:${userId}`, EXPORTS_PER_HOUR, 60 * 60 * 1000);
    if (limit.limited) {
      return tooMany(c, limit.resetMs, { error: 'Too many exports. Try again later.' });
    }
    if (all.filter(live).length >= EXPORTS_AT_ONCE) {
      return tooMany(c, 30_000, { error: 'The server is busy with other exports. Try again in a moment.' });
    }
    // A new archive replaces the user's previous one.
    for (const [id, j] of jobs) if (j.userId === userId) jobs.delete(id);
    const job: Job = {
      id: randomUUID(),
      userId,
      status: 'queued',
      progress: 0,
      archive: null,
      error: null,
      expiresAt: now() + EXPORT_TTL_MS,
    };
    jobs.set(job.id, job);
    void run(job, [...new Set(body.scopes)]);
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
    const stamp = new Date(job.expiresAt - EXPORT_TTL_MS).toISOString().slice(0, 10);
    return c.body(new Uint8Array(job.archive), 200, {
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename="plimail-export-${stamp}.tar.gz"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
  });
};
