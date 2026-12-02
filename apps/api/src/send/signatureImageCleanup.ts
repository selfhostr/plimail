// Orphaned signature images (`/api/signature-images/<uuid>`). An image is kept while any signature names its
// id (account, alias or library signature, matched on the bare id anywhere in the HTML, which errs towards
// keeping), for a week after upload (an image inserted in the editor and not saved yet), and while its owner
// has a scheduled send not yet settled (that signature sits in an encrypted payload). Drafts on IMAP already
// carry the bytes. Same rules as the old backend. This job only touches the database, never mail, so
// IMAP_READ_ONLY does not apply to it.
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';

export const UNREFERENCED_GRACE = '7 days';
export const CLEANUP_MS = 6 * 60 * 60 * 1000;

/** Tries at taking the locks before a run gives up (the next run comes 6 hours later). */
export const LOCK_ATTEMPTS = 20;
export const LOCK_RETRY_MS = 250;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const lockBusy = (err: unknown) => (err as { code?: unknown } | null)?.code === '55P03';

/**
 * Deletes the unreferenced images older than the grace period; returns how many.
 *
 * The NOT EXISTS checks only see committed signatures, so a signature saved while the DELETE runs (a user
 * pasting back an old image no signature named any more) could lose its image (audit L4). The run therefore
 * holds a SHARE lock on the three tables that name images: it waits for no writer (NOWAIT, then a retry, so it
 * can never be part of a deadlock), a save in flight makes it try again a little later, and a save that starts
 * during the run waits the few milliseconds it takes and then finds the image gone, the same as a save just
 * after the run.
 */
export async function deleteUnreferencedSignatureImages(
  db: Database,
  opts: { attempts?: number; retryMs?: number } = {},
): Promise<number> {
  const attempts = opts.attempts ?? LOCK_ATTEMPTS;
  for (let i = 1; ; i++) {
    try {
      return await db.transaction().execute(async (trx) => {
        await sql`SET LOCAL statement_timeout = '10s'`.execute(trx);
        await sql`LOCK TABLE email_accounts, account_aliases, signatures IN SHARE MODE NOWAIT`.execute(trx);
        const res = await sql`
          DELETE FROM signature_images si
           WHERE si.created_at < now() - ${UNREFERENCED_GRACE}::interval
             AND NOT EXISTS (SELECT 1 FROM email_accounts a WHERE strpos(lower(a.signature), si.id::text) > 0)
             AND NOT EXISTS (SELECT 1 FROM account_aliases al WHERE strpos(lower(al.signature), si.id::text) > 0)
             AND NOT EXISTS (SELECT 1 FROM signatures s WHERE strpos(lower(s.html), si.id::text) > 0)
             AND NOT EXISTS (SELECT 1 FROM scheduled_messages sm
                              WHERE sm.user_id = si.user_id AND sm.status NOT IN ('sent', 'cancelled'))
        `.execute(trx);
        return Number(res.numAffectedRows ?? 0);
      });
    } catch (err) {
      if (!lockBusy(err) || i >= attempts) throw err;
      await sleep(opts.retryMs ?? LOCK_RETRY_MS);
    }
  }
}

export type SignatureImageCleanup = {
  stop(): void;
  /** Resolves when the most recently started run has finished (never rejects). */
  settled(): Promise<void>;
};

/** The timer functions the job uses; tests inject their own to tick by hand. */
export type CleanupClock = {
  setInterval(fn: () => void, ms: number): { unref(): unknown };
  clearInterval(timer: { unref(): unknown }): void;
};

const realClock: CleanupClock = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (timer) => clearInterval(timer as NodeJS.Timeout),
};

/** Runs once now, then every 6 hours. A failed run is logged and the next one tries again. */
export function startSignatureImageCleanup(
  db: Database,
  log: Logger,
  intervalMs: number = CLEANUP_MS,
  clock: CleanupClock = realClock,
): SignatureImageCleanup {
  let last: Promise<void> = Promise.resolve();
  const run = () => {
    last = deleteUnreferencedSignatureImages(db).then(
      (n) => {
        if (n) log.info({ deleted: n }, 'signature images no signature uses were deleted');
      },
      (err) => log.error({ err }, 'signature image cleanup failed'),
    );
  };
  run();
  const timer = clock.setInterval(run, intervalMs);
  timer.unref();
  return { stop: () => clock.clearInterval(timer), settled: () => last };
}
