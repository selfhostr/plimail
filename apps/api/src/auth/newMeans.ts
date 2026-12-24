// A password, authenticator or passkey that has just been set confirms nothing for an hour
// (specs/api/admin.md#adminbackupreauth): whoever changed it could otherwise confirm with what they brought
// themselves. An older means of the same person still does. A password and an authenticator are dated by their event in
// `auth_events`, written with them (`logMeansSet`); a passkey by its row. Not by the session epoch: it also moves when
// an administrator ends someone's sign-ins, who then has no new password.
import type { Database } from '@plimail/core';

export const NEW_MEANS_MS = 60 * 60 * 1000;

/** The events of a new password, and that of an authenticator turned on. */
const PASSWORD_SET = ['password_changed', 'password_reset', 'admin_password_set'] as const;
const TOTP_ENABLED = 'totp_enabled';
export type MeansSet = (typeof PASSWORD_SET)[number] | typeof TOTP_ENABLED;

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
  const last = async (types: readonly string[]) =>
    (
      await db
        .selectFrom('auth_events')
        .select('created_at')
        .where('created_at', '>', new Date(now - NEW_MEANS_MS))
        .where('user_id', '=', userId)
        .where('event_type', 'in', types)
        .orderBy('created_at', 'desc')
        .limit(1)
        .executeTakeFirst()
    )?.created_at;
  return {
    password: newUntil(await last(PASSWORD_SET), now),
    totp: newUntil(await last([TOTP_ENABLED]), now),
  };
}

/** Logs a new password or authenticator in the transaction that sets it: `newMeans` relies on the row. */
export async function logMeansSet(
  trx: Database,
  type: MeansSet,
  user: { id: string; username: string | null; ip: string; actor?: string | null },
): Promise<void> {
  await trx
    .insertInto('auth_events')
    .values({
      event_type: type,
      username: user.username,
      user_id: user.id,
      actor_username: user.actor ?? null,
      ip: user.ip.slice(0, 45) || null,
      success: true,
    })
    .execute();
}
