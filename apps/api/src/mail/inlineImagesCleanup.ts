// The daily removal of the images in `mail_inline_images` that no stored body names any more
// (specs/api/inline-images-jobs.md). Wrongly deleting one leaves a hole in someone's mail, so the rules are strict:
// - Only an image whose `used_at` is older than 7 days is a candidate (every store of a body sets it again), and
//   the DELETE checks it again itself.
// - It does not run before the conversion of the old bodies has finished (the marker of inlineImagesBackfill.ts):
//   those bodies are huge, and reading them all for nothing is not worth it.
// - Phase 1 reads the references of the bodies in batches by id, with a pause between them. It only narrows the
//   candidates down to those it did not see. A batch that fails, or a stop of the app, ends the pass with
//   nothing deleted.
// - Phase 2 is one DELETE per chunk of those, and decides alone: the statement looks at all bodies in its own
//   snapshot (a materialized CTE, one scan, on the references found by a regular expression), so a body that moved or was copied
//   during phase 1 from a part not read yet to a part already read (a move is a delete and an insert in one
//   transaction, or an UPDATE, never visible half-done) is still seen exactly once. A body stored after that
//   snapshot has stored its images too, which sets their `used_at`: the DELETE waits for that row lock and
//   then fails its `used_at` condition. Nothing counts the references.
// - One pass at a time over all processes (session advisory lock).
import type { Database, Logger } from '@plimail/core';
import { INLINE_MARKER } from '@plimail/mime';
import { sql } from 'kysely';
import { backfillDone } from './inlineImagesBackfill.ts';

export const CLEANUP_FIRST_MS = 15 * 60_000;
export const CLEANUP_EVERY_MS = 24 * 60 * 60_000;
export const UNUSED_GRACE = '7 days';
export const CLEANUP_LOCK_KEY = 7_361_204_921;
const SCAN_BATCH = 200;
const SCAN_PAUSE_MS = 25;
const DELETE_CHUNK = 5000;
const DELETE_TIMEOUT_MS = 5 * 60_000;
/** The reference as the readers match it (`REFERENCE` in packages/mime/src/store/inlineImages.ts). */
const REFERENCE_RE = 'plimail-inline:([0-9a-f]{64})';

export type CleanupResult = {
  state: 'done' | 'skipped-backfill' | 'skipped-busy' | 'stopped' | 'failed';
  candidates: number;
  deleted: number;
};

