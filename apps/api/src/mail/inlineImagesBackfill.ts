// The stored bodies that still hold their images as base64 `data:` URIs, converted in the background to the
// references `plimail-inline:<sha256>` of packages/mime/src/store/inlineImages.ts (specs/api/inline-images-jobs.md).
//
// - One body in memory at a time, walked by primary key. The candidates are the bodies that do not start with the
//   marker of a compact body (the readers count references only in a marked body, so unmarked means whole) and
//   are above `octet_length` 2048, which does not read the TOAST value. A pause between rows, longer after a big
//   one, keeps the database and the process calm.
// - A row: read (with the md5 of what was read), `compactHtml`, check that expanding gives back exactly the
//   original (if not, the row is left alone), save the images (each in its own short transaction, before the row's:
//   a live store of the same logo never waits for this job), then one UPDATE of body_html only where it still has
//   that md5, so a body stored meanwhile is never overwritten, and with a lock wait of a few seconds: a row held
//   by someone else is tried again at the end. Nothing else of the row changes: `plimail_sync_messages_upd` has
//   no `body_html` in its WHEN list, so no client is told.
// - Resumable without a migration: one `system_settings` row keeps the cursor, the end, the ids to retry, and
//   the id of a big body being tried. A started walk goes on from its cursor; a finished one is never run again.
//   A body over 1 MB is written down as `trying` before it is read: a process killed on it (memory) finds the id
//   at the next start and skips it, instead of dying on it for ever. A finished walk is marked done even with
//   rows that still fail (their ids are in the row, logged, and tried again at the end of the pass and at every
//   start, never dropped), or the cleanup would be off for ever behind one bad row.
//   `inline-images-restore.sql` deletes the row, so the walk runs again after a rollback and a new upgrade.
// - One walk at a time over all processes: a session advisory lock on the connection the walk holds.
import type { Database, Logger } from '@plimail/core';
import {
  compactHtml,
  expandInlineImages,
  INLINE_MARKER,
  isCompactBody,
  MIN_INLINE_CHARS,
  saveInlineImages,
} from '@plimail/mime';
import { sql } from 'kysely';

export const BACKFILL_KEY = 'inline_images_backfill';
export const BACKFILL_LOCK_KEY = 7_361_204_920;

/** The first start waits this long: the server answers, the engine boots, the sync is not at its busiest. */
export const BACKFILL_START_DELAY_MS = 60_000;
/** Pause after each row, plus `PAUSE_PER_MB_MS` for each megabyte of the body it had, at most `PAUSE_MAX_MS`. */
export const PAUSE_MS = 40;
export const PAUSE_PER_MB_MS = 150;
export const PAUSE_MAX_MS = 2_000;
/** A body this big is left as it is: the process would need several times its size. */
export const MAX_BODY_BYTES = 32 * 1024 * 1024;
/** A body above this is written down in the marker before it is tried. */
export const BIG_BODY_BYTES = 1024 * 1024;
/** How long a row's UPDATE waits for a lock someone else holds; the row is tried again at the end. */
export const ROW_LOCK_WAIT_MS = 3_000;
/** A big body a process died on is tried this many times before it is skipped for good. */
export const BIG_BODY_TRIES = 3;
/** After a failed walk (the database went away), the next try comes this long after. */
export const BACKFILL_RETRY_MS = 10 * 60_000;
/** Candidates fetched per query (ids and sizes only). */
const BATCH = 100;
/** Errors in a row after which the walk gives up (the database is probably gone). */
const MAX_CONSECUTIVE_ERRORS = 10;
const ROW_TIMEOUT_MS = 60_000;

export type BackfillStats = {
  /** Bodies rewritten. */
  converted: number;
  bytesBefore: number;
  bytesAfter: number;
  /** Images written or marked used, one per image in each converted body. */
  images: number;
  /** Candidates read that had nothing to take out. */
  noImages: number;
  /** Bodies found already compact (a concurrent writer got there first). */
  alreadyCompact: number;
  /** Bodies a process died on (written down as `trying`) and later starts skip. */
  skippedAfterCrash: number;
  /** Bodies whose expansion did not give back the original: left alone. */
  unverified: number;
  /** Bodies stored by someone else between the read and the update: left to the new writer. */
  changed: number;
  tooBig: number;
  /** Rows someone held for the whole lock wait, twice. */
  locked: number;
  errors: number;
};

export type BackfillResult = BackfillStats & {
  /** `done`: the walk reached the end; `stopped`: the app stopped it; `failed`: the walk gave up; `skipped`. */
  state: 'done' | 'stopped' | 'failed' | 'skipped-done' | 'skipped-busy';
};

