// Deleting a user and everything Plimail holds for them (specs/api/auth.md#account-deletion). The admin's deletion
// and the user's own one, which a background tick runs once its grace period is over, are the same function.
// Their mail and DAV servers keep what they hold, except the filters and the reply Plimail put there: those are
// stopped, since nobody could stop them from Plimail afterwards.
import type { DB } from '@plimail/core';
import { type Kysely, sql } from 'kysely';
import type { AppDeps } from '../env.ts';
import { cutBots } from '../routes/chatBots.ts';
import { appSieve } from '../sieve/accountSieve.ts';
import { mayHaveServerFilters, repliesOnServer, stopServerFilters } from '../sieve/stopServerFilters.ts';
import { logAuthEvent } from './events.ts';

/** How long a user's own deletion waits, during which the account works and the deletion can be cancelled. */
export const ACCOUNT_DELETION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
/** How often main.ts looks for deletions that are due. */
export const ACCOUNT_DELETION_TICK_MS = 10 * 60 * 1000;
/** Deletions run by one tick, one after the other; the rest wait for the next. */
const PER_TICK = 20;

export type DeletionDeps = Pick<
  AppDeps,
  'db' | 'log' | 'auth' | 'sessions' | 'hub' | 'oauth' | 'rooms' | 'botPolls' | 'mailAccounts' | 'sieve'
>;

/**
 * Whether an administrator other than `userId` stays: one whose own deletion is not pending. Without one, the
 * instance would be left with nobody to run it.
 */
export async function otherAdminRemains(db: Kysely<DB>, userId: string): Promise<boolean> {
  const { rows } = await sql<{ id: string }>`
    SELECT u.id FROM users u
     WHERE u.is_admin AND u.id <> ${userId}::uuid
       AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)
     LIMIT 1`.execute(db);
  return rows.length > 0;
}

/**
 * Locks every administrator's row, always in the same order, so that two requests that each leave the server to the
 * other's administrator come one after the other. Their ids, as they are once the lock is held.
 */
export async function lockAdmins(trx: Kysely<DB>): Promise<string[]> {
  const rows = await trx
    .selectFrom('users')
    .select('id')
    .where('is_admin', '=', true)
    .orderBy('id')
    .forUpdate()
    .execute();
  return rows.map((r) => r.id);
}

/**
 * Whether `actorId` may still take `targetId`'s role or account away: still an administrator now that the rows are
 * locked. Since nobody does it to themselves here, one administrator always remains.
 */
export async function stillAdmin(trx: Kysely<DB>, actorId: string): Promise<boolean> {
  return (await lockAdmins(trx)).includes(actorId);
}

export type DeleteOutcome =
  | { outcome: 'deleted'; username: string }
  | { outcome: 'gone' }
  /** Only with `due`: the user is the last administrator, nothing was deleted. */
  | { outcome: 'last_admin'; username: string }
  /** Only with `due`: the deletion was cancelled, or is not due yet. */
  | { outcome: 'not_due' }
  /** Only with `by`: that administrator no longer is one, nothing was deleted. */
  | { outcome: 'not_admin' };

/**
 * Deletes the user. Their mail accounts are stopped first (stopping looks them up), then the user row goes in one
 * transaction and the `ON DELETE CASCADE` of every table takes the rest; then their sessions are ended and their
 * sockets closed, and their Google grants revoked. The chat bots they made are disabled first (they know their tokens),
 * as when they leave the organisation.
 *
 * `due` is the tick's: the user's pending deletion must still be there and due at that time (it is locked, so a
 * cancellation that commits first wins), and the user must not be the last administrator. `by` is the administrator
 * who deletes someone else: still one when it happens, so two of them cannot remove each other.
 */
export async function deleteUserAccount(
  deps: DeletionDeps,
  userId: string,
  opts: { due?: Date; by?: string } = {},
): Promise<DeleteOutcome> {
  const { db, log } = deps;
  const user = await db
    .selectFrom('users')
    .select(['username', 'is_admin'])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user) return { outcome: 'gone' };
  const { username } = user;
  if (opts.due && user.is_admin && !(await otherAdminRemains(db, userId))) {
    return { outcome: 'last_admin', username };
  }
  // The Google grants are read before the cascade removes the accounts, and revoked after (oauth/service.ts).
  const revoke = await deps.oauth?.prepareRevokeUser(userId).catch((err) => {
    log.warn({ err, userId }, 'OAuth grants not read before the user delete');
    return null;
  });
  const stopFilters = await prepareStopFilters(deps, userId).catch((err) => {
    log.warn(
      { err, userId },
      'mail accounts not read before the user delete: server filters left as they are',
    );
    return null;
  });
  await deps.auth.mail.disconnectUser(userId);
  const done = await deleteUserRow(db, userId, opts).catch((err: unknown) => {
    // The account stays: its mail accounts must not stay stopped behind a failed delete.
    deps.auth.mail.connectUser(userId);
    throw err;
  });
  if (typeof done === 'string') {
    // The account stays: its mail accounts run again.
    if (done !== 'gone') deps.auth.mail.connectUser(userId);
    return done === 'last_admin' ? { outcome: done, username } : { outcome: done };
  }
  await deps.sessions.destroyUser(userId);
  deps.hub.closeUser(userId);
  for (const [orgId, botIds] of done.bots) {
    await cutBots(deps, orgId, botIds).catch((err) => log.warn({ err }, 'bots of a deleted account not cut'));
  }
  // The account is gone, and so is its membership: whoever it was in a voice room is disconnected.
  void deps.rooms
    ?.recheck()
    .catch((err) => log.warn({ err }, 'voice rooms not checked after an account deletion'));
  if (revoke) void revoke();
  if (stopFilters) void stopFilters();
  return { outcome: 'deleted', username };
}