export type CleanupOptions = {
  signal?: AbortSignal;
  pauseMs?: number;
  /** Bodies read per query of the scan. */
  batch?: number;
  /** Test hooks: after batch `n` (1-based) of the scan, and between the scan and the deletes. */
  afterBatch?: (n: number) => Promise<void>;
  beforeDelete?: () => Promise<void>;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function removeUnusedInlineImages(
  db: Database,
  log: Pick<Logger, 'info' | 'warn' | 'error'>,
  opts: CleanupOptions = {},
): Promise<CleanupResult> {
  const result: CleanupResult = { state: 'failed', candidates: 0, deleted: 0 };
  const stopped = () => opts.signal?.aborted === true;
  try {
    if (!(await backfillDone(db))) {
      log.info(
        'inline images: the removal of unused images is skipped, the conversion of the stored bodies is not finished',
      );
      return { ...result, state: 'skipped-backfill' };
    }
    await db.connection().execute(async (conn) => {
      const lock = await sql<{ ok: boolean }>`SELECT pg_try_advisory_lock(${CLEANUP_LOCK_KEY}) AS ok`.execute(
        conn,
      );
      if (!lock.rows[0]?.ok) {
        result.state = 'skipped-busy';
        return;
      }
      try {
        const { rows } = await sql<{ hash: string }>`
          SELECT encode(hash, 'hex') AS hash FROM mail_inline_images
           WHERE used_at < now() - ${UNUSED_GRACE}::interval`.execute(conn);
        const unseen = new Set(rows.map((r) => r.hash));
        result.candidates = unseen.size;
        if (unseen.size > 0) {
          let cursor: string | null = null;
          for (let n = 1; ; n++) {
            if (stopped()) {
              result.state = 'stopped';
              return;
            }
            // A failure here throws: nothing has been deleted yet and nothing will be.
            const scanned: { rows: { last: string | null; hashes: string[] }[] } = await sql<{
              last: string | null;
              hashes: string[];
            }>`
              WITH b AS (
                SELECT id, body_html FROM messages
                 WHERE ${cursor === null ? sql`true` : sql`id > ${cursor}::uuid`} AND body_html IS NOT NULL
                 ORDER BY id LIMIT ${opts.batch ?? SCAN_BATCH})
              SELECT (SELECT id::text FROM b ORDER BY id DESC LIMIT 1) AS last,
                     array(SELECT DISTINCT m[1] FROM b,
                             regexp_matches(b.body_html, ${REFERENCE_RE}, 'g') AS m
                             WHERE starts_with(b.body_html, ${INLINE_MARKER})) AS hashes`.execute(conn);
            const row = scanned.rows[0];
            if (!row || row.last === null) break;
            for (const h of row.hashes) unseen.delete(h);
            cursor = row.last;
            await opts.afterBatch?.(n);
            await sleep(opts.pauseMs ?? SCAN_PAUSE_MS);
          }
        }
        await opts.beforeDelete?.();
        if (stopped()) {
          result.state = 'stopped';
          return;
        }
        const todo = [...unseen];
        for (let i = 0; i < todo.length; i += DELETE_CHUNK) {
          if (stopped()) {
            result.state = 'stopped';
            return;
          }
          const chunk = todo.slice(i, i + DELETE_CHUNK);
          result.deleted += await conn.transaction().execute(async (trx) => {
            await sql`SELECT set_config('statement_timeout', ${String(DELETE_TIMEOUT_MS)}, true)`.execute(
              trx,
            );
            // MATERIALIZED: the references are found once. A `NOT IN` over the scan stops being hashed past a few
            // thousand bodies and costs minutes (149 s at 60 000 bodies); this joins in a second or two.
            const res = await sql`
              WITH named AS MATERIALIZED (
                SELECT DISTINCT decode(r[1], 'hex') AS hash
                  FROM messages m, regexp_matches(m.body_html, ${REFERENCE_RE}, 'g') AS r
                 WHERE starts_with(m.body_html, ${INLINE_MARKER}))
              DELETE FROM mail_inline_images i
               WHERE i.hash IN (SELECT decode(h, 'hex') FROM unnest(${chunk}::text[]) AS h)
                 AND i.used_at < now() - ${UNUSED_GRACE}::interval
                 AND NOT EXISTS (SELECT 1 FROM named n WHERE n.hash = i.hash)`.execute(trx);
            return Number(res.numAffectedRows ?? 0);
          });
        }
        result.state = 'done';
      } finally {
        await sql`SELECT pg_advisory_unlock(${CLEANUP_LOCK_KEY})`.execute(conn).catch(() => {});
      }
    });
  } catch (err) {
    log.error({ err }, 'inline images: the removal of unused images failed, nothing more was deleted');
    result.state = 'failed';
  }
  if (result.state === 'done' && result.deleted > 0) {
    log.info(
      { deleted: result.deleted, candidates: result.candidates },
      'inline images: images no body names any more were deleted',
    );
  } else if (result.state === 'stopped') {
    log.info({ deleted: result.deleted }, 'inline images: the removal of unused images was stopped');
  }
  return result;
}

export type InlineImagesCleanup = { stop(): Promise<void>; settled(): Promise<void> };

/** A pass 15 minutes after the start, then every 24 hours. `stop()` ends a running pass and resolves when it is over. */
export function startInlineImagesCleanup(
  db: Database,
  log: Pick<Logger, 'info' | 'warn' | 'error'>,
  opts: { firstMs?: number; everyMs?: number } = {},
): InlineImagesCleanup {
  const controller = new AbortController();
  let last: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  const run = () => {
    last = removeUnusedInlineImages(db, log, { signal: controller.signal });
  };
  const arm = (ms: number) => {
    timer = setTimeout(() => {
      run();
      if (!controller.signal.aborted) arm(opts.everyMs ?? CLEANUP_EVERY_MS);
    }, ms);
    timer.unref();
  };
  arm(opts.firstMs ?? CLEANUP_FIRST_MS);
  return {
    stop: async () => {
      controller.abort();
      if (timer) clearTimeout(timer);
      await last;
    },
    settled: async () => {
      await last;
    },
  };
}
