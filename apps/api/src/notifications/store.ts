// Server notifications per user (specs/api/notifications.md): what the browser cannot see by itself, kept
// in `user_notifications`, announced on /ws as `notification`. Bounded: 30 days, 200 per user, and one
// unread line per (kind, ref, detail) so a rule failing on every new mail is said once until it is read.
import type { WsServerEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { type Generated, sql } from 'kysely';
import { background } from '../background.ts';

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

export type NotificationKind = 'rule_failed' | 'ai_quota' | 'new_sign_in' | 'security' | 'calendar_share';
export type NewNotification = {
  kind: NotificationKind;
  title: string;
  detail?: string | null;
  accountId?: string | null;
  ref?: string | null;
};

export const KEEP_PER_USER = 200;
export const KEEP_DAYS = 30;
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
   * Adds a notification and announces it. A repeat of an unread one (same kind, ref and detail) only moves
   * its time (no new line, no event). Returns the id, or null when it was a repeat.
   */
  async add(userId: string, n: NewNotification): Promise<string | null> {
    const detail = n.detail ? clip(n.detail, DETAIL_MAX) : null;
    const ref = n.ref ?? null;
    // An expired line must not absorb a new one: drop the user's expired lines first.
    await this.#t
      .deleteFrom('user_notifications')
      .where('user_id', '=', userId)
      .where('at', '<', sql<Date>`NOW() - make_interval(days => ${KEEP_DAYS})`)
      .execute();
    // One statement against the partial unique index: concurrent adds of the same problem make one line.
    const { rows } = await sql<{ id: string; inserted: boolean }>`
      INSERT INTO user_notifications (user_id, kind, title, detail, account_id, ref)
      VALUES (${userId}, ${n.kind}, ${clip(n.title, TITLE_MAX)}, ${detail}, ${n.accountId ?? null}, ${ref})
      ON CONFLICT (user_id, kind, (coalesce(ref, '')), (md5(coalesce(detail, '')))) WHERE NOT read
      DO UPDATE SET at = NOW(), title = EXCLUDED.title, account_id = EXCLUDED.account_id
      RETURNING id, (xmax = 0) AS inserted`.execute(this.#db);
    const row = rows[0];
    if (!row?.inserted) return null;
    await this.prune(userId);
    this.#push(userId, { type: 'notification', id: row.id, kind: n.kind });
    return row.id;
  }

  /** Same as `add`, never throws: a notification that cannot be stored is logged. */
  addQuietly(userId: string, n: NewNotification): void {
    // Tracked as background work: shutdown (and the tests) wait for it before the pool closes.
    void background(this.add(userId, n)).catch((err: unknown) =>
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

type RuleMail = { id: string; subject: string; from: string };

/** What a rule problem says to the user, in English like the rest of the server's messages. */
const RULE_DETAIL: Record<string, (detail: string | null, message?: RuleMail) => string> = {
  unsafe_regex: (d) => `Its pattern ${d ? `"${d}" ` : ''}could take too long to run, so the rule is skipped.`,
  too_many_regex: () => 'Too many patterns across your rules: this rule is skipped.',
  move_failed: (d) => `The message could not be moved${d ? ` to "${d}"` : ''}: it stayed in the inbox.`,
  forward_unavailable: () => 'Forwarding is not available on this server: the message stayed in the inbox.',
  forward_automated: () =>
    'An automatic message (newsletter, notification) is not forwarded: it stayed in the inbox.',
  forward_maybe_sent: (_, m) =>
    `The mail server did not confirm ${m ? `the forward of "${clip(m.subject || '(no subject)', 200)}" from ${clip(m.from, 200)}` : 'this forward'}: it may have gone out. It is not sent again, and the message stayed in the inbox.`,
  forward_capped: () =>
    'This rule reached its limit of forwards for an hour: the messages not forwarded stayed in the inbox.',
};

/**
 * The engine's `onRuleProblem` hook (`@plimail/imap` RuleProblem): the rule's owner gets a `rule_failed`
 * notification titled with the rule's name. Never throws, never awaited by the engine.
 */
export function ruleProblemNotifier(db: Database, store: NotificationStore, log: Logger) {
  return (p: {
    accountId: string;
    ruleId: string;
    kind: string;
    detail: string | null;
    message?: RuleMail;
  }): void => {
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
        detail: say(p.detail, p.message),
        accountId: p.accountId,
        // A problem of one mail has a line of its own: two mails with the same subject are two (see `add`).
        ref: p.message ? `${p.ruleId}:${p.message.id}` : p.ruleId,
      });
    })().catch((err: unknown) => log.warn({ err, ruleId: p.ruleId }, 'rule problem not notified'));
  };
}