export type BackfillOptions = {
  signal?: AbortSignal;
  pauseMs?: number;
  pausePerMbMs?: number;
  /** Candidates are bodies above this many bytes. */
  minBytes?: number;
  /** Bodies above this are left as they are (default `MAX_BODY_BYTES`). */
  maxBytes?: number;
  /** How long a row's UPDATE waits for a lock (default `ROW_LOCK_WAIT_MS`). */
  lockWaitMs?: number;
  /** Test hook: called after the row was read, before its images are saved and its UPDATE runs. */
  afterRead?: (id: string) => Promise<void>;
  /** Test hook: called between the first read of the marker and the advisory lock. */
  afterMarkerRead?: () => Promise<void>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

type Marker = {
  cursor: string | null;
  done_at: string | null;
  /** The big body being tried when the marker was written. */
  trying?: string | null;
  /** Ids a process died on three times: never tried again. */
  skipped?: string[];
  /** Times a big body was started without coming back, by id. */
  attempts?: Record<string, number>;
  /** Ids that failed or stayed locked: tried again at the end of the pass, then at every start, until they pass. */
  retry?: string[];
  [k: string]: unknown;
};

const emptyStats = (): BackfillStats => ({
  converted: 0,
  bytesBefore: 0,
  bytesAfter: 0,
  images: 0,
  noImages: 0,
  alreadyCompact: 0,
  skippedAfterCrash: 0,
  unverified: 0,
  changed: 0,
  tooBig: 0,
  locked: 0,
  errors: 0,
});

export async function readBackfillMarker(db: Database): Promise<Marker | null> {
  const { rows } = await sql<{ value: string }>`
    SELECT value FROM system_settings WHERE key = ${BACKFILL_KEY}`.execute(db);
  if (!rows[0]) return null;
  try {
    const m = JSON.parse(rows[0].value) as Marker;
    return { ...m, cursor: m.cursor ?? null, done_at: m.done_at ?? null };
  } catch {
    return null;
  }
}

/** True once a walk reached the end: every body from then on is stored compact. */
export async function backfillDone(db: Database): Promise<boolean> {
  return (await readBackfillMarker(db))?.done_at != null;
}

async function writeMarker(db: Database, marker: Marker): Promise<void> {
  await sql`INSERT INTO system_settings (key, value, updated_at)
    VALUES (${BACKFILL_KEY}, ${JSON.stringify(marker)}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`.execute(db);
}

/**
 * The walk ended on an error (the connection went away): the big body it was on did not kill a process, so it
 * does not count as a try, and the next start does not take it for one that did.
 */
async function forgetTry(db: Database): Promise<void> {
  const marker = await readBackfillMarker(db);
  if (!marker?.trying) return;
  const attempts = { ...(marker.attempts ?? {}) };
  attempts[marker.trying] = Math.max(0, (attempts[marker.trying] ?? 1) - 1);
  await writeMarker(db, { ...marker, trying: null, attempts });
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

type RowOutcome =
  | { kind: 'converted'; before: number; after: number; images: number }
  | { kind: 'no-images' | 'unverified' | 'compact' | 'gone' | 'changed' | 'locked' };

async function convertRow(conn: Database, id: string, opts: BackfillOptions): Promise<RowOutcome> {
  const { rows } = await sql<{ body_html: string | null; h: string | null }>`
    SELECT body_html, md5(body_html) AS h FROM messages WHERE id = ${id}::uuid`.execute(conn);
  const row = rows[0];
  if (!row || row.body_html === null || row.h === null) return { kind: 'gone' };
  const original = row.body_html;
  if (isCompactBody(original)) return { kind: 'compact' };
  const { html, images } = compactHtml(original);
  if (images.length === 0) return { kind: 'no-images' };
  const check = expandInlineImages(html, new Map(images.map((i) => [i.hash, i])));
  if (check.html !== original) return { kind: 'unverified' };
  await opts.afterRead?.(id);
  // Outside the row's transaction: a store of the same logo, live, never waits behind this job.
  await saveInlineImages(conn, images);
  try {
    const updated = await conn.transaction().execute(async (trx) => {
      await sql`SELECT set_config('lock_timeout', ${String(opts.lockWaitMs ?? ROW_LOCK_WAIT_MS)}, true),
                       set_config('statement_timeout', ${String(ROW_TIMEOUT_MS)}, true)`.execute(trx);
      const res = await sql`
        UPDATE messages SET body_html = ${html} WHERE id = ${id}::uuid AND md5(body_html) = ${row.h}`.execute(
        trx,
      );
      return Number(res.numAffectedRows ?? 0) === 1;
    });
    if (!updated) return { kind: 'changed' };
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === '55P03') return { kind: 'locked' };
    throw err;
  }
  return {
    kind: 'converted',
    before: Buffer.byteLength(original),
    after: Buffer.byteLength(html),
    images: images.length,
  };
}

/**
 * Converts the bodies, one at a time, from the cursor of the marker. Resolves with what it did, and logs it once.
 * Never rejects: an error ends the walk with state `failed`.
 */
export async function runInlineImagesBackfill(
  db: Database,
  log: Pick<Logger, 'info' | 'warn' | 'error'>,
  opts: BackfillOptions = {},
): Promise<BackfillResult> {
  const stats = emptyStats();
  const sleep = opts.sleep ?? defaultSleep;
  const minBytes = opts.minBytes ?? MIN_INLINE_CHARS;
  const signal = opts.signal;
  const t0 = Date.now();
  /** Ids to try again: at the end of this pass, and at the next start if they still fail. */
  const retry = new Set<string>();
  let state = 'failed' as BackfillResult['state'];
  try {
    const marker = await readBackfillMarker(db);
    if (marker?.done_at && (marker.retry ?? []).length === 0) return { ...stats, state: 'skipped-done' };
    await opts.afterMarkerRead?.();
    await db.connection().execute(async (conn) => {
      const lock = await sql<{
        ok: boolean;
      }>`SELECT pg_try_advisory_lock(${BACKFILL_LOCK_KEY}) AS ok`.execute(conn);
      if (!lock.rows[0]?.ok) {
        state = 'skipped-busy';
        return;
      }
      try {
        // Read again under the lock: a process that finished just before would otherwise have its end overwritten.
        const marker = await readBackfillMarker(conn);
        for (const id of marker?.retry ?? []) retry.add(id);
        if (marker?.done_at && retry.size === 0) {
          state = 'skipped-done';
          return;
        }
        const finished = marker?.done_at ?? null;
        let cursor = marker?.cursor ?? null;
        const skipped = new Set(marker?.skipped ?? []);
        const attempts: Record<string, number> = { ...(marker?.attempts ?? {}) };
        if (marker?.trying) {
          // The process that was trying this body did not come back from it. Three times: not again.
          if ((attempts[marker.trying] ?? 0) >= BIG_BODY_TRIES) {
            skipped.add(marker.trying);
            stats.skippedAfterCrash++;
            log.warn({ id: marker.trying }, 'inline images: a body the last runs died on is skipped');
          } else
            log.warn(
              { id: marker.trying, tries: attempts[marker.trying] },
              'inline images: a run died on this body, it is tried again',
            );
        }
        const save = (trying: string | null) =>
          writeMarker(conn, {
            cursor,
            done_at: finished,
            trying,
            skipped: [...skipped],
            attempts,
            retry: [...retry],
            converted: marker?.converted,
          });
        await save(null);
        /** Rows to try again at the end of this pass. */
        const later: string[] = [...retry];
        let streak = 0;
        const handle = async (id: string, bytes: number, final: boolean) => {
          if (bytes > (opts.maxBytes ?? MAX_BODY_BYTES)) {
            stats.tooBig++;
            retry.delete(id);
            log.warn({ id, bytes }, 'inline images: body too big to convert, left as it is');
            return;
          }
          if (bytes > BIG_BODY_BYTES) {
            attempts[id] = (attempts[id] ?? 0) + 1;
            await save(id);
          }
          try {
            const outcome = await convertRow(conn, id, opts);
            streak = 0;
            if (outcome.kind === 'locked') {
              if (final) {
                stats.locked++;
                retry.add(id);
              } else {
                later.push(id);
                retry.add(id);
              }
            } else {
              retry.delete(id);
              if (outcome.kind === 'converted') {
                stats.converted++;
                stats.bytesBefore += outcome.before;
                stats.bytesAfter += outcome.after;
                stats.images += outcome.images;
              } else if (outcome.kind === 'no-images') stats.noImages++;
              else if (outcome.kind === 'compact') stats.alreadyCompact++;
              else if (outcome.kind === 'changed') stats.changed++;
              else if (outcome.kind === 'unverified') {
                stats.unverified++;
                log.warn(
                  { id },
                  'inline images: expanding the converted body does not give the original, left as it is',
                );
              }
            }
          } catch (err) {
            streak++;
            log.warn({ err, id }, 'inline images: a body could not be converted, it is tried again later');
            if (final) {
              stats.errors++;
              retry.add(id);
            } else {
              later.push(id);
              retry.add(id);
            }
            if (streak >= MAX_CONSECUTIVE_ERRORS) throw err;
          }
          if (bytes > BIG_BODY_BYTES) {
            delete attempts[id];
            await save(null);
          }
        };
        const pauseFor = (bytes: number) =>
          Math.min(
            opts.pauseMs !== undefined || opts.pausePerMbMs !== undefined
              ? (opts.pauseMs ?? 0) + (opts.pausePerMbMs ?? 0) * (bytes / 1_048_576)
              : PAUSE_MS + PAUSE_PER_MB_MS * (bytes / 1_048_576),
            PAUSE_MAX_MS,
          );
        while (!finished) {
          if (signal?.aborted) {
            state = 'stopped';
            break;
          }
          const { rows: batch } = await sql<{ id: string; size: string }>`
            SELECT id, octet_length(body_html)::text AS size FROM messages
             WHERE ${cursor === null ? sql`true` : sql`id > ${cursor}::uuid`}
               AND body_html IS NOT NULL AND octet_length(body_html) > ${minBytes}
               AND NOT starts_with(body_html, ${INLINE_MARKER})
             ORDER BY id LIMIT ${BATCH}`.execute(conn);
          if (batch.length === 0) {
            state = 'done';
            break;
          }
          for (const { id, size } of batch) {
            if (signal?.aborted) break;
            const bytes = Number(size);
            if (!skipped.has(id)) {
              await handle(id, bytes, false);
              await sleep(pauseFor(bytes), signal);
            }
            cursor = id;
          }
          if (signal?.aborted) {
            state = 'stopped';
            break;
          }
          // The place is kept after each batch: a restart goes on from here, not from the start.
          await save(null);
        }
        if (finished) state = 'done';
        // Rows that were locked or failed, once more now that the walk is over; those that still fail stay in
        // the marker and are tried at every start.
        if (state === 'done') {
          for (const id of new Set(later)) {
            if (signal?.aborted) {
              state = 'stopped';
              break;
            }
            const { rows } = await sql<{ size: string }>`
              SELECT octet_length(body_html)::text AS size FROM messages WHERE id = ${id}::uuid`.execute(
              conn,
            );
            if (rows[0]) await handle(id, Number(rows[0].size), true);
            else retry.delete(id);
            await sleep(pauseFor(Number(rows[0]?.size ?? 0)), signal);
          }
        }
        if (state === 'stopped') await save(null);
        else if (state === 'done') {
          await writeMarker(conn, {
            cursor,
            done_at: finished ?? new Date().toISOString(),
            trying: null,
            skipped: [...skipped],
            attempts,
            retry: [...retry],
            converted: ((marker?.converted as number | undefined) ?? 0) + stats.converted,
          });
        }
      } finally {
        await sql`SELECT pg_advisory_unlock(${BACKFILL_LOCK_KEY})`.execute(conn).catch(() => {});
      }
    });
  } catch (err) {
    log.error({ err }, 'inline images: the conversion of the stored bodies stopped on an error');
    state = 'failed';
    await forgetTry(db).catch(() => {});
  }
  if (state === 'skipped-busy') {
    log.info('inline images: another process converts the stored bodies');
  } else if (state !== 'skipped-done') {
    const left = stats.unverified + stats.tooBig + retry.size + stats.skippedAfterCrash;
    log.info(
      {
        state,
        converted: stats.converted,
        bytesBefore: stats.bytesBefore,
        bytesAfter: stats.bytesAfter,
        images: stats.images,
        withoutImages: stats.noImages,
        alreadyCompact: stats.alreadyCompact,
        left,
        leftUnverified: stats.unverified,
        leftTooBig: stats.tooBig,
        leftToRetry: retry.size,
        leftSkippedAfterCrash: stats.skippedAfterCrash,
        changedMeanwhile: stats.changed,
        retryIds: [...retry].slice(0, 50),
        seconds: Math.round((Date.now() - t0) / 1000),
      },
      state === 'done'
        ? 'inline images: the stored bodies were converted'
        : 'inline images: the conversion of the stored bodies did not reach its end, it goes on at the next start',
    );
    if (state === 'done' && retry.size > 0)
      log.warn(
        { ids: [...retry].slice(0, 50), count: retry.size },
        'inline images: these bodies could not be converted yet and keep their images inside; they are tried again at every start',
      );
  }
  return { ...stats, state };
}

export type InlineImagesBackfill = { done: Promise<BackfillResult>; stop(): Promise<void> };

/** Starts the conversion after `delayMs`; `stop()` ends it at the next row and resolves once it let go of its connection. */
export function startInlineImagesBackfill(
  db: Database,
  log: Pick<Logger, 'info' | 'warn' | 'error'>,
  opts: BackfillOptions & { delayMs?: number; retryMs?: number } = {},
): InlineImagesBackfill {
  const controller = new AbortController();
  const done = (async (): Promise<BackfillResult> => {
    await defaultSleep(opts.delayMs ?? BACKFILL_START_DELAY_MS, controller.signal);
    for (;;) {
      if (controller.signal.aborted) return { ...emptyStats(), state: 'stopped' };
      const res = await runInlineImagesBackfill(db, log, { ...opts, signal: controller.signal });
      // The database went away (a restart): go on by itself from the cursor, not at the next start of the app.
      if (res.state !== 'failed') return res;
      await defaultSleep(opts.retryMs ?? BACKFILL_RETRY_MS, controller.signal);
    }
  })();
  return {
    done,
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}
