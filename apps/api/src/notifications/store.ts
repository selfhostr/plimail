// Server notifications per user (specs/api/notifications.md): what the browser cannot see by itself, kept
// in `user_notifications`, announced on /ws as `notification`. Bounded: 30 days, 200 per user, and one
// unread line per (kind, ref, detail) a day so a rule failing on every new mail is said once.
import type { WsServerEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { type Generated, sql } from 'kysely';

export type UserNotificationsTable = {
  id: Generated<string>;
  user_id: string;
  kind: string;
  at: Generated<Date>;
  title: string;
  detail: string | null;
  account_id: string | null;
  ref: string | null;
  read: Generated<boolean>;
};
type NotifDb = { user_notifications: UserNotificationsTable };

export type NotificationKind = 'rule_failed' | 'ai_quota';
export type NewNotification = {
  kind: NotificationKind;
  title: string;
  detail?: string | null;
  accountId?: string | null;
  ref?: string | null;
};

export const KEEP_PER_USER = 200;
export const KEEP_DAYS = 30;
/** An unread notification equal to a new one (kind, ref, detail) younger than this absorbs it. */
export const REPEAT_WINDOW_HOURS = 24;
export const TITLE_MAX = 200;
export const DETAIL_MAX = 1000;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export class NotificationStore {
  readonly #db: Database;
  readonly #push: (userId: string, event: WsServerEvent) => void;
  readonly #log: Logger;

  constructor(db: Database, push: (userId: string, event: WsServerEvent) => void, log: Logger) {
    this.#db = db;
    this.#push = push;
    this.#log = log;
  }

  get #t() {
    return this.#db.withTables<NotifDb>();
  }

  /**
   * Adds a notification and announces it. A repeat of an unread one from the last 24 hours only moves its
   * time (no new line, no event). Returns the id, or null when it was a repeat.
   */
  async add(userId: string, n: NewNotification): Promise<string | null> {
    const detail = n.detail ? clip(n.detail, DETAIL_MAX) : null;
    const ref = n.ref ?? null;
    const repeat = await this.#t
      .updateTable('user_notifications')
      .set({ at: sql<Date>`NOW()` })
      .where('user_id', '=', userId)
      .where('kind', '=', n.kind)
      .where('read', '=', false)
      .where(sql<boolean>`ref IS NOT DISTINCT FROM ${ref}`)
      .where(sql<boolean>`detail IS NOT DISTINCT FROM ${detail}`)
      .where(sql<boolean>`at > NOW() - make_interval(hours => ${REPEAT_WINDOW_HOURS})`)
      .returning('id')
      .executeTakeFirst();
    if (repeat) return null;
    const row = await this.#t
      .insertInto('user_notifications')
      .values({
        user_id: userId,
        kind: n.kind,
        title: clip(n.title, TITLE_MAX),
        detail,
        account_id: n.accountId ?? null,
        ref,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.prune(userId);
    this.#push(userId, { type: 'notification', id: row.id, kind: n.kind });
    return row.id;
  }

  /** Same as `add`, never throws: a notification that cannot be stored is logged. */
  addQuietly(userId: string, n: NewNotification): void {
    this.add(userId, n).catch((err: unknown) =>
      this.#log.warn({ err, kind: n.kind }, 'notification not stored'),
    );
  }

  async prune(userId: string): Promise<void> {
    await this.#t
      .deleteFrom('user_notifications')
      .where('user_id', '=', userId)
      .where((eb) =>
        eb.or([
          eb('at', '<', sql<Date>`NOW() - make_interval(days => ${KEEP_DAYS})`),
          eb(
            'id',
            'not in',
            eb
              .selectFrom('user_notifications')
              .select('id')
              .where('user_id', '=', userId)
              .orderBy('at', 'desc')
              .orderBy('id', 'desc')
              .limit(KEEP_PER_USER),
          ),
        ]),
      )
      .execute();
  }

  async list(userId: string, limit: number) {
    const rows = await this.#t
      .selectFrom('user_notifications')
      .selectAll()
      .where('user_id', '=', userId)
      .where('at', '>=', sql<Date>`NOW() - make_interval(days => ${KEEP_DAYS})`)
      .orderBy('at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit)
      .execute();
    const unread = await this.#t
      .selectFrom('user_notifications')
      .select(sql<number>`COUNT(*)::int`.as('n'))
      .where('user_id', '=', userId)
      .where('read', '=', false)
      .where('at', '>=', sql<Date>`NOW() - make_interval(days => ${KEEP_DAYS})`)
      .executeTakeFirst();
    return {
      notifications: rows.map((r) => ({
        id: r.id,
        kind: r.kind as NotificationKind,
        at: new Date(r.at).toISOString(),
        title: r.title,
        detail: r.detail,
        accountId: r.account_id,
        ref: r.ref,
        read: r.read,
      })),
      unread: unread?.n ?? 0,
    };
  }

  async markRead(userId: string, ids: string[] | 'all'): Promise<void> {
    let q = this.#t.updateTable('user_notifications').set({ read: true }).where('user_id', '=', userId);
    if (ids !== 'all') q = q.where('id', 'in', ids);
    await q.execute();
  }

  async clear(userId: string): Promise<void> {
    await this.#t.deleteFrom('user_notifications').where('user_id', '=', userId).execute();
  }
}

/** What a rule problem says to the user, in English like the rest of the server's messages. */
const RULE_DETAIL: Record<string, (detail: string | null) => string> = {
  unsafe_regex: (d) => `Its pattern ${d ? `"${d}" ` : ''}could take too long to run, so the rule is skipped.`,
  too_many_regex: () => 'Too many patterns across your rules: this rule is skipped.',
  move_failed: (d) => `The message could not be moved${d ? ` to "${d}"` : ''}: it stayed in the inbox.`,
  forward_unavailable: () => 'Forwarding is not available on this server: the message stayed in the inbox.',
};

/**
 * The engine's `onRuleProblem` hook (`@plimail/imap` RuleProblem): the rule's owner gets a `rule_failed`
 * notification titled with the rule's name. Never throws, never awaited by the engine.
 */
export function ruleProblemNotifier(db: Database, store: NotificationStore, log: Logger) {
  return (p: { accountId: string; ruleId: string; kind: string; detail: string | null }): void => {
    void (async () => {
      const rule = await db
        .selectFrom('inbox_rules')
        .select(['user_id', 'name'])
        .where('id', '=', p.ruleId)
        .executeTakeFirst();
      if (!rule) return;
      const say = RULE_DETAIL[p.kind] ?? (() => 'The rule could not run.');
      await store.add(rule.user_id, {
        kind: 'rule_failed',
        title: rule.name || 'Inbox rule',
        detail: say(p.detail),
        accountId: p.accountId,
        ref: p.ruleId,
      });
    })().catch((err: unknown) => log.warn({ err, ruleId: p.ruleId }, 'rule problem not notified'));
  };
}
