import type { Database, DB, SpamTables } from '@plimail/core';
import { type Kysely, sql } from 'kysely';
import type { SpamMessage } from './features.ts';
import type { SpamModel, TokenCounts } from './model.ts';

/** Off until the user turns it on; the threshold is the probability above which new mail goes to Junk. */
export const DEFAULT_SETTINGS = { enabled: false, threshold: 0.95 } as const;
export const MIN_THRESHOLD = 0.7;
export const MAX_THRESHOLD = 0.99;
/** How long the journal keeps an entry. */
export const LOG_DAYS = 90;

export type SpamSettings = { enabled: boolean; threshold: number };

export type SpamLabel = 'spam' | 'ham';

/** A message row as the filter reads it, with what it needs to move it. */
export type SpamRow = {
  id: string;
  accountId: string;
  folder: string;
  uid: number;
  uidValidity: number | null;
  messageId: string | null;
  date: Date | null;
  isStarred: boolean;
  inReplyTo: string | null;
  message: SpamMessage;
};

type Addr = { email?: unknown };

function emails(value: unknown): string[] {
  let list = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((a: Addr) => (a && typeof a.email === 'string' && a.email ? [a.email] : []));
}

/** The key of a training example: the Message-ID, which survives moves, or the row when there is none. */
export function exampleKey(row: Pick<SpamRow, 'id' | 'messageId'>): string {
  const id = row.messageId?.trim().toLowerCase();
  return id ? `mid:${id}` : `row:${row.id}`;
}

