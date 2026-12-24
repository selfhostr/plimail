// A password, authenticator or passkey that has just been set confirms nothing for an hour
// (specs/api/admin.md#adminbackupreauth): whoever changed it could otherwise confirm with what they brought
// themselves. An older means of the same person still does. Read from what each change already writes: the session
// epoch (every password change, reset and administrator's set moves it), the `totp_enabled` event, the passkey's row.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

export const NEW_MEANS_MS = 60 * 60 * 1000;

const TOTP_ENABLED = 'totp_enabled';

/** Until when a means set at `since` confirms nothing, or null once it counts. */
export function newUntil(since: Date | string | null | undefined, now: number): number | null {
  const until = since ? new Date(since).getTime() + NEW_MEANS_MS : 0;
  return until > now ? until : null;
}

/** Until when the password and the authenticator of a user confirm nothing; null: they count. */
export async function newMeans(
  db: Database,
  userId: string,
  now: number,
): Promise<{ password: number | null; totp: number | null }> {
  const { rows } = await sql<{ password: Date | null; totp: Date | null }>`
    SELECT (SELECT updated_at FROM user_session_epochs WHERE user_id = ${userId}::uuid) AS password,
           (SELECT max(created_at) FROM auth_events
             WHERE user_id = ${userId}::uuid AND event_type = ${TOTP_ENABLED}) AS totp`.execute(db);
  return { password: newUntil(rows[0]?.password, now), totp: newUntil(rows[0]?.totp, now) };
}

/** Logs that an authenticator was turned on, in the transaction that does it: `newMeans` relies on the row. */
export async function logTotpEnabled(
  trx: Database,
  user: { id: string; username: string; ip: string },
): Promise<void> {
  await trx
    .insertInto('auth_events')
    .values({
      event_type: TOTP_ENABLED,
      username: user.username,
      user_id: user.id,
      ip: user.ip.slice(0, 45) || null,
      success: true,
    })
    .execute();
}
