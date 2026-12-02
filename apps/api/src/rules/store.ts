// The database side of the rules and block list routes (specs/api/rules.md), on the current schema:
// `inbox_rules`, `block_list`, and the reads of `email_accounts`, `folders` and `messages` they need.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { RunnerMessage, RunnerRule } from './runner.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** The columns a rule is written with. */
export type RuleFields = {
  name: string;
  accountId: string | null;
  enabled: boolean;
  stopProcessing: boolean;
  conditionLogic: 'AND' | 'OR';
  conditions: unknown[];
  actions: unknown[];
};

/** A stored rule → what the engine evaluates. Malformed actions are dropped, as `ruleFromRow` does. */
export function runnerRule(row: {
  id: string;
  condition_logic: string;
  conditions: unknown;
  actions: unknown;
  stop_processing: boolean;
}): RunnerRule {
  const actions: Array<{ type: string; value: string }> = [];
  if (Array.isArray(row.actions)) {
    for (const a of row.actions) {
      if (a === null || typeof a !== 'object') continue;
      const { type, value } = a as { type?: unknown; value?: unknown };
      if (typeof type === 'string') actions.push({ type, value: typeof value === 'string' ? value : '' });
    }
  }
  return {
    id: row.id,
    conditionLogic: row.condition_logic,
    conditions: Array.isArray(row.conditions) ? row.conditions : [],
    actions,
    stopProcessing: row.stop_processing,
  };
}

function addresses(value: unknown): Array<{ name: string; email: string }> {
  let list = value;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((a): a is Record<string, unknown> => a !== null && typeof a === 'object')
    .map((a) => ({
      email: String(a.address ?? a.email ?? ''),
      name: String(a.name ?? ''),
    }));
}

