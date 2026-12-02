// Message lists (specs/api/mail-read.md#maillistmessages): one folder of one account, the unified INBOX,
// or the Snoozed view; flat or grouped by thread. Every ORDER BY is built from fixed SQL, never from
// request text, and ends on a unique key so pages never repeat or skip a row.
import type { MessageCategory } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';
import { enabledAccounts, IS_DRAFT, NOT_PLACEHOLDER, resolveScope } from './store.ts';

export const SNOOZED_FOLDER = 'Snoozed';

/** Columns every message row carries (aliases `m` messages, `a` email_accounts). */
export const ROW_COLUMNS = sql`m.id, m.uid, m.folder, m.message_id, m.subject, m.from_name, m.from_email,
  m.to_addresses, m.cc_addresses, m.reply_to, m.in_reply_to, m.thread_references, m.date, m.snippet,
  coalesce(m.is_read, false) AS is_read, coalesce(m.is_starred, false) AS is_starred,
  coalesce(m.has_attachments, false) AS has_attachments, m.account_id,
  a.name AS account_name, a.email_address AS account_email, a.color AS account_color, m.delivery_addresses`;

/** Fields of the list and thread rows beyond the common ones. `category` as stored (NULL is Primary). */
export const LIST_EXTRA = sql`m.category, m.list_unsubscribe, m.list_unsubscribe_post, m.is_bulk,
  m.reaction_emoji`;

export const CONTACT_PHOTO = sql<boolean>`EXISTS (SELECT 1 FROM contacts co WHERE co.user_id = a.user_id
  AND co.primary_email = lower(m.from_email) AND co.photo_data IS NOT NULL)`;

const SENDER = sql`nullif(lower(coalesce(nullif(m.from_name, ''), m.from_email)), '')`;
const SUBJECT = sql`nullif(m.normalized_subject, '')`;

export type ListOptions = {
  userId: string;
  accountId?: string;
  folder: string;
  limit: number;
  offset: number;
  unreadOnly: boolean;
  threaded: boolean;
  sort: 'date' | 'from' | 'subject';
  dir: 'asc' | 'desc';
  starredFirst: boolean;
  /** One category's rows only (`primary`: NULL or `primary`). */
  category?: MessageCategory;
};

export type ListResult =
  | { messages: Record<string, unknown>[]; total: number }
  | { messages: Record<string, unknown>[]; total: number; threaded: true };

/** `limit` 1..500 (default 50), `offset` >= 0, like the old parseInt-based clamps. */
export function pageOf(limit: string | undefined, offset: string | undefined, max = 500) {
  const l = Number.parseInt(limit ?? '', 10);
  const o = Number.parseInt(offset ?? '', 10);
  return {
    limit: Math.min(Math.max(Number.isNaN(l) || l === 0 ? 50 : l, 1), max),
    offset: Math.max(Number.isNaN(o) ? 0 : o, 0),
  };
}

function orderBy(o: ListOptions, threaded: boolean): RawBuilder<unknown> {
  const dir = o.dir === 'asc' ? sql`ASC` : sql`DESC`;
  const keys: RawBuilder<unknown>[] = [];
  if (o.starredFirst) {
    keys.push(
      threaded ? sql`bool_or(coalesce(m.is_starred, false)) DESC` : sql`coalesce(m.is_starred, false) DESC`,
    );
  }
  if (o.sort === 'from' || o.sort === 'subject') {
    const col = o.sort === 'from' ? SENDER : SUBJECT;
    keys.push(
      threaded
        ? sql`(array_agg(${col} ORDER BY m.date ASC, m.id))[1] ${dir} NULLS LAST`
        : sql`${col} ${dir} NULLS LAST`,
    );
    keys.push(threaded ? sql`max(m.date) DESC` : sql`m.date DESC`);
  } else {
    keys.push(threaded ? sql`max(m.date) ${dir}` : sql`m.date ${dir}`);
  }
  keys.push(threaded ? sql`m.thread_key` : sql`m.id`);
  return sql.join(keys);
}

/**
 * Rows of the Snoozed view across accounts: the ones in the folder named Snoozed, plus snoozed mail left in
 * the folder its own live snooze record names. Written as an id set built from index lookups (the Snoozed
 * folder, then each record's Message-ID) so the planner never has to test every message of every account.
 */
const snoozedRows = (ids: string[]) => sql`m.id IN (
  SELECT s.id FROM messages s WHERE s.account_id = ANY(${ids}::uuid[]) AND s.folder = ${SNOOZED_FOLDER}
  UNION
  SELECT e.id FROM snoozed_messages own
  JOIN messages e ON e.account_id = own.account_id AND e.message_id = own.message_id_header
                 AND e.folder = own.snoozed_folder
  WHERE own.account_id = ANY(${ids}::uuid[]))`;

/** Rows of one category tab: Primary also holds the rows nobody categorized (NULL). */
export const categoryIs = (category: MessageCategory) =>
  category === 'primary'
    ? sql`(m.category IS NULL OR m.category = 'primary')`
    : sql`m.category = ${category}`;

