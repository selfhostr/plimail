// Wrong lock-screen PINs, per user, in Postgres (migration 0051_user_lock_pin_attempts,
// specs/api/auth.md#authunlock). The count only goes back to zero on a right PIN, a new PIN, or the sign-out
// at the cap: waiting between attempts never resets it, and neither does a restart.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

/** The failure that signs everyone out of the browser. */
export const UNLOCK_MAX_FAILURES = 5;

const BASE_DELAY_MS = 15 * 1000;
const MAX_DELAY_MS = 15 * 60 * 1000;

/** The wait before the next attempt once `failures` attempts failed: none, then 15 s, 30 s, 60 s... */
export function unlockDelayMs(failures: number): number {
  if (failures < 2) return 0;
  return Math.min(BASE_DELAY_MS * 2 ** (failures - 2), MAX_DELAY_MS);
}

export type UnlockAttempt =
  /** This attempt is counted as failure number `attempt` until a right PIN clears it. */
  | { ok: true; attempt: number }
  /** Still waiting after the last failure: nothing was counted. */
  | { ok: false; retryMs: number };

/**
 * Counts the attempt before the PIN is checked, in one statement: requests sent together are all counted,
 * and the wait the new count calls for starts at once, so it applies to all of them. A right PIN then calls
 * `clearUnlockFailures`.
 */
export async function claimUnlockAttempt(db: Database, userId: string, now: number): Promise<UnlockAttempt> {
  const at = new Date(now);
  const base = BASE_DELAY_MS / 1000;
  const max = MAX_DELAY_MS / 1000;
  // unlockDelayMs of the count after this attempt.
  const n = sql`a.failures + 1`;
  const delay = sql`CASE WHEN ${n} < 2 THEN 0 ELSE LEAST(${base}::float8 * power(2, ${n} - 2), ${max}::float8) END`;
  const claimed = await sql<{ failures: number }>`
    INSERT INTO user_lock_pin_attempts AS a (user_id, failures, retry_at, updated_at)
    VALUES (${userId}, 1, ${at}, ${at})
    ON CONFLICT (user_id) DO UPDATE SET
      failures = a.failures + 1,
      retry_at = ${at}::timestamptz + make_interval(secs => ${delay}),
      updated_at = ${at}
    WHERE a.retry_at IS NULL OR a.retry_at <= ${at}
    RETURNING a.failures`.execute(db);
  const row = claimed.rows[0];
  if (row) return { ok: true, attempt: Number(row.failures) };
  const waiting = await sql<{ retry_at: Date | string | null }>`
    SELECT retry_at FROM user_lock_pin_attempts WHERE user_id = ${userId}`.execute(db);
  const retryAt = waiting.rows[0]?.retry_at;
  const retryMs = retryAt ? new Date(retryAt).getTime() - now : 0;
  return { ok: false, retryMs: Math.max(1000, retryMs) };
}

export async function clearUnlockFailures(db: Database, userId: string): Promise<void> {
  await sql`DELETE FROM user_lock_pin_attempts WHERE user_id = ${userId}`.execute(db);
}
