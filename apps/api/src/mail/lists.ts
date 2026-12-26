// Message lists (specs/api/mail-read.md#maillistmessages): one folder of one account, the unified INBOX,
// or the Snoozed view; flat or grouped by thread. Every ORDER BY is built from fixed SQL, never from
// request text, and ends on a unique key so pages never repeat or skip a row.
import type { MessageCategory } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';
import { hasKeyword, LABEL_IDS } from '../labels/sql.ts';
import { enabledAccounts, IS_DRAFT, NOT_PLACEHOLDER, resolveScope, SPAM_RULE, TRASH_RULE } from './store.ts';

export const SNOOZED_FOLDER = 'Snoozed';
/** Asked without an account: the Promotions folders of every account that has one, whatever their path. */
export const PROMOTIONS_FOLDER = 'Promotions';

/** Columns every message row carries (aliases `m` messages, `a` email_accounts). */
export const ROW_COLUMNS = sql`m.id, m.uid, m.folder, m.message_id, m.subject, m.from_name, m.from_email,
  m.to_addresses, m.cc_addresses, m.reply_to, m.in_reply_to, m.thread_references, m.date, m.snippet,
  coalesce(m.is_read, false) AS is_read, coalesce(m.is_starred, false) AS is_starred,
  coalesce(m.has_attachments, false) AS has_attachments, m.account_id,
  a.name AS account_name, a.email_address AS account_email, a.color AS account_color, m.delivery_addresses,
  m.sender_verified, m.sender_failed, ${LABEL_IDS} AS labels`;

/**
 * Whether the row's thread is one the user muted: the same `mutedThreads` list as Réglages > Notifications
 * (`users.preferences`), matched on the thread key. One containment test on a user row read once per statement.
 */
export const IS_MUTED = sql<boolean>`coalesce((SELECT u.preferences->'mutedThreads'
  @> jsonb_build_array(jsonb_build_object('id', m.thread_key)) FROM users u WHERE u.id = a.user_id), false)`;

/** Whether the user pinned this message (a row of `message_pins`). */
export const IS_PINNED = sql<boolean>`EXISTS (SELECT 1 FROM message_pins pn WHERE pn.message_id = m.id)`;

/** Fields of the list and thread rows beyond the common ones. `category` as stored (NULL is Primary). */
export const LIST_EXTRA = sql`m.category, m.list_unsubscribe, m.list_unsubscribe_post, m.is_bulk,
  m.reaction_emoji, ${IS_PINNED} AS is_pinned, ${IS_MUTED} AS is_muted,
  coalesce(m.flags ? '\\Answered', false) AS is_answered, coalesce(m.flags ? '$Forwarded', false) AS is_forwarded,
  coalesce(m.flags ? '$ReplyAll', false) AS is_replied_all`;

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
  /** Starred rows only (the apps' "flagged" filter). */
  starredOnly?: boolean;
  /**
   * With `starredOnly` or a label, when the request named no folder: the Suivis list or the label's list, that
   * mail in every folder of the account (or of every account) but Trash and Junk, each message once
   * (`anywhere`). `folder` is then not read.
   */
  allFolders?: boolean;
  threaded: boolean;
  /**
   * Whole conversations as consecutive rows (`conversation` on each): the threads of the page in thread order, each
   * with its listed mails and the user's own sent replies. Paging and `total` count threads, as `threaded` does.
   */
  conversations?: boolean;
  sort: 'date' | 'from' | 'subject';
  dir: 'asc' | 'desc';
  starredFirst: boolean;
  /** One category's rows only (`primary`: NULL or `primary`). */
  category?: MessageCategory;
  /** One label's rows only, by its IMAP keyword (`null`: a label the user does not have, which keeps no row). */
  labelKeyword?: string | null;
  /** Keyset position from `nextCursor` of the previous page; replaces `offset` (which must then be 0). */
  cursor?: ListCursor;
};

/**
 * `nextCursor` is present only on lists a cursor can page (`cursorPageable`): a string while rows may
 * follow, null at the end. Absent on the others, which page with `offset` only.
 */