export async function listMessages(db: Database, o: ListOptions): Promise<ListResult> {
  const accounts = await enabledAccounts(db, o.userId);
  const snoozedView = o.folder === SNOOZED_FOLDER;
  const scope = resolveScope(accounts, o.accountId);
  const ids = snoozedView && scope.accountId === null ? accounts.map((a) => a.id) : scope.ids;
  if (ids.length === 0) return { messages: [], total: 0 };

  const conds: RawBuilder<unknown>[] = [sql`coalesce(m.is_deleted, false) = false`];
  if (scope.accountId !== null) {
    conds.push(sql`m.account_id = ${scope.accountId}`, sql`m.folder = ${o.folder}`);
  } else {
    conds.push(sql`m.account_id = ANY(${ids}::uuid[])`);
    conds.push(snoozedView ? snoozedRows(ids) : sql`m.folder = 'INBOX'`);
  }
  if (o.unreadOnly) conds.push(sql`coalesce(m.is_read, false) = false`);
  if (o.category) conds.push(categoryIs(o.category));
  conds.push(NOT_PLACEHOLDER);
  const where = sql.join(conds, sql` AND `);

  const total = await countTotal(db, o, scope.accountId, ids, snoozedView, where).catch(() => 0);

  if (o.threaded && !snoozedView) {
    const { messages, total } = await threadedPage(db, o, ids, where);
    if (messages.length > 0 || o.offset === 0) return { messages, total: total ?? 0, threaded: true };
    // Past the last page there is no row to carry the count: ask for it.
    const counted = await sql<{ n: number }>`
      SELECT count(DISTINCT m.thread_key)::int AS n FROM messages m WHERE ${where}`
      .execute(db)
      .catch(() => ({ rows: [{ n: 0 }] }));
    return { messages, total: counted.rows[0]?.n ?? 0, threaded: true };
  }

  const order = snoozedView ? sql`sz.snooze_until ASC NULLS LAST, m.date DESC, m.id` : orderBy(o, false);
  const snooze = snoozedView
    ? sql`LEFT JOIN LATERAL (SELECT sm.snooze_until, sm.snoozed_folder FROM snoozed_messages sm
        WHERE sm.account_id = m.account_id AND sm.message_id_header = m.message_id AND sm.snoozed_folder = m.folder
        ORDER BY sm.snooze_until LIMIT 1) sz ON true`
    : sql``;
  const snoozeCols = snoozedView ? sql`, sz.snooze_until, sz.snoozed_folder` : sql``;
  const { rows } = await sql<Record<string, unknown>>`
    SELECT ${ROW_COLUMNS}, ${LIST_EXTRA}, ${CONTACT_PHOTO} AS has_contact_photo ${snoozeCols}
    FROM messages m JOIN email_accounts a ON a.id = m.account_id ${snooze}
    WHERE ${where}
    ORDER BY ${order}
    LIMIT ${o.limit} OFFSET ${o.offset}`.execute(db);
  return { messages: rows, total };
}

/**
 * `total` of a flat list is the cached folder counter (not a row count), but a category tab counts its rows;
 * threaded counts threads.
 */
async function countTotal(
  db: Database,
  o: ListOptions,
  accountId: string | null,
  ids: string[],
  snoozedView: boolean,
  where: RawBuilder<unknown>,
): Promise<number> {
  if (o.threaded && !snoozedView) return 0;
  if (o.category && !snoozedView) {
    // The folder counters count every category: a tab's pages are its own rows.
    const { rows } = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM messages m WHERE ${where}`.execute(db);
    return rows[0]?.n ?? 0;
  }
  const col = o.unreadOnly ? sql`unread_count` : sql`total_count`;
  if (accountId !== null) {
    const { rows } = await sql<{ n: number | null }>`
      SELECT ${col} AS n FROM folders WHERE account_id = ${accountId} AND path = ${o.folder}`.execute(db);
    return rows[0]?.n ?? 0;
  }
  const path = snoozedView ? SNOOZED_FOLDER : 'INBOX';
  const { rows } = await sql<{ n: number }>`
    SELECT coalesce(sum(${col}), 0)::int AS n FROM folders WHERE account_id = ANY(${ids}::uuid[]) AND path = ${path}`.execute(
    db,
  );
  let n = rows[0]?.n ?? 0;
  if (snoozedView) {
    const elsewhere = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM messages m WHERE ${where} AND m.folder <> ${SNOOZED_FOLDER}`.execute(db);
    n += elsewhere.rows[0]?.n ?? 0;
  }
  return n;
}

/**
 * One row per thread: the thread's newest listed message (unread first on equal dates), with the opener's
 * subject and sender, the newest one's own in `reply_*`. Copies of one email in one account collapse to
 * one (the INBOX copy, else the oldest). `message_count` counts the thread across every folder, drafts
 * and rows without Message-ID left out, so it matches what the thread route shows.
 */