export function createSpamStore(db: Database) {
  const t = () => db.withTables<SpamTables>();
  return {
    async settings(userId: string): Promise<SpamSettings> {
      const row = await t()
        .selectFrom('spam_settings')
        .select(['enabled', 'threshold'])
        .where('user_id', '=', userId)
        .executeTakeFirst();
      return row ? { enabled: row.enabled, threshold: Number(row.threshold) } : { ...DEFAULT_SETTINGS };
    },

    async saveSettings(userId: string, patch: Partial<SpamSettings>): Promise<SpamSettings> {
      const now = await this.settings(userId);
      const next = { ...now, ...patch };
      next.threshold = Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, next.threshold));
      await t()
        .insertInto('spam_settings')
        .values({ user_id: userId, enabled: next.enabled, threshold: next.threshold })
        .onConflict((oc) =>
          oc.column('user_id').doUpdateSet({
            enabled: next.enabled,
            threshold: next.threshold,
            updated_at: sql`now()`,
          }),
        )
        .execute();
      return next;
    },

    async ownerOf(accountId: string): Promise<{ userId: string; address: string } | null> {
      const row = await db
        .selectFrom('email_accounts')
        .select(['user_id', 'email_address'])
        .where('id', '=', accountId)
        .executeTakeFirst();
      return row ? { userId: row.user_id, address: row.email_address } : null;
    },

    /** Number of examples of each kind. */
    async examples(userId: string): Promise<{ spam: number; ham: number }> {
      const rows = await t()
        .selectFrom('spam_training')
        .select(['label', (eb) => eb.fn.countAll<string>().as('n')])
        .where('user_id', '=', userId)
        .groupBy('label')
        .execute();
      const n = (l: SpamLabel) => Number(rows.find((r) => r.label === l)?.n ?? 0);
      return { spam: n('spam'), ham: n('ham') };
    },

    /** The model restricted to the tokens asked about. */
    async model(userId: string, tokens: readonly string[]): Promise<SpamModel> {
      const [examples, rows] = await Promise.all([
        this.examples(userId),
        tokens.length === 0
          ? Promise.resolve([])
          : t()
              .selectFrom('spam_tokens')
              .select(['token', 'spam', 'ham'])
              .where('user_id', '=', userId)
              .where('token', '=', sql<string>`ANY(${[...new Set(tokens)]}::text[])`)
              .execute(),
      ]);
      const map = new Map<string, TokenCounts>(rows.map((r) => [r.token, { spam: r.spam, ham: r.ham }]));
      return { spamExamples: examples.spam, hamExamples: examples.ham, tokens: map };
    },

    /** Senders the user marked "not spam" at least once, among `senders` (lower-cased). */
    async hamSenders(userId: string, senders: readonly string[]): Promise<Set<string>> {
      if (senders.length === 0) return new Set();
      const rows = await t()
        .selectFrom('spam_training')
        .select('from_email')
        .distinct()
        .where('user_id', '=', userId)
        .where('label', '=', 'ham')
        .where('source', '=', 'mark')
        .where('from_email', '=', sql<string>`ANY(${[...new Set(senders)]}::text[])`)
        .execute();
      return new Set(rows.flatMap((r) => (r.from_email ? [r.from_email] : [])));
    },

    /** Senders among `senders` (lower-cased) the user keeps as a contact of their own (not collected). */
    async contacts(userId: string, senders: readonly string[]): Promise<Set<string>> {
      if (senders.length === 0) return new Set();
      const { rows } = await sql<{ email: string }>`
        SELECT DISTINCT lower(v.address) AS email
        FROM contacts c,
          LATERAL (
            SELECT c.primary_email AS address
            UNION ALL
            SELECT e->>'value' FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(c.emails) = 'array' THEN c.emails ELSE '[]'::jsonb END) e
          ) v
        WHERE c.user_id = ${userId} AND c.is_auto = false
          AND lower(v.address) = ANY(${[...new Set(senders)]}::text[])`.execute(db);
      return new Set(rows.map((r) => r.email));
    },

    /** Among these In-Reply-To values, those naming a message the account itself sent. */
    async repliesToMe(
      accountId: string,
      address: string,
      inReplyTo: readonly string[],
    ): Promise<Set<string>> {
      if (inReplyTo.length === 0) return new Set();
      const rows = await db
        .selectFrom('messages')
        .select('message_id')
        .distinct()
        .where('account_id', '=', accountId)
        .where('message_id', '=', sql<string>`ANY(${[...new Set(inReplyTo)]}::text[])`)
        .where(sql<boolean>`lower(from_email) = lower(${address})`)
        .execute();
      return new Set(rows.flatMap((r) => (r.message_id ? [r.message_id] : [])));
    },

    /** The live rows among `ids` still in `folder` of the account. */
    async rows(
      accountId: string,
      address: string,
      folder: string,
      ids: readonly string[],
    ): Promise<SpamRow[]> {
      if (ids.length === 0) return [];
      const rows = await selectRows(db)
        .where('m.account_id', '=', accountId)
        .where('m.folder', '=', folder)
        .where('m.id', '=', sql<string>`ANY(${[...ids]}::uuid[])`)
        .execute();
      return rows.map((r) => toSpamRow(r, address));
    },

    /** The newest live rows of a folder, those at least `minAgeDays` old when it is set. */
    async folderRows(
      accountId: string,
      address: string,
      folder: string,
      limit: number,
      minAgeDays: number | null,
    ): Promise<SpamRow[]> {
      const rows = await selectRows(db)
        .where('m.account_id', '=', accountId)
        .where('m.folder', '=', folder)
        .$if(minAgeDays !== null, (q) =>
          q.where('m.date', '<', sql<Date>`now() - make_interval(days => ${minAgeDays ?? 0})`),
        )
        .orderBy('m.date', (ob) => ob.desc().nullsLast())
        .limit(limit)
        .execute();
      return rows.map((r) => toSpamRow(r, address));
    },

    /** One live row of a user, wherever it is; null when it is not theirs or gone. */
    async ownedRow(userId: string, rowId: string): Promise<SpamRow | null> {
      const r = await selectRows(db)
        .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
        .select('a.email_address')
        .where('m.id', '=', rowId)
        .where('a.user_id', '=', userId)
        .executeTakeFirst();
      return r ? toSpamRow(r, r.email_address) : null;
    },

    /**
     * Records one example: new, or the same message marked the other way (its tokens move from one count to
     * the other). Marking it again the same way changes nothing. A folder example never replaces a mark.
     */
    async learn(
      userId: string,
      key: string,
      label: SpamLabel,
      source: 'mark' | 'folder',
      tokens: readonly string[],
      fromEmail: string | null,
    ): Promise<'added' | 'relabelled' | 'unchanged'> {
      const unique = [...new Set(tokens)];
      return db.transaction().execute(async (trx) => {
        const tx = trx.withTables<SpamTables>();
        const before = await tx
          .selectFrom('spam_training')
          .select(['label', 'source', 'tokens'])
          .where('user_id', '=', userId)
          .where('key', '=', key)
          .forUpdate()
          .executeTakeFirst();
        if (before && (before.label === label || (source === 'folder' && before.source === 'mark'))) {
          if (before.label === label && source === 'mark' && before.source !== 'mark') {
            await tx
              .updateTable('spam_training')
              .set({ source: 'mark', updated_at: sql`now()` })
              .where('user_id', '=', userId)
              .where('key', '=', key)
              .execute();
          }
          return 'unchanged';
        }
        if (before) await count(tx, userId, before.tokens, before.label, -1);
        await count(tx, userId, unique, label, 1);
        await tx
          .insertInto('spam_training')
          .values({ user_id: userId, key, label, source, tokens: unique, from_email: fromEmail })
          .onConflict((oc) =>
            oc.columns(['user_id', 'key']).doUpdateSet({
              label,
              source,
              tokens: unique,
              from_email: fromEmail,
              updated_at: sql`now()`,
            }),
          )
          .execute();
        return before ? 'relabelled' : 'added';
      });
    },

    /** Forgets everything learned (the settings stay). */
    async forget(userId: string): Promise<void> {
      await db.transaction().execute(async (trx) => {
        const tx = trx.withTables<SpamTables>();
        await tx.deleteFrom('spam_training').where('user_id', '=', userId).execute();
        await tx.deleteFrom('spam_tokens').where('user_id', '=', userId).execute();
      });
    },

    async log(entry: {
      userId: string;
      accountId: string;
      row: SpamRow;
      score: number;
      outcome: 'moved' | 'move_failed' | 'read_only';
      folder: string | null;
    }): Promise<void> {
      const { row } = entry;
      await t()
        .insertInto('spam_log')
        .values({
          user_id: entry.userId,
          account_id: entry.accountId,
          message_row_id: row.id,
          message_id: row.messageId,
          from_email: row.message.fromEmail || null,
          subject: row.message.subject.slice(0, 300) || null,
          score: entry.score,
          outcome: entry.outcome,
          folder: entry.folder,
        })
        .execute();
      await t()
        .deleteFrom('spam_log')
        .where('user_id', '=', entry.userId)
        .where('created_at', '<', sql<Date>`now() - make_interval(days => ${LOG_DAYS})`)
        .execute();
    },

    /** A "not spam" mark undoes the filter's moves of this message: the journal says so. */
    async overturn(userId: string, row: Pick<SpamRow, 'id' | 'accountId' | 'messageId'>): Promise<number> {
      const res = await t()
        .updateTable('spam_log')
        .set({ overturned_at: sql`now()` })
        .where('user_id', '=', userId)
        .where('outcome', '=', 'moved')
        .where('overturned_at', 'is', null)
        .where((eb) =>
          row.messageId
            ? eb.or([
                eb('message_row_id', '=', row.id),
                eb.and([eb('account_id', '=', row.accountId), eb('message_id', '=', row.messageId)]),
              ])
            : eb('message_row_id', '=', row.id),
        )
        .executeTakeFirst();
      return Number(res.numUpdatedRows);
    },
  };
}