export type ListResult =
  | { messages: Record<string, unknown>[]; total: number; nextCursor?: string | null }
  | { messages: Record<string, unknown>[]; total: number; threaded: true; nextCursor?: string | null }
  | { messages: Record<string, unknown>[]; total: number; groups: number; nextCursor?: string | null };

/**
 * The sort keys of the last row of a page, in the list's order (`orderBy`): starred first (when asked),
 * date (UTC, microseconds, null for an undated row), then the unique key (message id, or thread key).
 * `t`, `a`, `f` record the order it was taken from, so a cursor is only accepted by the same order.
 */
export type ListCursor = {
  /** Threaded (1) or flat (0). */
  t: 0 | 1;
  /** `dir`: ascending (1) or descending (0). */
  a: 0 | 1;
  /** `starredFirst` (1) or not (0). */
  f: 0 | 1;
  /** Starred (flat) or any row starred (threaded); only with `f`. */
  s?: boolean;
  d: string | null;
  k: string;
};

const CURSOR_DATE = /^\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A date as the cursor carries it: exact to the microsecond and independent of the session time zone. */
const cursorDate = (col: RawBuilder<unknown>) =>
  sql`to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Lists a cursor can page: sorted by date, and not the Snoozed view (ordered by snooze time). */
export const cursorPageable = (o: Pick<ListOptions, 'folder' | 'sort'>) =>
  o.sort === 'date' && o.folder !== SNOOZED_FOLDER;

export function encodeCursor(c: ListCursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

/**
 * The cursor of a request, checked against the order it is used with. Undefined when it is not one this
 * server issued for that order (unreadable, or taken from a list with another `threaded`, `dir` or
 * `starredFirst`): the route answers 400. Its values are only compared with rows of the user's own
 * scope, never resolved, so a forged one can only move the page start.
 */
export function decodeCursor(
  raw: string,
  o: Pick<ListOptions, 'threaded' | 'dir' | 'starredFirst'>,
): ListCursor | undefined {
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const c = v as Record<string, unknown>;
  const t = o.threaded ? 1 : 0;
  const a = o.dir === 'asc' ? 1 : 0;
  const f = o.starredFirst ? 1 : 0;
  if (c.t !== t || c.a !== a || c.f !== f) return undefined;
  if (f === 1 ? typeof c.s !== 'boolean' : c.s !== undefined) return undefined;
  if (c.d !== null && !(typeof c.d === 'string' && CURSOR_DATE.test(c.d))) return undefined;
  if (typeof c.k !== 'string' || c.k.length === 0 || c.k.length > 2000) return undefined;
  if (t === 0 && !UUID.test(c.k)) return undefined;
  return { t, a, f, ...(f === 1 ? { s: c.s as boolean } : {}), d: c.d, k: c.k };
}

/**
 * Rows strictly after the cursor in the order of `orderBy` for `sort=date`: `[starred DESC,] date dir,
 * key ASC`, where Postgres puts null dates first in DESC and last in ASC. Written as "the same up to
 * key i, then after on key i" for each key. In the common case (descending, no starred key) it adds
 * `date <= d`, a plain range the date indexes (`idx_messages_list`, `idx_messages_list_unread`) can
 * start from, so a deep page costs what the first page costs.
 */
function afterCursor(
  c: ListCursor,
  keys: { starred: RawBuilder<unknown>; date: RawBuilder<unknown>; key: RawBuilder<unknown> },
): RawBuilder<unknown> {
  const d = c.d === null ? null : sql`${c.d}::timestamptz`;
  const dateEq = d === null ? sql`${keys.date} IS NULL` : sql`${keys.date} = ${d}`;
  let dateAfter: RawBuilder<unknown>;
  if (c.a === 0) dateAfter = d === null ? sql`${keys.date} IS NOT NULL` : sql`${keys.date} < ${d}`;
  else dateAfter = d === null ? sql`false` : sql`(${keys.date} > ${d} OR ${keys.date} IS NULL)`;
  const keyAfter = sql`${keys.key} > ${c.k}`;
  const afterDate = sql`(${dateAfter} OR (${dateEq} AND ${keyAfter}))`;
  if (c.f === 0) return c.a === 0 && d !== null ? sql`${keys.date} <= ${d} AND ${afterDate}` : afterDate;
  // starred DESC: after a starred row come the other starred ones, then every unstarred one.
  return c.s
    ? sql`(NOT ${keys.starred} OR (${keys.starred} AND ${afterDate}))`
    : sql`(NOT ${keys.starred} AND ${afterDate})`;
}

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

const promotionFolders = (
  ids: readonly string[],
) => sql`SELECT p.account_id, p.folder FROM account_promotions p
  WHERE p.mode = 'on' AND p.folder IS NOT NULL AND p.account_id = ANY(${[...ids]}::uuid[])`;

/** Rows of one category tab: Primary also holds the rows nobody categorized (NULL). */
export const categoryIs = (category: MessageCategory) =>
  category === 'primary'
    ? sql`(m.category IS NULL OR m.category = 'primary')`
    : sql`m.category = ${category}`;

const folderOf = (rule: RawBuilder<unknown>) => sql`EXISTS (SELECT 1 FROM folders f
  WHERE f.account_id = m.account_id AND f.path = m.folder AND ${rule})`;
/** Trash and Junk, as the folder roles find them (alias `f`). */
const BIN = sql`coalesce(${TRASH_RULE} OR ${SPAM_RULE}, false)`;
/** Gmail's views of mail that lives elsewhere: All Mail, and Starred. */
const VIEW = sql`coalesce(f.special_use IN ('\\All', '\\Flagged'), false)`;

/**
 * `m` passes `on` and sits in any folder but Trash and Junk. Gmail shows one message in its label folders,
 * All Mail and Starred at once: a copy in All Mail or Starred is left out when a copy of the same message
 * that passes `on` sits in a folder of its own, and a copy in Starred when one sits in All Mail, so each
 * message is listed once (by `idx_messages_account_message_id`, on the few rows that pass `on` only).
 */
const anywhere = (on: (row: 'm' | 'o') => RawBuilder<unknown>) => sql`${on('m')} AND NOT ${folderOf(BIN)}
  AND NOT (m.message_id IS NOT NULL AND ${folderOf(VIEW)} AND EXISTS (
    SELECT 1 FROM messages o JOIN folders f ON f.account_id = o.account_id AND f.path = o.folder
    WHERE o.account_id = m.account_id AND o.message_id = m.message_id AND o.id <> m.id
      AND o.is_deleted = false AND ${on('o')} AND NOT ${BIN}
      AND (NOT ${VIEW} OR (f.special_use = '\\All' AND ${folderOf(sql`f.special_use = '\\Flagged'`)}))))`;

/** The rows of the Suivis list (starred mail anywhere), or of a label's list, or both. */
const listedAnywhere = (o: ListOptions) =>
  anywhere((row) =>
    sql.join(
      [
        ...(o.starredOnly ? [sql`${sql.ref(`${row}.is_starred`)} = true`] : []),
        ...(o.labelKeyword !== undefined ? [hasKeyword(o.labelKeyword, row)] : []),
      ],
      sql` AND `,
    ),
  );

export async function listMessages(db: Database, o: ListOptions): Promise<ListResult> {
  const accounts = await enabledAccounts(db, o.userId);
  const snoozedView = o.folder === SNOOZED_FOLDER;
  const scope = resolveScope(accounts, o.accountId);
  const ids = snoozedView && scope.accountId === null ? accounts.map((a) => a.id) : scope.ids;
  if (ids.length === 0) return { messages: [], total: 0, ...(cursorPageable(o) ? { nextCursor: null } : {}) };

  const conds: RawBuilder<unknown>[] = [sql`m.is_deleted = false`];
  if (o.allFolders && (o.starredOnly || o.labelKeyword !== undefined) && !snoozedView) {
    conds.push(
      scope.accountId !== null
        ? sql`m.account_id = ${scope.accountId}`
        : sql`m.account_id = ANY(${ids}::uuid[])`,
      listedAnywhere(o),
    );
  } else if (scope.accountId !== null) {
    conds.push(sql`m.account_id = ${scope.accountId}`, sql`m.folder = ${o.folder}`);
  } else {
    conds.push(sql`m.account_id = ANY(${ids}::uuid[])`);
    conds.push(
      snoozedView
        ? snoozedRows(ids)
        : o.folder === PROMOTIONS_FOLDER
          ? sql`(m.account_id, m.folder) IN (${promotionFolders(ids)})`
          : sql`m.folder = 'INBOX'`,
    );
  }
  // `is_read = false`, as the old backend and the engine's `folders.unread_count` (the list's `total`) count
  // unread: a NULL is not unread. Written this way the partial index `idx_messages_list_unread` (WHERE
  // is_deleted = false AND is_read = false) applies; `coalesce(is_read, false) = false` is not implied by it.
  if (o.unreadOnly) conds.push(sql`m.is_read = false`);
  // No index of its own: the date-ordered list indexes walk past the unstarred rows (EXPLAIN on the perf seed,
  // 20 000 message Archive with 5 % starred: page 0.6 ms, row count 5 ms). Written as `is_starred = true`
  // so that a partial index on it would apply unchanged.
  if (o.starredOnly) conds.push(sql`m.is_starred = true`);
  if (o.category) conds.push(categoryIs(o.category));
  if (o.labelKeyword !== undefined) conds.push(hasKeyword(o.labelKeyword));
  conds.push(NOT_PLACEHOLDER);
  const where = sql.join(conds, sql` AND `);

  const total = await countTotal(db, o, scope.accountId, ids, snoozedView, where).catch(() => 0);
  const pageable = cursorPageable(o);

  if (o.threaded && !snoozedView) {
    const { messages, total, nextCursor } = await threadedPage(db, o, ids, where, pageable);
    const tail = pageable ? { nextCursor } : {};
    if (o.conversations) {
      const flat = await conversationRows(db, o, ids, where, messages);
      if (messages.length > 0 || (o.offset === 0 && !o.cursor))
        return { messages: flat, total: total ?? 0, groups: messages.length, ...tail };
      const counted = await sql<{ n: number }>`
        SELECT count(DISTINCT m.thread_key)::int AS n FROM messages m WHERE ${where}`
        .execute(db)
        .catch(() => ({ rows: [{ n: 0 }] }));
      return { messages: flat, total: counted.rows[0]?.n ?? 0, groups: 0, ...tail };
    }
    if (messages.length > 0 || (o.offset === 0 && !o.cursor))
      return { messages, total: total ?? 0, threaded: true, ...tail };
    // Past the last page there is no row to carry the count: ask for it.
    const counted = await sql<{ n: number }>`
      SELECT count(DISTINCT m.thread_key)::int AS n FROM messages m WHERE ${where}`
      .execute(db)
      .catch(() => ({ rows: [{ n: 0 }] }));
    return { messages, total: counted.rows[0]?.n ?? 0, threaded: true, ...tail };
  }

  const order = snoozedView ? sql`sz.snooze_until ASC NULLS LAST, m.date DESC, m.id` : orderBy(o, false);
  const snooze = snoozedView
    ? sql`LEFT JOIN LATERAL (SELECT sm.snooze_until, sm.snoozed_folder FROM snoozed_messages sm
        WHERE sm.account_id = m.account_id AND sm.message_id_header = m.message_id AND sm.snoozed_folder = m.folder
        ORDER BY sm.snooze_until LIMIT 1) sz ON true`
    : sql``;
  const snoozeCols = snoozedView ? sql`, sz.snooze_until, sz.snoozed_folder` : sql``;
  if (!pageable) {
    const { rows } = await sql<Record<string, unknown>>`
      SELECT ${ROW_COLUMNS}, ${LIST_EXTRA}, ${CONTACT_PHOTO} AS has_contact_photo ${snoozeCols}
      FROM messages m JOIN email_accounts a ON a.id = m.account_id ${snooze}
      WHERE ${where}
      ORDER BY ${order}
      LIMIT ${o.limit} OFFSET ${o.offset}`.execute(db);
    return { messages: rows, total };
  }
  // One row more than the page says whether another page follows, so the last page ends on null.
  const after = o.cursor
    ? sql` AND ${afterCursor(o.cursor, { starred: sql`coalesce(m.is_starred, false)`, date: sql`m.date`, key: sql`m.id` })}`
    : sql``;
  const { rows } = await sql<Record<string, unknown>>`
    SELECT ${ROW_COLUMNS}, ${LIST_EXTRA}, ${CONTACT_PHOTO} AS has_contact_photo,
           ${cursorDate(sql`m.date`)} AS cursor_date
    FROM messages m JOIN email_accounts a ON a.id = m.account_id
    WHERE ${where}${after}
    ORDER BY ${order}
    LIMIT ${o.limit + 1} OFFSET ${o.cursor ? 0 : o.offset}`.execute(db);
  const more = rows.length > o.limit;
  const page = rows.slice(0, o.limit);
  const last = page.at(-1);
  const nextCursor =
    more && last
      ? encodeCursor({
          t: 0,
          a: o.dir === 'asc' ? 1 : 0,
          f: o.starredFirst ? 1 : 0,
          ...(o.starredFirst ? { s: last.is_starred === true } : {}),
          d: (last.cursor_date as string | null) ?? null,
          k: String(last.id),
        })
      : null;
  return { messages: page.map(({ cursor_date: _d, ...row }) => row), total, nextCursor };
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
  // The folder counters count every category and have no starred counter: these lists count their rows.
  if ((o.category && !snoozedView) || o.starredOnly || o.labelKeyword !== undefined) {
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
  if (o.folder === PROMOTIONS_FOLDER) {
    const { rows } = await sql<{ n: number }>`SELECT coalesce(sum(${col}), 0)::int AS n FROM folders
      WHERE (account_id, path) IN (${promotionFolders(ids)})`.execute(db);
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
  pageable: boolean,
): Promise<{ messages: Record<string, unknown>[]; total: number | null; nextCursor: string | null }> {
  const order = orderBy(o, true);
  // With a cursor, the threads after it are kept once grouped: `total` and `pos` still count them all.
  const page = o.cursor
    ? sql`
      SELECT g.tk, g.starred, g.pos, g.total, g.last_date, g.any_starred FROM (
        SELECT m.thread_key AS tk,
               count(*) FILTER (WHERE m.is_starred)::int AS starred,
               max(m.date) AS last_date, bool_or(coalesce(m.is_starred, false)) AS any_starred,
               row_number() OVER (ORDER BY ${order}) AS pos,
               count(*) OVER ()::int AS total
        FROM messages m WHERE ${where}
        GROUP BY m.thread_key
      ) g
      WHERE ${afterCursor(o.cursor, { starred: sql`g.any_starred`, date: sql`g.last_date`, key: sql`g.tk` })}
      ORDER BY g.pos
      LIMIT ${o.limit + 1}`
    : sql`
      SELECT m.thread_key AS tk,
             count(*) FILTER (WHERE m.is_starred)::int AS starred,
             row_number() OVER (ORDER BY ${order}) AS pos,
             count(*) OVER ()::int AS total
             ${pageable ? sql`, max(m.date) AS last_date, bool_or(coalesce(m.is_starred, false)) AS any_starred` : sql``}
      FROM messages m WHERE ${where}
      GROUP BY m.thread_key
      ORDER BY ${order}
      LIMIT ${pageable ? o.limit + 1 : o.limit} OFFSET ${o.offset}`;
  const { rows } = await sql<Record<string, unknown>>`
    WITH page AS (${page}),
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
      WHERE m.account_id = ANY(${ids}::uuid[]) AND m.is_deleted = false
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
             bool_or(l.has_attachments) OVER (PARTITION BY l.thread_key) AS thread_attachments,
             first_value(l.subject) OVER opener AS opener_subject,
             first_value(l.from_name) OVER opener AS opener_from_name,
             first_value(l.from_email) OVER opener AS opener_from_email,
             first_value(l.sender_verified) OVER opener AS opener_sender_verified,
             first_value(l.sender_failed) OVER opener AS opener_sender_failed,
             first_value(l.has_contact_photo) OVER opener AS opener_photo,
             row_number() OVER (PARTITION BY l.thread_key ORDER BY l.date DESC NULLS LAST, l.is_read ASC, l.id) AS rn
      FROM listed l
      WINDOW opener AS (PARTITION BY l.thread_key ORDER BY l.date ASC NULLS LAST, l.id)
    )
    SELECT r.id, r.uid, r.folder, r.message_id, r.thread_key AS thread_id,
           r.opener_subject AS subject, r.opener_from_name AS from_name, r.opener_from_email AS from_email,
           r.from_name AS reply_from_name, r.from_email AS reply_from_email, r.sender_verified AS reply_sender_verified, r.sender_failed AS reply_sender_failed, r.subject AS reply_subject,
           r.to_addresses, r.cc_addresses, r.reply_to, r.in_reply_to, r.thread_references, r.date, r.snippet,
           r.is_read, r.is_starred, r.thread_attachments AS has_attachments, r.account_id, r.account_name, r.account_email,
           r.account_color, r.delivery_addresses, r.opener_sender_verified AS sender_verified, r.opener_sender_failed AS sender_failed, r.labels, r.category, r.list_unsubscribe, r.list_unsubscribe_post,
           r.is_bulk, r.reaction_emoji, r.is_pinned, r.is_muted, r.is_answered, r.is_forwarded, r.is_replied_all, r.opener_photo AS has_contact_photo,
           coalesce(t.n, 1) AS message_count, r.unread_count,
           (p.starred - CASE WHEN r.is_starred THEN 1 ELSE 0 END) > 0 AS others_starred, p.total AS list_total
           ${pageable ? sql`, ${cursorDate(sql`p.last_date`)} AS cursor_date, p.any_starred AS cursor_starred` : sql``}
    FROM ranked r
    JOIN page p ON p.tk = r.thread_key
    LEFT JOIN totals t ON t.tk = r.thread_key
    WHERE r.rn = 1
    ORDER BY p.pos`.execute(db);
  const total = rows.length > 0 ? Number(rows[0]?.list_total) : null;
  const strip = ({ list_total: _t, cursor_date: _d, cursor_starred: _s, ...row }: Record<string, unknown>) =>
    row;
  if (!pageable) return { messages: rows.map(strip), total, nextCursor: null };
  // The page asked one thread more than `limit`: its presence says another page follows.
  const more = rows.length > o.limit;
  const kept = rows.slice(0, o.limit);
  const last = kept.at(-1);
  const nextCursor =
    more && last
      ? encodeCursor({
          t: 1,
          a: o.dir === 'asc' ? 1 : 0,
          f: o.starredFirst ? 1 : 0,
          ...(o.starredFirst ? { s: last.cursor_starred === true } : {}),
          d: (last.cursor_date as string | null) ?? null,
          k: String(last.thread_id),
        })
      : null;
  return { messages: kept.map(strip), total, nextCursor };
}

/** Mails of one conversation a page carries at most; `conversation.more` says that the listed ones were cut. */
export const CONVERSATION_MEMBER_CAP = 100;

/** A Sent folder of the account: its special-use, the folder mapped to `sent`, or a stock name at the top level. */
const IN_SENT = sql`EXISTS (SELECT 1 FROM folders sf WHERE sf.account_id = m.account_id AND sf.path = m.folder
  AND (sf.special_use = '\\Sent' OR sf.path = a.folder_mappings->>'sent'
    OR (lower(sf.name) IN ('sent', 'sent items', 'sent mail', 'sent messages', 'envoyés', 'envoyes', 'éléments envoyés', 'gesendet')
        AND sf.path = sf.name)))`;

/**
 * The mails of the page's threads, flat and in thread order, newest first inside a thread: the thread's mails
 * that pass `where` (role `folder`) and, as context, the user's own mails of its Sent folders (role `sent`),
 * which a group action never moves or deletes. One statement for the whole page, at most `CONVERSATION_MEMBER_CAP`
 * mails a thread, the listed ones before the sent context: many sent replies never push a mail of the folder out.
 * Copies of one email in one account count once, the listed copy first. Sent context is left out when the list is
 * filtered (unread, category): a filtered list says which mails match, not the whole exchange.
 */
async function conversationRows(
  db: Database,
  o: ListOptions,
  ids: string[],
  where: RawBuilder<unknown>,
  threads: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  if (threads.length === 0) return [];
  const keys = threads.map((t) => String(t.thread_id));
  const context =
    !o.unreadOnly && !o.category ? sql`OR (${IN_SENT} AND NOT ${IS_DRAFT} AND ${NOT_PLACEHOLDER})` : sql``;
  const { rows } = await sql<Record<string, unknown>>`
    SELECT y.* FROM (
      SELECT x.*, row_number() OVER (PARTITION BY x.thread_key
               ORDER BY x.listed DESC, x.date DESC NULLS LAST, x.id) AS rn,
             count(*) FILTER (WHERE x.listed) OVER (PARTITION BY x.thread_key)::int AS listed_n
      FROM (
        SELECT DISTINCT ON (m.account_id, m.thread_key, coalesce(m.message_id, m.id::text))
               ${ROW_COLUMNS}, ${LIST_EXTRA}, ${CONTACT_PHOTO} AS has_contact_photo, m.thread_key,
               coalesce((${where}), false) AS listed
        FROM messages m JOIN email_accounts a ON a.id = m.account_id
        WHERE m.thread_key = ANY(${keys}::text[]) AND m.account_id = ANY(${ids}::uuid[]) AND m.is_deleted = false
          AND ((${where}) ${context})
        ORDER BY m.account_id, m.thread_key, coalesce(m.message_id, m.id::text),
                 (NOT coalesce((${where}), false)), (m.folder <> 'INBOX'), m.date ASC
      ) x
    ) y
    WHERE y.rn <= ${CONVERSATION_MEMBER_CAP}
    ORDER BY y.thread_key, y.date DESC NULLS LAST, y.id`.execute(db);
  const byThread = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const list = byThread.get(String(r.thread_key)) ?? [];
    list.push(r);
    byThread.set(String(r.thread_key), list);
  }
  const out: Record<string, unknown>[] = [];
  for (const t of threads) {
    const members = byThread.get(String(t.thread_id)) ?? [];
    const more = Number(members[0]?.listed_n ?? 0) > members.filter((m) => m.listed === true).length;
    for (const m of members) {
      const { thread_key: _k, rn: _r, listed, listed_n: _n, ...row } = m;
      out.push({
        ...row,
        conversation: {
          thread_id: t.thread_id,
          count: t.message_count,
          subject: t.subject ?? null,
          role: listed === true ? 'folder' : 'sent',
          more,
        },
      });
    }
  }
  return out;
}

export type CategoryCountsResult = { counts: Record<string, number>; totals?: Record<string, number> };

/**
 * The statement behind the category badges. `is_deleted = false` and `folder = 'INBOX'` are written as the partial
 * index `idx_messages_inbox_category_counts` (migration 0020) declares them: a `coalesce(is_deleted, false)` here
 * made the planner read the whole table of every folder (mail/indexes.test.ts).
 */
export const categoryCountsQuery = (accountIds: readonly string[]) => sql<{
  category: string;
  unread: number;
  total: number;
}>`
  SELECT coalesce(m.category, 'primary') AS category,
         count(*) FILTER (WHERE NOT coalesce(m.is_read, false))::int AS unread,
         count(*)::int AS total
  FROM messages m
  WHERE m.account_id = ANY(${accountIds as string[]}::uuid[]) AND m.folder = 'INBOX'
    AND m.is_deleted = false AND ${NOT_PLACEHOLDER}
  GROUP BY 1`;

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
  const { rows } = await categoryCountsQuery(scope.ids).execute(db);
  const counts: Record<string, number> = {};
  const totals: Record<string, number> = {};
  for (const r of rows) {
    counts[r.category] = r.unread;
    totals[r.category] = r.total;
  }
  return { counts, totals };
}
