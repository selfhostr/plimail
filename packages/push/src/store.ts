import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import {
  type PushSignIn,
  sessionExists,
  sessionHash,
  sessionSignInValid,
  tokenSignInValid,
} from './devices.ts';
import { type NotifyRules, notifyRulesOf, type ThreadIds } from './rules.ts';

export type Subscription = { id: number; endpoint: string; p256dh: string; auth: string };
export type AccountAlertState = {
  userId: string;
  muted: boolean;
  enabled: boolean;
  folders: string[];
  /** Where it notifies while it is not muted; absent: everywhere. */
  places?: 'all' | 'computer' | 'phone';
};

/** The IMAP paths that push, from `account_notification_folders` (no row = INBOX only, the old behaviour). */
const NOTIFICATION_FOLDERS = sql<
  string[]
>`COALESCE((SELECT folders FROM account_notification_folders n WHERE n.account_id = email_accounts.id), ARRAY['INBOX']::text[])`.as(
  'notification_folders',
);

/** Where the account notifies while it is not muted (`account_notification_places`, no row = everywhere). */
const NOTIFICATION_PLACES = sql<
  'all' | 'computer' | 'phone'
>`COALESCE((SELECT places FROM account_notification_places p WHERE p.account_id = email_accounts.id), 'all')`.as(
  'notification_places',
);

/**
 * Browser subscriptions kept per user: each new mail fans out to every one, and a browser that subscribes
 * again after clearing its data adds a row without removing the old. Past it the oldest is dropped.
 */
export const MAX_PUSH_SUBSCRIPTIONS = 20;

/** SQL on a subscription `p` and its `push_subscription_sign_ins` row `b`: its sign-in still holds. Never NULL. */
const SIGN_IN_VALID = sql<boolean>`CASE
  WHEN b.device_token_id IS NOT NULL THEN ${tokenSignInValid(sql`p.user_id`, sql`b.device_token_id`)}
  WHEN b.session_hash IS NOT NULL THEN ${sessionSignInValid(sql`p.user_id`, sql`b.session_hash`)}
  WHEN b.legacy_until > NOW() THEN
    EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = p.user_id AND s.expires_at > NOW())
  ELSE false END`;

/** SQL on the same two: when not valid, it can never hold again (a session behind the epoch may still move to it). */
const SIGN_IN_ENDED = sql<boolean>`(b.session_hash IS NULL OR NOT ${sessionExists(sql`p.user_id`, sql`b.session_hash`)})`;

/**
 * The database side of push, on the existing `push_subscriptions` table (same rows as the old backend). The sign-in
 * each one belongs to is in `push_subscription_sign_ins` (migration 0104): a subscription pushes only while it lasts.
 */
