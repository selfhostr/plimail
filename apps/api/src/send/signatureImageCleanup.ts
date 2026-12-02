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

/** Deletes the unreferenced images older than the grace period; returns how many. */
export async function deleteUnreferencedSignatureImages(db: Database): Promise<number> {
  const res = await sql`
    DELETE FROM signature_images si
     WHERE si.created_at < now() - ${UNREFERENCED_GRACE}::interval
       AND NOT EXISTS (SELECT 1 FROM email_accounts a WHERE strpos(lower(a.signature), si.id::text) > 0)
       AND NOT EXISTS (SELECT 1 FROM account_aliases al WHERE strpos(lower(al.signature), si.id::text) > 0)
       AND NOT EXISTS (SELECT 1 FROM signatures s WHERE strpos(lower(s.html), si.id::text) > 0)
       AND NOT EXISTS (SELECT 1 FROM scheduled_messages sm
                        WHERE sm.user_id = si.user_id AND sm.status NOT IN ('sent', 'cancelled'))
  `.execute(db);
  return Number(res.numAffectedRows ?? 0);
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
