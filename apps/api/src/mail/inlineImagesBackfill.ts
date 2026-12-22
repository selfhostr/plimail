// The stored bodies that still hold their images as base64 `data:` URIs, converted in the background to the
// references `plimail-inline:<sha256>` of packages/mime/src/store/inlineImages.ts (specs/api/inline-images-jobs.md).
//
// - One body in memory at a time, walked by primary key. The candidates are chosen by `octet_length(body_html)`,
//   which does not read the TOAST value; only the body being converted is read. A pause between rows, longer
//   after a big one, keeps the database and the process (about 150 MB) calm.
// - A row is one short transaction: read (with the md5 of what was read), extract, check that expanding gives
//   back exactly the original string (if not, the row is left alone), save the images, then UPDATE body_html
//   only where it still has that md5, so a body stored meanwhile is never overwritten. Nothing else of the row
//   changes: `plimail_sync_messages_upd` has no `body_html` in its WHEN list, so no client is told.
// - Resumable without a migration: the walk keeps its place and its end in one `system_settings` row. A started
//   walk goes on from its cursor; a finished one is never run again (a body that is large and has no image,
//   or one that failed the check, would otherwise be read again at every start). New bodies are stored
//   compact, so nothing needs the walk once it is done. `inline-images-restore.sql` deletes the row, so the
//   walk runs again after a rollback and a new upgrade.
// - One walk at a time over all processes: a session advisory lock on the connection the walk holds.
// - A failing row is logged and left; the walk goes on. A walk that met an error is not marked finished.
import type { Database, Logger } from '@plimail/core';
import {
  compactHtml,
  expandInlineImages,
  extractInlineImages,
  inlineHashesOf,
  loadInlineImages,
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
export const MAX_BODY_BYTES = 128 * 1024 * 1024;
/** Candidates fetched per query (ids and sizes only). */
const BATCH = 100;
/** Errors in a row after which the walk gives up (the database is probably gone). */
const MAX_CONSECUTIVE_ERRORS = 10;
const ROW_TIMEOUT_MS = 60_000;
/** A reference as the readers match it, written or escaped with `~` (packages/mime/src/store/inlineImages.ts). */
const ANY_REFERENCE = /plimail-inline:~*[0-9a-f]{64}/;

export type BackfillStats = {
  /** Bodies rewritten. */
  converted: number;
  bytesBefore: number;
  bytesAfter: number;
  /** Images written or marked used, one per image in each converted body. */
  images: number;
  /** Candidates read that had nothing to take out. */
  noImages: number;
  /** Bodies that already hold a reference (stored the new way, or a sender wrote one): not touched. */
  hasReference: number;
  /** Bodies whose expansion did not give back the original: left alone. */
  unverified: number;
  /** Bodies stored by someone else between the read and the update: left to the new writer. */
  changed: number;
  tooBig: number;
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
  /** Test hook: called after the row was read and before its transaction ends. */
  afterRead?: (id: string) => Promise<void>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

type Marker = { cursor: string | null; done_at: string | null; [k: string]: unknown };

const emptyStats = (): BackfillStats => ({
  converted: 0,
  bytesBefore: 0,
  bytesAfter: 0,
  images: 0,
  noImages: 0,
  hasReference: 0,
  unverified: 0,
  changed: 0,
  tooBig: 0,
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
  | { kind: 'no-images' | 'unverified' | 'has-reference' | 'gone' };

async function convertRow(conn: Database, id: string, opts: BackfillOptions): Promise<RowOutcome> {
  return conn.transaction().execute(async (trx): Promise<RowOutcome> => {
    await sql`SELECT set_config('statement_timeout', ${String(ROW_TIMEOUT_MS)}, true)`.execute(trx);
    const { rows } = await sql<{ body_html: string | null; h: string | null }>`
      SELECT body_html, md5(body_html) AS h FROM messages WHERE id = ${id}::uuid`.execute(trx);
    const row = rows[0];
    if (!row || row.body_html === null || row.h === null) return { kind: 'gone' };
    const original = row.body_html;
    const hasText = ANY_REFERENCE.test(original);
    // A body that already names an image in the table is stored the new way (or mixed): it is not touched, and
    // never escaped (those references are ours). A body with such text and no image of the table is an old one in
    // which a sender wrote the text: `compactHtml` escapes it, exactly once, as a new body would be.
    if (hasText && (await loadInlineImages(trx, inlineHashesOf(original))).size > 0) return { kind: 'has-reference' };
    const { html, images } = hasText ? compactHtml(original) : extractInlineImages(original);
    if (images.length === 0) return { kind: hasText ? 'has-reference' : 'no-images' };
    const check = expandInlineImages(html, new Map(images.map((i) => [i.hash, i])));
    if (check.html !== original) return { kind: 'unverified' };
    await opts.afterRead?.(id);
    await saveInlineImages(trx, images);
    const res = await sql`
      UPDATE messages SET body_html = ${html} WHERE id = ${id}::uuid AND md5(body_html) = ${row.h}`.execute(
      trx,
    );
    if (Number(res.numAffectedRows ?? 0) !== 1) {
      // Nothing is kept of this row: the transaction ends here, the saved images with it.
      throw new ChangedMeanwhile();
    }
    return {
      kind: 'converted',
      before: Buffer.byteLength(original),
      after: Buffer.byteLength(html),
      images: images.length,
    };
  });
}

class ChangedMeanwhile extends Error {}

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
  let state = 'failed' as BackfillResult['state'];
  try {
    const marker = await readBackfillMarker(db);
    if (marker?.done_at) return { ...stats, state: 'skipped-done' };
    await db.connection().execute(async (conn) => {
      const lock = await sql<{
        ok: boolean;
      }>`SELECT pg_try_advisory_lock(${BACKFILL_LOCK_KEY}) AS ok`.execute(conn);
      if (!lock.rows[0]?.ok) {
        state = 'skipped-busy';
        return;
      }
      try {
        let cursor = marker?.cursor ?? null;
        let streak = 0;
        for (;;) {
          if (signal?.aborted) {
            state = 'stopped';
            break;
          }
          const { rows: batch } = await sql<{ id: string; size: string }>`
            SELECT id, octet_length(body_html)::text AS size FROM messages
             WHERE ${cursor === null ? sql`true` : sql`id > ${cursor}::uuid`}
               AND body_html IS NOT NULL AND octet_length(body_html) > ${minBytes}
             ORDER BY id LIMIT ${BATCH}`.execute(conn);
          if (batch.length === 0) {
            state = 'done';
            break;
          }
          for (const { id, size } of batch) {
            if (signal?.aborted) break;
            const bytes = Number(size);
            if (bytes > MAX_BODY_BYTES) {
              stats.tooBig++;
              log.warn({ id, bytes }, 'inline images: body too big to convert, left as it is');
            } else {
              try {
                const outcome = await convertRow(conn, id, opts);
                if (outcome.kind === 'converted') {
                  stats.converted++;
                  stats.bytesBefore += outcome.before;
                  stats.bytesAfter += outcome.after;
                  stats.images += outcome.images;
                } else if (outcome.kind === 'no-images') stats.noImages++;
                else if (outcome.kind === 'has-reference') stats.hasReference++;
                else if (outcome.kind === 'unverified') {
                  stats.unverified++;
                  log.warn(
                    { id },
                    'inline images: expanding the converted body does not give the original, left as it is',
                  );
                }
                streak = 0;
              } catch (err) {
                if (err instanceof ChangedMeanwhile) {
                  stats.changed++;
                  streak = 0;
                } else {
                  stats.errors++;
                  streak++;
                  log.warn({ err, id }, 'inline images: a body could not be converted, left as it is');
                  if (streak >= MAX_CONSECUTIVE_ERRORS) throw err;
                }
              }
            }
            const pause = Math.min(
              opts.pauseMs !== undefined || opts.pausePerMbMs !== undefined
                ? (opts.pauseMs ?? 0) + (opts.pausePerMbMs ?? 0) * (bytes / 1_048_576)
                : PAUSE_MS + PAUSE_PER_MB_MS * (bytes / 1_048_576),
              PAUSE_MAX_MS,
            );
            await sleep(pause, signal);
            cursor = id;
          }
          if (signal?.aborted) {
            state = 'stopped';
            break;
          }
          // The place is kept after each batch: a restart goes on from here, not from the start.
          await writeMarker(conn, { cursor, done_at: null });
        }
        if (state === 'stopped') await writeMarker(conn, { cursor, done_at: null });
        else if (state === 'done') {
          // A walk with errors is walked again at the next start; one without is never walked again.
          await writeMarker(
            conn,
            stats.errors > 0
              ? { cursor: null, done_at: null }
              : {
                  cursor,
                  done_at: new Date().toISOString(),
                  converted: stats.converted,
                  unverified: stats.unverified,
                  has_reference: stats.hasReference,
                  too_big: stats.tooBig,
                },
          );
        }
      } finally {
        await sql`SELECT pg_advisory_unlock(${BACKFILL_LOCK_KEY})`.execute(conn).catch(() => {});
      }
    });
  } catch (err) {
    log.error({ err }, 'inline images: the conversion of the stored bodies stopped on an error');
    state = 'failed';
  }
  if (state === 'skipped-busy') {
    log.info('inline images: another process converts the stored bodies');
  } else if (state !== 'skipped-done') {
    const left = stats.unverified + stats.tooBig + stats.errors + stats.changed;
    log.info(
      {
        state,
        converted: stats.converted,
        bytesBefore: stats.bytesBefore,
        bytesAfter: stats.bytesAfter,
        images: stats.images,
        withoutImages: stats.noImages,
        alreadyCompact: stats.hasReference,
        left,
        leftUnverified: stats.unverified,
        leftTooBig: stats.tooBig,
        leftError: stats.errors,
        leftChangedMeanwhile: stats.changed,
        seconds: Math.round((Date.now() - t0) / 1000),
      },
      state === 'done'
        ? 'inline images: the stored bodies were converted'
        : 'inline images: the conversion of the stored bodies did not reach its end, it goes on at the next start',
    );
  }
  return { ...stats, state };
}

export type InlineImagesBackfill = { done: Promise<BackfillResult>; stop(): Promise<void> };

/** Starts the conversion after `delayMs`; `stop()` ends it at the next row and resolves once it let go of its connection. */
export function startInlineImagesBackfill(
  db: Database,
  log: Pick<Logger, 'info' | 'warn' | 'error'>,
  opts: BackfillOptions & { delayMs?: number } = {},
): InlineImagesBackfill {
  const controller = new AbortController();
  const done = (async () => {
    await defaultSleep(opts.delayMs ?? BACKFILL_START_DELAY_MS, controller.signal);
    if (controller.signal.aborted) return { ...emptyStats(), state: 'stopped' as const };
    return runInlineImagesBackfill(db, log, { ...opts, signal: controller.signal });
  })();
  return {
    done,
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}