export class PushStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  /**
   * Refreshes the keys when the browser subscribes again with the same endpoint. A new endpoint past
   * MAX_PUSH_SUBSCRIPTIONS drops the user's oldest subscriptions, in the same transaction.
   */
  async upsert(
    userId: string,
    endpoint: string,
    p256dh: string,
    auth: string,
    signIn: PushSignIn,
  ): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { id } = await trx
        .insertInto('push_subscriptions')
        .values({ user_id: userId, endpoint, p256dh, auth })
        .onConflict((oc) => oc.columns(['user_id', 'endpoint']).doUpdateSet({ p256dh, auth }))
        .returning('id')
        .executeTakeFirstOrThrow();
      const owner = {
        device_token_id: 'deviceTokenId' in signIn ? signIn.deviceTokenId : null,
        session_hash: 'sessionId' in signIn ? sessionHash(signIn.sessionId) : null,
        legacy_until: null,
      };
      await trx
        .insertInto('push_subscription_sign_ins')
        .values({ subscription_id: id, ...owner })
        .onConflict((oc) => oc.column('subscription_id').doUpdateSet(owner))
        .execute();
      await trx
        .deleteFrom('push_subscriptions')
        .where('user_id', '=', userId)
        .where(
          'id',
          'not in',
          trx
            .selectFrom('push_subscriptions')
            .select('id')
            .where('user_id', '=', userId)
            .orderBy('id', 'desc')
            .limit(MAX_PUSH_SUBSCRIPTIONS),
        )
        .execute();
    });
  }

  async remove(userId: string, endpoint: string): Promise<void> {
    await this.db
      .deleteFrom('push_subscriptions')
      .where('user_id', '=', userId)
      .where('endpoint', '=', endpoint)
      .execute();
  }

  async removeIds(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.deleteFrom('push_subscriptions').where('id', 'in', ids).execute();
  }

  /** Whether the user has a subscription on this endpoint. */
  async has(userId: string, endpoint: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('push_subscriptions')
      .select('id')
      .where('user_id', '=', userId)
      .where('endpoint', '=', endpoint)
      .executeTakeFirst();
    return !!row;
  }

  /** The subscriptions to send to, `lists` for one user. */
  async list(userId: string): Promise<Subscription[]> {
    return (await this.lists([userId])).get(userId) ?? [];
  }

  /**
   * The subscriptions to send to, of many users in one query: those whose sign-in still holds; a user without one is
   * absent. The only reading a send may use. The others are deleted here, except one whose session is there under an
   * older epoch: a password change writes the new epoch, then moves its own session to it. One from before the sign-ins
   * were recorded holds until `legacy_until`, while its user has a session at all.
   */
  async lists(userIds: readonly string[]): Promise<Map<string, Subscription[]>> {
    const out = new Map<string, Subscription[]>();
    if (userIds.length === 0) return out;
    const { rows } = await sql<Subscription & { user_id: string; valid: boolean; ended: boolean }>`
      SELECT p.user_id, p.id, p.endpoint, p.p256dh, p.auth,
        ${SIGN_IN_VALID} AS valid, ${SIGN_IN_ENDED} AS ended
      FROM push_subscriptions p LEFT JOIN push_subscription_sign_ins b ON b.subscription_id = p.id
      WHERE p.user_id = ANY(${[...userIds]}::uuid[])
      ORDER BY p.id`.execute(this.db);
    await this.removeEnded(rows.filter((r) => !r.valid && r.ended).map((r) => r.id));
    for (const { user_id, valid, ended: _ended, ...sub } of rows) {
      if (valid) out.set(user_id, [...(out.get(user_id) ?? []), sub]);
    }
    return out;
  }

  /**
   * Deletes these, read as ended, unless their browser registered them again meanwhile: once the rows are held (a
   * registration writes the row too), a statement of its own looks at the sign-in again.
   */
  private async removeEnded(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM push_subscriptions WHERE id = ANY(${ids}::int[]) ORDER BY id FOR UPDATE`.execute(
        trx,
      );
      await sql`
        DELETE FROM push_subscriptions WHERE id IN (
          SELECT p.id FROM push_subscriptions p LEFT JOIN push_subscription_sign_ins b ON b.subscription_id = p.id
          WHERE p.id = ANY(${ids}::int[]) AND NOT ${SIGN_IN_VALID} AND ${SIGN_IN_ENDED})`.execute(trx);
    });
  }

  /** The subscriptions these cookie sessions made, once they ended. */
  async removeForSessions(sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    await this.db
      .deleteFrom('push_subscriptions')
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('push_subscription_sign_ins')
          .select('subscription_id')
          .where('session_hash', 'in', sessionIds.map(sessionHash)),
      )
      .execute();
  }

  /**
   * The user's subscriptions with no sign-in on record (from before migration 0104): when one of their sign-ins is
   * ended on purpose, any of these may be its own. The browsers still signed in register again when Plimail opens.
   */
  async removeLegacy(userId: string): Promise<void> {
    await this.db
      .deleteFrom('push_subscriptions')
      .where('user_id', '=', userId)
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('push_subscription_sign_ins')
          .select('subscription_id')
          .where('legacy_until', 'is not', null),
      )
      .execute();
  }

  /** Read fresh on every push: a mute applies without a reconnect (#762). Null when the account is gone. */
  async accountState(accountId: string): Promise<AccountAlertState | null> {
    const row = await this.db
      .selectFrom('email_accounts')
      .select(['user_id', 'notifications_muted', 'enabled'])
      .select([NOTIFICATION_FOLDERS, NOTIFICATION_PLACES])
      .where('id', '=', accountId)
      .executeTakeFirst();
    if (!row) return null;
    return {
      userId: row.user_id,
      muted: row.notifications_muted,
      enabled: row.enabled !== false,
      folders: row.notification_folders,
      places: row.notification_places,
    };
  }

  /** The user's notification rules from `users.preferences`, read fresh on every push like the mute. */
  async notifyRules(userId: string): Promise<NotifyRules> {
    return (await this.notifyRulesOfUsers([userId])).get(userId) ?? notifyRulesOf(undefined);
  }

  /** `notifyRules` of many users in one query; an unknown user is absent. */
  async notifyRulesOfUsers(userIds: readonly string[]): Promise<Map<string, NotifyRules>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.db
      .selectFrom('users')
      .select(['id', 'preferences'])
      .where('id', 'in', [...userIds])
      .execute();
    return new Map(rows.map((r) => [r.id, notifyRulesOf(r.preferences)]));
  }

  /**
   * The folder's `special_use` (`\\Junk`, `\\Trash`...), null when it has none or is not synced yet. The
   * important-sender override never applies in Junk or Trash (`rules.ts#vipOverrideApplies`).
   */
  async folderSpecialUse(accountId: string, path: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('folders')
      .select('special_use')
      .where('account_id', '=', accountId)
      .where('path', '=', path)
      .executeTakeFirst();
    return row?.special_use ?? null;
  }

  /** The thread ids of messages (`messages.id`), to match them against muted threads. Unknown ids are left out. */
  async threadIds(ids: string[]): Promise<Map<string, ThreadIds>> {
    const out = new Map<string, ThreadIds>();
    const uuids = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    if (uuids.length === 0) return out;
    const rows = await this.db
      .selectFrom('messages')
      .select(['id', 'thread_key', 'thread_id', 'message_id'])
      .where('id', 'in', uuids)
      .execute();
    for (const r of rows) {
      out.set(r.id, { threadKey: r.thread_key, threadId: r.thread_id, messageId: r.message_id });
    }
    return out;
  }

  /** The message's snippet (`messages.snippet`, plain text), null when it has none yet or is unknown. */
  async snippet(id: string): Promise<string | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const row = await this.db
      .selectFrom('messages')
      .select('snippet')
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.snippet || null;
  }

  /** Whether one of these messages is still there and unread: false, and a late push has nothing left to announce. */
  async anyUnread(ids: string[]): Promise<boolean> {
    const uuids = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    if (uuids.length < ids.length) return true;
    const row = await this.db
      .selectFrom('messages')
      .select('id')
      .where('id', 'in', uuids)
      .where('is_read', '=', false)
      .where('is_deleted', '=', false)
      .limit(1)
      .executeTakeFirst();
    return !!row;
  }

  /** Unread INBOX mail over the user's enabled accounts: the home screen badge. */
  async unreadCount(userId: string): Promise<number> {
    return (await this.unreadCounts([userId])).get(userId) ?? 0;
  }

  /** `unreadCount` of many users in one query; absent: 0. */
  async unreadCounts(userIds: readonly string[]): Promise<Map<string, number>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.db
      .selectFrom('messages as m')
      .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
      .select((eb) => ['a.user_id', eb.fn.countAll<string>().as('total')])
      .where('a.user_id', 'in', [...userIds])
      .where('a.enabled', '=', true)
      .where('m.folder', '=', 'INBOX')
      .where('m.is_read', '=', false)
      .where('m.is_deleted', '=', false)
      .groupBy('a.user_id')
      .execute();
    return new Map(rows.map((r) => [r.user_id, Number(r.total)]));
  }
}