/**
 * Reads the user's mail accounts, and returns what stops their filters and replies once the rows are gone: in the
 * background, one server after the other, each outcome in the log.
 */
async function prepareStopFilters(deps: DeletionDeps, userId: string): Promise<() => Promise<void>> {
  const accounts = (await deps.mailAccounts.store.list(userId)).filter(mayHaveServerFilters);
  const known = await Promise.all(accounts.map((a) => repliesOnServer(deps.db, a.id)));
  return async () => {
    const d = { sieve: appSieve(deps), log: deps.log };
    for (const [i, account] of accounts.entries()) await stopServerFilters(d, account, known[i] === true);
  };
}

/** The user row, under the checks of `due` (see deleteUserAccount), in one transaction; the bots disabled, by org. */
function deleteUserRow(db: Kysely<DB>, userId: string, { due, by }: { due?: Date; by?: string }) {
  return db.transaction().execute(async (trx) => {
    if (by && !(await stillAdmin(trx, by))) return 'not_admin' as const;
    if (due) {
      const pending = await sql`
        SELECT user_id FROM account_deletions
         WHERE user_id = ${userId}::uuid AND scheduled_for <= ${due}
         FOR UPDATE`.execute(trx);
      if (pending.rows.length === 0) return 'not_due' as const;
      // Every admin row locked: two admins due at once are not both deleted.
      const admins = await lockAdmins(trx);
      if (admins.includes(userId) && !(await otherAdminRemains(trx, userId))) {
        return 'last_admin' as const;
      }
    }
    // Held first: a bot being made at this moment is either seen below, or not made.
    await trx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().execute();
    const { rows } = await sql<{ id: string; org_id: string }>`UPDATE chat_bots SET enabled = FALSE
      WHERE created_by = ${userId}::uuid AND enabled RETURNING id, org_id`.execute(trx);
    const gone = await trx.deleteFrom('users').where('id', '=', userId).returning('id').execute();
    if (gone.length === 0) return 'gone' as const;
    const bots = new Map<string, string[]>();
    for (const b of rows) bots.set(b.org_id, [...(bots.get(b.org_id) ?? []), b.id]);
    return { bots };
  });
}

/**
 * The tick: deletes the accounts whose grace period is over, oldest first. A failure is logged and the deletion
 * tried again at the next tick; the last administrator's is cancelled instead (logged and in `auth_events`).
 */
export async function runDueAccountDeletions(deps: DeletionDeps): Promise<number> {
  const due = new Date(deps.auth.now());
  const { rows } = await sql<{ user_id: string }>`
    SELECT user_id FROM account_deletions WHERE scheduled_for <= ${due}
     ORDER BY scheduled_for LIMIT ${PER_TICK}`.execute(deps.db);
  let deleted = 0;
  for (const { user_id: userId } of rows) {
    try {
      const r = await deleteUserAccount(deps, userId, { due });
      if (r.outcome === 'deleted') {
        deleted++;
        deps.log.info({ userId }, 'account deleted at the request of its user');
        // The row is gone: the event names the user, like the admin's deletion.
        void logAuthEvent(deps.db, deps.log, 'account_deleted', {
          username: r.username,
          userId: null,
          actorUsername: r.username,
          success: true,
        });
      } else if (r.outcome === 'last_admin') {
        await sql`DELETE FROM account_deletions WHERE user_id = ${userId}::uuid`.execute(deps.db);
        deps.log.warn(
          { userId },
          'scheduled account deletion cancelled: the user is the last administrator of the instance',
        );
        void logAuthEvent(deps.db, deps.log, 'account_deletion_cancelled', {
          username: r.username,
          userId,
          actorUsername: 'system',
          success: true,
        });
      }
    } catch (err) {
      deps.log.error({ err, userId }, 'scheduled account deletion failed, tried again at the next tick');
    }
  }
  return deleted;
}
