// Reads served from Postgres (specs/api/mail-read.md): folders and counts, a thread, one message,
// resolve, reactions. Lists are in lists.ts, search in search.ts.
import type { Database } from '@plimail/core';
import { folderAllowanceMs, type StatusCadence } from '@plimail/imap';
import { sql } from 'kysely';
import { excludedPaths, isInbox } from '../accounts/syncedFolders.ts';
import { LIST_EXTRA, ROW_COLUMNS } from './lists.ts';
import { enabledAccounts, IN_TRASH, IS_DRAFT, LIVE_SNOOZE, LOOSE_UUID, unifiedIds } from './store.ts';

/** Counts observed longer ago than this are stale (INBOX). */
export const STATUS_STALE_MS = 180_000;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** The STATUS cadence the engine measured for an account, or null (not measured yet, or no real engine). */
export type CadenceOf = (accountId: string) => StatusCadence | null;

const noCadence: CadenceOf = () => null;

/**
 * The measured cadence of the real engine (`ImapMailEngine.statusCadence`), which is not part of the
 * `MailEngine` contract: another engine (the fake one of the tests) gives none, and the fixed allowances apply.
 */
export function cadenceOf(engine: unknown): CadenceOf {
  const read = (engine as { statusCadence?: unknown } | null)?.statusCadence;
  if (typeof read !== 'function') return noCadence;
  return (accountId) => {
    try {
      return (read as CadenceOf).call(engine, accountId) ?? null;
    } catch {
      return null;
    }
  };
}

/**
 * How old the counts of a folder may be (packages/imap SPEC rule 76): INBOX is asked every cycle, the other
 * folders once per rotation, so their allowance follows the cadence the engine measured for the account
 * (a poll-only account with 24 folders takes minutes per rotation), and shrinks again when it stalls.
 */
export function staleAllowanceMs(
  path: string,
  selectableFolders: number,
  cadence: StatusCadence | null = null,
  now = Date.now(),
): number {
  return folderAllowanceMs(path, selectableFolders, cadence, now);
}

export async function listFolders(
  db: Database,
  userId: string,
  accountId: string,
  now = Date.now(),
  cadence: CadenceOf = noCadence,
) {
  const account = await db
    .selectFrom('email_accounts')
    .select('id')
    .where('id', '=', sql<string>`${accountId}::text::uuid`)
    .where('user_id', '=', userId)
    .executeTakeFirst()
    .catch(() => undefined);
  if (!account) return null;
  const rows = await db
    .selectFrom('folders')
    .selectAll()
    .where('account_id', '=', account.id)
    .orderBy('path')
    .execute();
  const selectable = rows.filter((r) => !r.no_select).length;
  const measured = cadence(account.id);
  const excluded = await excludedPaths(db, account.id);
  return rows.map((r) => {
    const known =
      r.server_counts_at !== null && r.server_total_count !== null && r.server_unread_count !== null;
    const age = r.server_counts_at ? now - new Date(r.server_counts_at).getTime() : Number.POSITIVE_INFINITY;
    return {
      id: r.id,
      account_id: r.account_id,
      path: r.path,
      name: r.name,
      delimiter: r.delimiter,
      special_use: r.special_use,
      no_select: r.no_select,
      total_count: known ? num(r.server_total_count) : null,
      unread_count: known ? num(r.server_unread_count) : null,
      cached_total_count: r.total_count ?? 0,
      cached_unread_count: r.unread_count ?? 0,
      counts_known: known,
      counts_stale:
        !known || r.status_error !== null || age > staleAllowanceMs(r.path, selectable, measured, now),
      server_counts_at: r.server_counts_at,
      status_attempt_revision: r.status_attempt_revision,
      synced: isInbox(r.path) || !excluded.has(r.path),
    };
  });
}

