// Session epoch (specs/api/auth.md#session-epoch): `users.session_epoch` counts how many times every
// session of a user was revoked (password change, reset, admin password set). Each sign-in copies it
// into the session, and requireAuth and the WebSocket refuse a session whose copy is behind. So a
// session row that an in-flight request writes back after the revocation stays dead.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { SessionData } from '../session.ts';

type EpochDb = { users: { id: string; session_epoch: number } };

/** The epoch a session was signed in under. Sessions from before the column are epoch 0. */
export function sessionEpochOf(data: SessionData): number {
  return typeof data.sessionEpoch === 'number' ? data.sessionEpoch : 0;
}

/** Revokes every session of the user, in the caller's transaction; returns the new epoch. */
export async function bumpSessionEpoch(db: Database, userId: string): Promise<number> {
  const row = await db
    .withTables<EpochDb>()
    .updateTable('users')
    .set({ session_epoch: sql<number>`session_epoch + 1` })
    .where('id', '=', userId)
    .returning('session_epoch')
    .executeTakeFirst();
  return row?.session_epoch ?? 0;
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