export function createRulesStore(db: Database) {
  const ruleColumns = (f: RuleFields) => ({
    name: f.name,
    account_id: f.accountId,
    enabled: f.enabled,
    stop_processing: f.stopProcessing,
    condition_logic: f.conditionLogic,
    conditions: JSON.stringify(f.conditions),
    actions: JSON.stringify(f.actions),
  });

  return {
    listRules(userId: string) {
      return db
        .selectFrom('inbox_rules')
        .selectAll()
        .where('user_id', '=', userId)
        .orderBy('priority', 'asc')
        .orderBy('created_at', 'asc')
        .execute();
    },

    /** Conditions of the user's enabled rules, except the rule `exceptId` (the one being changed). */
    async enabledConditions(userId: string, exceptId: string | null): Promise<unknown[]> {
      const rows = await db
        .selectFrom('inbox_rules')
        .select('conditions')
        .where('user_id', '=', userId)
        .where('enabled', '=', true)
        .$if(exceptId !== null && isUuid(exceptId), (q) => q.where('id', '<>', exceptId as string))
        .execute();
      return rows.map((r) => r.conditions);
    },

    async ownsAccount(userId: string, accountId: string): Promise<boolean> {
      if (!isUuid(accountId)) return false;
      const row = await db
        .selectFrom('email_accounts')
        .select('id')
        .where('id', '=', accountId)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      return row !== undefined;
    },

    /** False only when the account lists folders and `path` is none of them. */
    async folderKnown(accountId: string, path: string): Promise<boolean> {
      const row = await db
        .selectFrom('folders')
        .select([
          (eb) => eb.fn.countAll<string>().as('total'),
          (eb) => eb.fn.countAll<string>().filterWhere('path', '=', path).as('match'),
        ])
        .where('account_id', '=', accountId)
        .executeTakeFirstOrThrow();
      return Number(row.total) === 0 || Number(row.match) > 0;
    },

    async insertRule(userId: string, fields: RuleFields) {
      return db.transaction().execute(async (trx) => {
        const { n } = await trx
          .selectFrom('inbox_rules')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('user_id', '=', userId)
          .executeTakeFirstOrThrow();
        return trx
          .insertInto('inbox_rules')
          .values({ user_id: userId, priority: Number(n), ...ruleColumns(fields) })
          .returningAll()
          .executeTakeFirstOrThrow();
      });
    },

    updateRule(userId: string, id: string, fields: RuleFields) {
      if (!isUuid(id)) return Promise.resolve(undefined);
      return db
        .updateTable('inbox_rules')
        .set({ ...ruleColumns(fields), updated_at: sql`NOW()` })
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .returningAll()
        .executeTakeFirst();
    },

    async deleteRule(userId: string, id: string): Promise<boolean> {
      if (!isUuid(id)) return false;
      const row = await db
        .deleteFrom('inbox_rules')
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .returning('id')
        .executeTakeFirst();
      return row !== undefined;
    },

    /** Sets `priority` = index for every id; false (and nothing changed) unless each id is one of the user's rules, once. */
    async reorder(userId: string, ids: readonly string[]): Promise<boolean> {
      if (!ids.every(isUuid) || new Set(ids.map((i) => i.toLowerCase())).size !== ids.length) return false;
      if (ids.length === 0) return true;
      return db.transaction().execute(async (trx) => {
        const owned = await trx
          .selectFrom('inbox_rules')
          .select('id')
          .where('user_id', '=', userId)
          .where('id', 'in', [...ids])
          .execute();
        if (owned.length !== ids.length) return false;
        for (const [i, id] of ids.entries()) {
          await trx
            .updateTable('inbox_rules')
            .set({ priority: i })
            .where('id', '=', id)
            .where('user_id', '=', userId)
            .execute();
        }
        return true;
      });
    },

    async accountIds(userId: string): Promise<string[]> {
      const rows = await db.selectFrom('email_accounts').select('id').where('user_id', '=', userId).execute();
      return rows.map((r) => r.id);
    },

    /** Enabled rules that apply to the account (its own and every-account ones), in run order. */
    async enabledRulesFor(userId: string, accountId: string): Promise<RunnerRule[]> {
      const rows = await db
        .selectFrom('inbox_rules')
        .select(['id', 'condition_logic', 'conditions', 'actions', 'stop_processing'])
        .where('user_id', '=', userId)
        .where('enabled', '=', true)
        .where((eb) => eb.or([eb('account_id', 'is', null), eb('account_id', '=', accountId)]))
        .orderBy('priority', 'asc')
        .orderBy('created_at', 'asc')
        .execute();
      return rows.map(runnerRule);
    },

    async ruleOf(userId: string, id: string): Promise<RunnerRule | null> {
      if (!isUuid(id)) return null;
      const row = await db
        .selectFrom('inbox_rules')
        .select(['id', 'condition_logic', 'conditions', 'actions', 'stop_processing'])
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      return row ? runnerRule(row) : null;
    },

    /** Ids of the account's live INBOX rows after `afterId`, by id. */
    async inboxBatch(accountId: string, afterId: string | null, limit: number): Promise<string[]> {
      const rows = await db
        .selectFrom('messages')
        .select('id')
        .where('account_id', '=', accountId)
        .where('folder', '=', 'INBOX')
        .where((eb) => eb.or([eb('is_deleted', 'is', null), eb('is_deleted', '=', false)]))
        .$if(afterId !== null, (q) => q.where('id', '>', afterId as string))
        .orderBy('id', 'asc')
        .limit(limit)
        .execute();
      return rows.map((r) => r.id);
    },

    /** One of the user's messages as the rules see it, with its account. */
    async messageOf(
      userId: string,
      id: string,
    ): Promise<{ accountId: string; message: RunnerMessage } | null> {
      if (!isUuid(id)) return null;
      const r = await db
        .selectFrom('messages as m')
        .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
        .select([
          'm.account_id',
          'm.from_email',
          'm.from_name',
          'm.to_addresses',
          'm.subject',
          'm.has_attachments',
          'm.is_read',
          'm.body_text',
          'm.message_id',
          'm.in_reply_to',
          'm.thread_references',
          'm.list_unsubscribe',
          'm.list_unsubscribe_post',
        ])
        .where('m.id', '=', id)
        .where('a.user_id', '=', userId)
        .executeTakeFirst();
      if (!r) return null;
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
      return {
        accountId: r.account_id,
        message: {
          fromEmail: r.from_email ?? '',
          fromName: r.from_name ?? '',
          to: addresses(r.to_addresses),
          subject: r.subject ?? '',
          hasAttachments: !!r.has_attachments,
          isRead: !!r.is_read,
          bodyText: r.body_text ?? '',
          headers,
        },
      };
    },

    async blockedSet(userId: string): Promise<Set<string>> {
      const rows = await db
        .selectFrom('block_list')
        .select('email_address')
        .where('user_id', '=', userId)
        .execute();
      return new Set(rows.map((r) => r.email_address.trim().toLowerCase()));
    },

    async senderOf(userId: string, messageId: string): Promise<{ fromEmail: string | null } | null> {
      const row = await db
        .selectFrom('messages as m')
        .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
        .select('m.from_email')
        .where('m.id', '=', messageId)
        .where('a.user_id', '=', userId)
        .executeTakeFirst();
      return row ? { fromEmail: row.from_email } : null;
    },

    /**
     * "Always for this sender / domain": updates the every-account rule made before for the same condition, or
     * adds one (a domain first, a sender last), then sets the category on the matching INBOX mail.
     */
    async saveSenderCategory(
      userId: string,
      input: { scope: 'sender' | 'domain'; value: string; category: string; name: string },
    ): Promise<{ ruleId: string; created: boolean; updated: number }> {
      const condition =
        input.scope === 'sender'
          ? { field: 'from', operator: 'equals', value: input.value }
          : { field: 'from', operator: 'ends_with', value: input.value };
      const actions = [{ type: 'set_category', value: input.category }];
      return db.transaction().execute(async (trx) => {
        const existing = await trx
          .selectFrom('inbox_rules')
          .select('id')
          .where('user_id', '=', userId)
          .where('account_id', 'is', null)
          .where(sql<boolean>`conditions = ${JSON.stringify([condition])}::jsonb`)
          .where(sql<boolean>`jsonb_typeof(actions) = 'array'`)
          .where(sql<boolean>`jsonb_array_length(actions) = 1`)
          .where(sql<boolean>`actions->0->>'type' = 'set_category'`)
          .orderBy('priority', 'asc')
          .limit(1)
          .executeTakeFirst();
        let ruleId: string;
        let created = false;
        if (existing) {
          ruleId = existing.id;
          await trx
            .updateTable('inbox_rules')
            .set({
              actions: JSON.stringify(actions),
              name: input.name,
              enabled: true,
              updated_at: sql`NOW()`,
            })
            .where('id', '=', ruleId)
            .execute();
        } else {
          const bounds = await trx
            .selectFrom('inbox_rules')
            .select([
              sql<number>`COALESCE(MIN(priority), 0)`.as('lo'),
              sql<number>`COALESCE(MAX(priority), -1)`.as('hi'),
            ])
            .where('user_id', '=', userId)
            .executeTakeFirstOrThrow();
          const priority = input.scope === 'domain' ? Number(bounds.lo) - 1 : Number(bounds.hi) + 1;
          const row = await trx
            .insertInto('inbox_rules')
            .values({
              user_id: userId,
              account_id: null,
              name: input.name,
              enabled: true,
              stop_processing: false,
              priority,
              condition_logic: 'AND',
              conditions: JSON.stringify([condition]),
              actions: JSON.stringify(actions),
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          ruleId = row.id;
          created = true;
        }
        const from = sql<string>`lower(trim(m.from_email))`;
        const result = await trx
          .updateTable('messages as m')
          .set({ category: input.category })
          .from('email_accounts as a')
          .whereRef('m.account_id', '=', 'a.id')
          .where('a.user_id', '=', userId)
          .where(sql<boolean>`lower(m.folder) = 'inbox'`)
          .where((eb) => eb.or([eb('m.is_deleted', 'is', null), eb('m.is_deleted', '=', false)]))
          .$if(input.scope === 'sender', (q) => q.where(sql<boolean>`${from} = ${input.value}`))
          .$if(input.scope === 'domain', (q) =>
            q.where(sql<boolean>`right(${from}, length(${input.value})) = ${input.value}`).where(
              sql<boolean>`NOT EXISTS (
                  SELECT 1 FROM inbox_rules r
                  WHERE r.user_id = ${userId} AND r.account_id IS NULL AND r.enabled
                    AND jsonb_typeof(r.conditions) = 'array' AND jsonb_array_length(r.conditions) = 1
                    AND r.conditions->0->>'field' = 'from' AND r.conditions->0->>'operator' = 'equals'
                    AND r.conditions->0->>'value' = ${from}
                    AND jsonb_typeof(r.actions) = 'array' AND jsonb_array_length(r.actions) = 1
                    AND r.actions->0->>'type' = 'set_category')`,
            ),
          )
          .executeTakeFirst();
        return { ruleId, created, updated: Number(result.numUpdatedRows) };
      });
    },

    listBlocked(userId: string) {
      return db
        .selectFrom('block_list')
        .selectAll()
        .where('user_id', '=', userId)
        .orderBy('created_at', 'desc')
        .execute();
    },

    /** Adds the address, or answers the row already there. */
    async block(userId: string, address: string) {
      const inserted = await db
        .insertInto('block_list')
        .values({ user_id: userId, email_address: address })
        .onConflict((oc) => oc.columns(['user_id', 'email_address']).doNothing())
        .returningAll()
        .executeTakeFirst();
      return (
        inserted ??
        db
          .selectFrom('block_list')
          .selectAll()
          .where('user_id', '=', userId)
          .where('email_address', '=', address)
          .executeTakeFirstOrThrow()
      );
    },

    async unblock(userId: string, id: string): Promise<boolean> {
      if (!isUuid(id)) return false;
      const row = await db
        .deleteFrom('block_list')
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .returning('id')
        .executeTakeFirst();
      return row !== undefined;
    },
  };
}

export type RulesStore = ReturnType<typeof createRulesStore>;