export async function unreadCounts(
  db: Database,
  userId: string,
  now = Date.now(),
  cadence: CadenceOf = noCadence,
) {
  const rows = await db
    .selectFrom('email_accounts as a')
    .leftJoin('folders as f', (j) => j.onRef('f.account_id', '=', 'a.id').on('f.path', '=', 'INBOX'))
    .select([
      'a.id as account_id',
      'a.include_in_unified_inbox',
      'f.server_unread_count',
      'f.server_total_count',
      'f.server_counts_at',
      'f.server_count_revision',
      'f.status_attempt_revision',
      'f.status_error',
    ])
    .where('a.user_id', '=', userId)
    .where('a.enabled', '=', true)
    .execute();
  const byAccount: Record<string, number | null> = {};
  const snapshots: Record<string, unknown> = {};
  let total = 0;
  let complete = true;
  for (const r of rows) {
    const known = r.server_unread_count !== null && r.server_counts_at !== null;
    const count = known ? Number(r.server_unread_count) : null;
    const stale =
      !known ||
      r.status_error !== null ||
      now - new Date(r.server_counts_at as Date).getTime() >
        staleAllowanceMs('INBOX', 1, cadence(r.account_id), now);
    byAccount[r.account_id] = count;
    snapshots[r.account_id] = {
      totalCount: known ? num(r.server_total_count) : null,
      revision: r.server_count_revision ?? '0',
      attemptRevision: r.status_attempt_revision ?? r.server_count_revision ?? '0',
      observedAt: r.server_counts_at ?? null,
      stale,
      known,
    };
    if (r.include_in_unified_inbox !== false) {
      if (count !== null) total += count;
      if (stale) complete = false;
    }
  }
  const snoozed = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM snoozed_messages sm
    JOIN email_accounts a ON a.id = sm.account_id AND a.user_id = ${userId} AND a.enabled
    WHERE sm.user_id = ${userId} AND ${LIVE_SNOOZE}`
    .execute(db)
    .then((r) => r.rows[0]?.n ?? 0)
    .catch(() => 0);
  const scheduled = await sql<{ pending: number; attention: number }>`
    SELECT count(*) FILTER (WHERE status IN ('scheduled', 'editing', 'sending'))::int AS pending,
           count(*) FILTER (WHERE status IN ('failed', 'paused', 'uncertain'))::int AS attention
    FROM scheduled_messages WHERE user_id = ${userId}`
    .execute(db)
    .then((r) => ({ pending: r.rows[0]?.pending ?? 0, attention: r.rows[0]?.attention ?? 0 }))
    .catch(() => ({ pending: 0, attention: 0 }));
  return { total, byAccount, snapshots, complete, snoozed, scheduled };
}

/** Most messages a thread answers: the newest ones, so a mailing-list subject cannot return every row. */
export const MAX_THREAD_MESSAGES = 500;

/**
 * Every message of a thread from every folder, oldest first. Copies of one email in one account
 * collapse to one (INBOX first, else the oldest); copies in two accounts both stay. Past
 * `MAX_THREAD_MESSAGES`, only the newest ones, and `truncated`.
 */
export async function getThread(
  db: Database,
  userId: string,
  threadId: string,
  unified: boolean,
): Promise<{ messages: Record<string, unknown>[]; truncated: boolean }> {
  const accounts = await enabledAccounts(db, userId);
  const ids = unified ? unifiedIds(accounts) : accounts.map((a) => a.id);
  if (ids.length === 0) return { messages: [], truncated: false };
  const { rows } = await sql<Record<string, unknown>>`
    WITH deduped AS (
      SELECT DISTINCT ON (m.account_id, coalesce(m.message_id, m.id::text))
             ${ROW_COLUMNS}, m.thread_id, ${LIST_EXTRA}, ${UNSUBSCRIPTION},
             ${IS_DRAFT} AS is_draft, ${IN_TRASH} AS in_trash
      FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE m.is_deleted = false AND m.account_id = ANY(${ids}::uuid[]) AND m.thread_key = ${threadId}
      ORDER BY m.account_id, coalesce(m.message_id, m.id::text), (m.folder <> 'INBOX'), m.date ASC
    )
    SELECT * FROM (
      SELECT * FROM deduped ORDER BY date DESC NULLS FIRST, account_id DESC, id DESC
      LIMIT ${MAX_THREAD_MESSAGES + 1}
    ) newest ORDER BY date ASC NULLS LAST, account_id, id`.execute(db);
  // One row more than the cap tells a cut thread; that row is the oldest one, dropped.
  const truncated = rows.length > MAX_THREAD_MESSAGES;
  return { messages: truncated ? rows.slice(1) : rows, truncated };
}

/**
 * `unsubscribed_at` only for what is done. A row marked before the state existed was marked when a page or an
 * address was merely given too: `unknown`, never done.
 */
const UNSUBSCRIPTION = sql`CASE WHEN m.unsubscribe_state = 'done' THEN m.unsubscribed_at END AS unsubscribed_at,
  coalesce(m.unsubscribe_state, CASE WHEN m.unsubscribed_at IS NOT NULL THEN 'unknown' END) AS unsubscribe_state`;

const DETAIL = sql`${ROW_COLUMNS}, ${LIST_EXTRA}, ${UNSUBSCRIPTION}`;

export async function getMessage(db: Database, userId: string, id: string) {
  const { rows } = await sql<Record<string, unknown>>`
    SELECT ${DETAIL}, m.thread_key AS thread_id FROM messages m JOIN email_accounts a ON a.id = m.account_id
    WHERE m.id = ${id} AND a.user_id = ${userId} AND m.is_deleted = false`.execute(db);
  return withoutListOnly(rows[0]);
}

/** The single-message answer has no `is_bulk` nor `reaction_emoji` (column M of the spec table). */
function withoutListOnly(row: Record<string, unknown> | undefined) {
  if (!row) return undefined;
  const { is_bulk: _b, reaction_emoji: _r, ...rest } = row;
  return rest;
}

/** By Message-ID first (INBOX copy, then newest), then by row id when `ref` is a UUID. */
export async function resolveMessage(db: Database, userId: string, ref: string, accountId?: string) {
  const account = accountId ? sql`AND m.account_id = ${accountId}` : sql``;
  const byHeader = await sql<Record<string, unknown>>`
    SELECT ${DETAIL}, m.thread_id FROM messages m JOIN email_accounts a ON a.id = m.account_id
    WHERE a.user_id = ${userId} AND m.message_id = ${ref} AND m.is_deleted = false ${account}
    ORDER BY (m.folder <> 'INBOX'), m.date DESC NULLS LAST, m.id
    LIMIT 1`.execute(db);
  if (byHeader.rows[0]) return withoutListOnly(byHeader.rows[0]);
  if (!LOOSE_UUID.test(ref)) return undefined;
  const byId = await sql<Record<string, unknown>>`
    SELECT ${DETAIL}, m.thread_id FROM messages m JOIN email_accounts a ON a.id = m.account_id
    WHERE a.user_id = ${userId} AND m.id = ${ref} AND m.is_deleted = false ${account}`.execute(db);
  return withoutListOnly(byId.rows[0]);
}

/** The old backend's column width: a longer Message-ID is stored cut (see `STORED_ID_LIMIT` in imap). */
const STORED_MESSAGE_ID_CHARS = 500;

/**
 * The stored spellings one Message-ID may have (specs/api/mail-read.md#mailmessagebymessageid): with and
 * without angle brackets, the domain (right of the last `@`) as given and lowercased (RFC 5322: the
 * domain is case-insensitive, the left part is not), each also cut at the stored width. `null` when the
 * value is no Message-ID.
 */
export function messageIdForms(raw: string): string[] | null {
  let id = raw.replace(/\s+/g, '');
  if (id.startsWith('<') && id.endsWith('>')) id = id.slice(1, -1);
  if (id === '' || /[<>]/.test(id)) return null;
  const at = id.lastIndexOf('@');
  const lowered = at > 0 ? id.slice(0, at + 1) + id.slice(at + 1).toLowerCase() : id;
  const forms = new Set<string>();
  for (const base of [id, lowered]) {
    for (const form of [`<${base}>`, base]) {
      forms.add(form);
      if (form.length > STORED_MESSAGE_ID_CHARS) forms.add(form.slice(0, STORED_MESSAGE_ID_CHARS));
    }
  }
  return [...forms];
}

/** A spelling without brackets, its domain (right of the last `@`) lowercased: what RFC 5322 compares. */
export function messageIdKey(form: string): string {
  const bare = form.replace(/^</, '').replace(/>$/, '');
  const at = bare.lastIndexOf('@');
  return at > 0 ? bare.slice(0, at + 1) + bare.slice(at + 1).toLowerCase() : bare;
}

/** `messageIdKey` of the stored column, in SQL. */
const STORED_KEY = sql`(CASE WHEN b ~ '^.+@[^@]*$'
  THEN substring(b from '^(.+)@[^@]*$') || '@' || lower(substring(b from '^.+@([^@]*)$')) ELSE b END)`;

type Located = { id: string; accountId: string; folder: string; subject: string | null };

/**
 * Where the user's synced copy of a Message-ID is: the INBOX copy first, then the newest, then the
 * smallest row id, so the answer is the same on every call. The exact spellings go through the
 * `(account_id, message_id)` index; only when none matches, a second pass compares the domain of every
 * stored spelling case-insensitively (the user's rows whose lowercased id matches, then the exact key).
 */
export async function messageByMessageId(db: Database, userId: string, forms: readonly string[]) {
  const order = sql`ORDER BY (m.folder <> 'INBOX'), m.date DESC NULLS LAST, m.id LIMIT 1`;
  const exact = await sql<Located>`
    SELECT m.id, m.account_id AS "accountId", m.folder, m.subject
    FROM messages m JOIN email_accounts a ON a.id = m.account_id
    WHERE a.user_id = ${userId} AND m.message_id = ANY(${forms as string[]}::text[])
      AND coalesce(m.is_deleted, false) = false
    ${order}`.execute(db);
  if (exact.rows[0]) return exact.rows[0];
  const lowered = [...new Set(forms.map((f) => f.toLowerCase()))];
  const keys = [...new Set(forms.map(messageIdKey))];
  const folded = await sql<Located>`
    SELECT m.id, m.account_id AS "accountId", m.folder, m.subject
    FROM messages m JOIN email_accounts a ON a.id = m.account_id,
      LATERAL (SELECT regexp_replace(m.message_id, '^<|>$', '', 'g') AS b) s
    WHERE a.user_id = ${userId} AND lower(m.message_id) = ANY(${lowered}::text[])
      AND ${STORED_KEY} = ANY(${keys}::text[])
      AND coalesce(m.is_deleted, false) = false
    ${order}`.execute(db);
  return folded.rows[0];
}

/** Reactions (RFC 9078) to a message in its own account, one per reaction, at most 200. */
export async function getReactions(db: Database, accountId: string, messageId: string) {
  const { rows } = await sql<Record<string, unknown>>`
    SELECT * FROM (
      SELECT DISTINCT ON (m.message_id)
             m.id, m.uid, m.folder, m.account_id, m.message_id, m.in_reply_to, m.from_name, m.from_email,
             m.date, coalesce(m.is_read, false) AS is_read, m.reaction_emoji
      FROM messages m
      WHERE m.account_id = ${accountId} AND m.in_reply_to = ${messageId} AND m.reaction_parts IS NOT NULL
        AND m.is_deleted = false AND m.reaction_emoji IS NOT NULL
      ORDER BY m.message_id, (m.folder <> 'INBOX'), m.date
    ) r ORDER BY r.date ASC NULLS LAST, r.id
    LIMIT 200`.execute(db);
  return rows;
}