export type SpamStore = ReturnType<typeof createSpamStore>;

/** Adds `delta` to the `label` count of each token, never below zero; rows left at zero both ways go. */
async function count(
  t: Kysely<DB & SpamTables>,
  userId: string,
  tokens: readonly string[],
  label: SpamLabel,
  delta: 1 | -1,
): Promise<void> {
  if (tokens.length === 0) return;
  const list = sql<string>`ANY(${[...tokens]}::text[])`;
  if (delta === 1) {
    await t
      .insertInto('spam_tokens')
      .values(
        tokens.map((token) => ({
          user_id: userId,
          token,
          spam: label === 'spam' ? 1 : 0,
          ham: label === 'ham' ? 1 : 0,
        })),
      )
      .onConflict((oc) =>
        oc
          .columns(['user_id', 'token'])
          .doUpdateSet(
            label === 'spam'
              ? { spam: sql<number>`spam_tokens.spam + 1` }
              : { ham: sql<number>`spam_tokens.ham + 1` },
          ),
      )
      .execute();
    return;
  }
  await t
    .updateTable('spam_tokens')
    .set(
      label === 'spam'
        ? { spam: sql<number>`greatest(spam - 1, 0)` }
        : { ham: sql<number>`greatest(ham - 1, 0)` },
    )
    .where('user_id', '=', userId)
    .where('token', '=', list)
    .execute();
  await t
    .deleteFrom('spam_tokens')
    .where('user_id', '=', userId)
    .where('token', '=', list)
    .where('spam', '=', 0)
    .where('ham', '=', 0)
    .execute();
}

/** The columns of a SpamRow, live rows only. */
function selectRows(db: Database) {
  return db
    .selectFrom('messages as m')
    .leftJoin('folders as f', (j) =>
      j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
    )
    .select([
      'm.id',
      'm.account_id',
      'm.folder',
      'm.uid',
      'f.uid_validity',
      'm.message_id',
      'm.date',
      'm.is_starred',
      'm.in_reply_to',
      'm.from_email',
      'm.from_name',
      'm.subject',
      'm.reply_to',
      'm.to_addresses',
      'm.cc_addresses',
      'm.has_attachments',
      'm.list_unsubscribe',
    ])
    .where((eb) => eb.or([eb('m.is_deleted', 'is', null), eb('m.is_deleted', '=', false)]));
}

type RawRow = {
  id: string;
  account_id: string;
  folder: string;
  uid: string | number;
  uid_validity: string | number | null;
  message_id: string | null;
  date: Date | string | null;
  is_starred: boolean | null;
  in_reply_to: string | null;
  from_email: string | null;
  from_name: string | null;
  subject: string | null;
  reply_to: unknown;
  to_addresses: unknown;
  cc_addresses: unknown;
  has_attachments: boolean | null;
  list_unsubscribe: string | null;
};

function toSpamRow(r: RawRow, address: string): SpamRow {
  return {
    id: r.id,
    accountId: r.account_id,
    folder: r.folder,
    uid: Number(r.uid),
    uidValidity: r.uid_validity === null ? null : Number(r.uid_validity),
    messageId: r.message_id,
    date: r.date ? new Date(r.date) : null,
    isStarred: Boolean(r.is_starred),
    inReplyTo: r.in_reply_to,
    message: {
      fromEmail: r.from_email ?? '',
      fromName: r.from_name ?? '',
      subject: r.subject ?? '',
      replyTo: emails(r.reply_to),
      recipients: [...emails(r.to_addresses), ...emails(r.cc_addresses)],
      accountAddress: address,
      hasAttachments: Boolean(r.has_attachments),
      listUnsubscribe: Boolean(r.list_unsubscribe?.trim()),
      messageId: r.message_id,
    },
  };
}