async function threadedPage(
  db: Database,
  o: ListOptions,
  ids: string[],
  where: RawBuilder<unknown>,
): Promise<{ messages: Record<string, unknown>[]; total: number | null }> {
  const order = orderBy(o, true);
  const { rows } = await sql<Record<string, unknown>>`
    WITH page AS (
      SELECT m.thread_key AS tk,
             count(*) FILTER (WHERE m.is_starred)::int AS starred,
             row_number() OVER (ORDER BY ${order}) AS pos,
             count(*) OVER ()::int AS total
      FROM messages m WHERE ${where}
      GROUP BY m.thread_key
      ORDER BY ${order}
      LIMIT ${o.limit} OFFSET ${o.offset}
    ),
    listed AS MATERIALIZED (
      SELECT DISTINCT ON (m.account_id, m.thread_key, coalesce(m.message_id, m.id::text))
             ${ROW_COLUMNS}, ${LIST_EXTRA}, m.thread_key, ${CONTACT_PHOTO} AS has_contact_photo
      FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE ${where} AND m.thread_key IN (SELECT tk FROM page)
      ORDER BY m.account_id, m.thread_key, coalesce(m.message_id, m.id::text), (m.folder <> 'INBOX'), m.date ASC
    ),
    -- The cheap conditions and the page's threads first: the draft test is a sub-select per row and must
    -- only run on the few rows of the page's threads, not on every message of the account.
    in_threads AS MATERIALIZED (
      SELECT m.account_id, m.message_id, m.thread_key, m.folder, m.flags
      FROM messages m
      WHERE m.account_id = ANY(${ids}::uuid[]) AND coalesce(m.is_deleted, false) = false
        AND m.message_id IS NOT NULL AND m.thread_key IN (SELECT tk FROM page)
    ),
    totals AS (
      SELECT m.thread_key AS tk, count(DISTINCT (m.account_id, m.message_id))::int AS n
      FROM in_threads m
      WHERE NOT ${IS_DRAFT}
      GROUP BY m.thread_key
    ),
    ranked AS (
      SELECT l.*,
             count(*) FILTER (WHERE NOT l.is_read) OVER (PARTITION BY l.thread_key)::int AS unread_count,
             first_value(l.subject) OVER opener AS opener_subject,
             first_value(l.from_name) OVER opener AS opener_from_name,
             first_value(l.from_email) OVER opener AS opener_from_email,
             first_value(l.has_contact_photo) OVER opener AS opener_photo,
             row_number() OVER (PARTITION BY l.thread_key ORDER BY l.date DESC NULLS LAST, l.is_read ASC, l.id) AS rn
      FROM listed l
      WINDOW opener AS (PARTITION BY l.thread_key ORDER BY l.date ASC NULLS LAST, l.id)
    )
    SELECT r.id, r.uid, r.folder, r.message_id, r.thread_key AS thread_id,
           r.opener_subject AS subject, r.opener_from_name AS from_name, r.opener_from_email AS from_email,
           r.from_name AS reply_from_name, r.from_email AS reply_from_email, r.subject AS reply_subject,
           r.to_addresses, r.cc_addresses, r.reply_to, r.in_reply_to, r.thread_references, r.date, r.snippet,
           r.is_read, r.is_starred, r.has_attachments, r.account_id, r.account_name, r.account_email,
           r.account_color, r.delivery_addresses, r.category, r.list_unsubscribe, r.list_unsubscribe_post,
           r.is_bulk, r.reaction_emoji, r.opener_photo AS has_contact_photo,
           coalesce(t.n, 1) AS message_count, r.unread_count,
           (p.starred - CASE WHEN r.is_starred THEN 1 ELSE 0 END) > 0 AS others_starred, p.total AS list_total
    FROM ranked r
    JOIN page p ON p.tk = r.thread_key
    LEFT JOIN totals t ON t.tk = r.thread_key
    WHERE r.rn = 1
    ORDER BY p.pos`.execute(db);
  const total = rows.length > 0 ? Number(rows[0]?.list_total) : null;
  return { messages: rows.map(({ list_total: _t, ...row }) => row), total };
}

export type CategoryCountsResult = { counts: Record<string, number>; totals?: Record<string, number> };

/**
 * The category tab badges (specs/api/mail-read.md#mailcategorycounts): per category of the live INBOX rows
 * in scope (NULL counts as `primary`), unread rows and all rows. No account in scope: `{ counts: {} }`.
 */
export async function categoryCounts(
  db: Database,
  userId: string,
  accountId: string | undefined,
): Promise<CategoryCountsResult> {
  const scope = resolveScope(await enabledAccounts(db, userId), accountId);
  if (scope.ids.length === 0) return { counts: {} };
  const { rows } = await sql<{ category: string; unread: number; total: number }>`
    SELECT coalesce(m.category, 'primary') AS category,
           count(*) FILTER (WHERE NOT coalesce(m.is_read, false))::int AS unread,
           count(*)::int AS total
    FROM messages m
    WHERE m.account_id = ANY(${scope.ids}::uuid[]) AND m.folder = 'INBOX'
      AND coalesce(m.is_deleted, false) = false AND ${NOT_PLACEHOLDER}
    GROUP BY 1`.execute(db);
  const counts: Record<string, number> = {};
  const totals: Record<string, number> = {};
  for (const r of rows) {
    counts[r.category] = r.unread;
    totals[r.category] = r.total;
  }
  return { counts, totals };
}
