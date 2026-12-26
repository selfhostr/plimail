import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { DroppedRow } from '../categories/carry.ts';
import { loadFolderRoles } from '../sync/exec/folderList.ts';
import { type InboxRule, type RuleMessage, ruleFromRow } from './evaluate.ts';

export type CandidateRow = {
  id: string;
  folder: string;
  uid: number;
  uidValidity: number | null;
  messageId: string | null;
  date: Date | null;
  message: RuleMessage;
};

export type ForwardReservation = { state: 'reserved'; id: string } | { state: 'sent' } | { state: 'pending' };

type Addr = { name?: string | null; email?: string | null };

function addresses(value: unknown): Addr[] {
  const list = typeof value === 'string' ? safeJson(value) : value;
  if (!Array.isArray(list)) return [];
  return list.filter((a): a is Addr => a !== null && typeof a === 'object');
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** The database side of the rules: what they read and the few columns they write. */
/** A body rule reads this much of the stored text: enough for any rule, bounded for every message. */
export const RULE_BODY_MAX = 100_000;

export function createRulesStore(db: Database) {
  return {
    async ownerOf(accountId: string): Promise<string | null> {
      const row = await db
        .selectFrom('email_accounts')
        .select('user_id')
        .where('id', '=', accountId)
        .executeTakeFirst();
      return row?.user_id ?? null;
    },

    async rules(userId: string, accountId: string): Promise<InboxRule[]> {
      const rows = await db
        .selectFrom('inbox_rules')
        .select(['id', 'condition_logic', 'conditions', 'actions', 'stop_processing'])
        .where('user_id', '=', userId)
        .where('enabled', '=', true)
        .where((eb) => eb.or([eb('account_id', 'is', null), eb('account_id', '=', accountId)]))
        .orderBy('priority', 'asc')
        .orderBy('created_at', 'asc')
        .execute();
      return rows.map(ruleFromRow);
    },

    async blockList(userId: string): Promise<Set<string>> {
      const rows = await db
        .selectFrom('block_list')
        .select('email_address')
        .where('user_id', '=', userId)
        .execute();
      return new Set(rows.map((r) => r.email_address.trim().toLowerCase()));
    },

    roles(accountId: string) {
      return loadFolderRoles(db, accountId);
    },

    async isAllMail(accountId: string, path: string): Promise<boolean> {
      const row = await db
        .selectFrom('folders')
        .select('special_use')
        .where('account_id', '=', accountId)
        .where('path', '=', path)
        .executeTakeFirst();
      return row?.special_use === '\\All';
    },

    /** The rows among `ids` still live in `folder` of the account (a row already moved or deleted is left out). */
    async candidates(accountId: string, folder: string, ids: readonly string[], withBody: boolean) {
      if (ids.length === 0) return [];
      const rows = await db
        .selectFrom('messages as m')
        .leftJoin('folders as f', (j) =>
          j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
        )
        .select([
          'm.id',
          'm.folder',
          'm.uid',
          'f.uid_validity',
          'm.message_id',
          'm.date',
          'm.from_email',
          'm.from_name',
          'm.to_addresses',
          'm.subject',
          'm.has_attachments',
          'm.is_read',
          'm.list_unsubscribe',
          'm.list_unsubscribe_post',
          'm.in_reply_to',
          'm.thread_references',
        ])
        .$if(withBody, (q) =>
          q.select(sql<string | null>`left(m.body_text, ${RULE_BODY_MAX})`.as('body_text')),
        )
        .where('m.account_id', '=', accountId)
        .where('m.folder', '=', folder)
        .where('m.id', '=', sql<string>`ANY(${[...ids]}::uuid[])`)
        .where((eb) => eb.or([eb('m.is_deleted', 'is', null), eb('m.is_deleted', '=', false)]))
        .execute();
      return rows.map((r): CandidateRow => {
        const headers: Record<string, string> = {};
        const put = (name: string, v: string | null) => {
          if (v) headers[name] = v;
        };
        put('message-id', r.message_id);
        put('subject', r.subject);
        put('in-reply-to', r.in_reply_to);
        put('references', r.thread_references);
        put('list-unsubscribe', r.list_unsubscribe);
        put('list-unsubscribe-post', r.list_unsubscribe_post);
        const body = (r as { body_text?: string | null }).body_text;
        return {
          id: r.id,
          folder: r.folder,
          uid: Number(r.uid),
          uidValidity: r.uid_validity === null ? null : Number(r.uid_validity),
          messageId: r.message_id,
          date: r.date ? new Date(r.date) : null,
          message: {
            fromEmail: r.from_email ?? '',
            fromName: r.from_name ?? '',
            to: addresses(r.to_addresses),
            subject: r.subject ?? '',
            hasAttachments: Boolean(r.has_attachments),
            isRead: Boolean(r.is_read),
            bodyText: body ?? '',
            headers,
          },
        };
      });
    },

    async markRead(id: string): Promise<void> {
      await db
        .updateTable('messages')
        .set({ is_read: true, read_changed_at: sql`now()` })
        .where('id', '=', id)
        .execute();
    },

    async star(id: string): Promise<void> {
      await db
        .updateTable('messages')
        .set({ is_starred: true, star_changed_at: sql`now()` })
        .where('id', '=', id)
        .execute();
    },

    async setCategory(id: string, category: string): Promise<void> {
      await db.updateTable('messages').set({ category }).where('id', '=', id).execute();
    },

    /**
     * The row follows its message to `dest`. Without a new UID (or into All Mail, which no sync keeps) the row
     * is dropped: the source UID may belong to another message there, and a sync of `dest` finds the real one.
     * Returns the dropped row's state, for that sync to give back.
     */
    async moved(
      accountId: string,
      id: string,
      dest: string,
      newUid: number | null,
      keep: boolean,
    ): Promise<DroppedRow | null> {
      return db.transaction().execute(async (trx) => {
        if (newUid === null || !keep) {
          const r = await trx
            .deleteFrom('messages')
            .where('id', '=', id)
            .returning([
              'message_id',
              'date',
              'category',
              'unsubscribed_at',
              'unsubscribe_state',
              'bcc_addresses',
            ])
            .executeTakeFirst();
          if (!r) return null;
          return {
            accountId,
            messageId: r.message_id,
            date: r.date === null ? null : new Date(r.date),
            category: r.category,
            unsubscribedAt: r.unsubscribed_at === null ? null : new Date(r.unsubscribed_at),
            unsubscribeState: r.unsubscribe_state,
            bccAddresses: r.bcc_addresses,
          };
        }
        await trx
          .deleteFrom('messages')
          .where('account_id', '=', accountId)
          .where('folder', '=', dest)
          .where('uid', '=', String(newUid))
          .where('id', '<>', id)
          .execute();
        await trx
          .updateTable('messages')
          .set({ folder: dest, uid: String(newUid) })
          .where('id', '=', id)
          .execute();
        return null;
      });
    },

    /** One forward per (rule, message): the old backend's ledger, shared with it. */
    async reserveForward(ruleId: string, messageRowId: string): Promise<ForwardReservation> {
      const inserted = await db
        .insertInto('inbox_rule_forwards')
        .values({ rule_id: ruleId, message_id: messageRowId })
        .onConflict((oc) => oc.columns(['rule_id', 'message_id']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (inserted) return { state: 'reserved', id: inserted.id };
      const existing = await db
        .selectFrom('inbox_rule_forwards')
        .select('status')
        .where('rule_id', '=', ruleId)
        .where('message_id', '=', messageRowId)
        .executeTakeFirst();
      return existing?.status === 'sent' ? { state: 'sent' } : { state: 'pending' };
    },

    async forwardSent(reservationId: string): Promise<void> {
      await db
        .updateTable('inbox_rule_forwards')
        .set({ status: 'sent', sent_at: sql`now()` })
        .where('id', '=', reservationId)
        .execute();
    },

    async releaseForward(reservationId: string): Promise<void> {
      await db
        .deleteFrom('inbox_rule_forwards')
        .where('id', '=', reservationId)
        .where('status', '=', 'pending')
        .execute();
    },
  };
}

export type RulesStore = ReturnType<typeof createRulesStore>;
