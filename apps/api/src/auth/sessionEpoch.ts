// Session epoch (specs/api/auth.md#session-epoch): `user_session_epochs.epoch` (no row = 0) counts how many times every
// session of a user was revoked (password change, reset, admin password set). Each sign-in copies it
// into the session, and requireAuth and the WebSocket refuse a session whose copy is behind. So a
// session row that an in-flight request writes back after the revocation stays dead.
import type { Database } from '@plimail/core';
import { type Generated, sql } from 'kysely';
import type { SessionData } from '../session.ts';
import { endReplacedTokenGraces } from './deviceTokens.ts';

export type UserSessionEpochsTable = { user_id: string; epoch: number; updated_at: Generated<Date> };

type EpochDb = { user_session_epochs: UserSessionEpochsTable };

/** The epoch a session was signed in under. Sessions from before the epochs are epoch 0. */
export function sessionEpochOf(data: SessionData): number {
  return typeof data.sessionEpoch === 'number' ? data.sessionEpoch : 0;
}

/** The session epoch of a user, as a SQL expression for a select on `users` (no row = 0). */
export const sessionEpochSql = sql<number>`COALESCE((SELECT epoch FROM user_session_epochs e WHERE e.user_id = users.id), 0)`;

/** Revokes every session of the user, in the caller's transaction; returns the new epoch. */
export async function bumpSessionEpoch(db: Database, userId: string): Promise<number> {
  const row = await db
    .withTables<EpochDb>()
    .insertInto('user_session_epochs')
    .values({ user_id: userId, epoch: 1 })
    .onConflict((oc) =>
      oc.column('user_id').doUpdateSet({
        epoch: sql<number>`user_session_epochs.epoch + 1`,
        updated_at: sql<Date>`NOW()`,
      }),
    )
    .returning('epoch')
    .executeTakeFirst();
  // The tokens a device replaced lose their running grace: they must not outlive the revocation.
  await endReplacedTokenGraces(db, userId);
  return row?.epoch ?? 0;
}

/** How long a sign-in or a checked password counts as a fresh re-authentication. */
export const REAUTH_FRESH_MS = 10 * 60 * 1000;

/** Records a re-authentication (a completed sign-in, or the current password checked) in the session. */
export function markReauthenticated(data: SessionData, now: number): void {
  data.reauthAt = now;
}

export function reauthenticatedRecently(data: SessionData, now: number): boolean {
  const at = typeof data.reauthAt === 'number' ? data.reauthAt : 0;
  return at <= now && now - at < REAUTH_FRESH_MS;
}
