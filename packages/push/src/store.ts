import type { Database } from '@plimail/core';
import { sql } from 'kysely';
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

/** The database side of push, on the existing `push_subscriptions` table (same rows as the old backend). */
export class PushStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  /**
   * Refreshes the keys when the browser subscribes again with the same endpoint. A new endpoint past
   * MAX_PUSH_SUBSCRIPTIONS drops the user's oldest subscriptions, in the same transaction.
   */
  async upsert(userId: string, endpoint: string, p256dh: string, auth: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('push_subscriptions')
        .values({ user_id: userId, endpoint, p256dh, auth })
        .onConflict((oc) => oc.columns(['user_id', 'endpoint']).doUpdateSet({ p256dh, auth }))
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

  async list(userId: string): Promise<Subscription[]> {
    return this.db
      .selectFrom('push_subscriptions')
      .select(['id', 'endpoint', 'p256dh', 'auth'])
      .where('user_id', '=', userId)
      .orderBy('id')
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
    const row = await this.db
      .selectFrom('users')
      .select('preferences')
      .where('id', '=', userId)
      .executeTakeFirst();
    return notifyRulesOf(row?.preferences);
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

  /** Unread INBOX mail over the user's enabled accounts: the home screen badge. */
  async unreadCount(userId: string): Promise<number> {
    const row = await this.db
      .selectFrom('messages as m')
      .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
      .select((eb) => eb.fn.countAll<string>().as('total'))
      .where('a.user_id', '=', userId)
      .where('a.enabled', '=', true)
      .where('m.folder', '=', 'INBOX')
      .where('m.is_read', '=', false)
      .where('m.is_deleted', '=', false)
      .executeTakeFirstOrThrow();
    return Number(row.total);
  }
}
