// Database helpers shared by the mail routes: the user's account scope, ownership lookups, the folder
// roles (Trash, Drafts, Spam, Archive) and the cached folder counters. Schema: packages/core/src/db.types.ts.
import type { MessageRef } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { type RawBuilder, sql } from 'kysely';

/** The loose UUID the old backend accepts (any version nibble). */
export const LOOSE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ScopeAccount = { id: string; include_in_unified_inbox: boolean | null };

/** The user's enabled accounts. */
export async function enabledAccounts(db: Database, userId: string): Promise<ScopeAccount[]> {
  return db
    .selectFrom('email_accounts')
    .select(['id', 'include_in_unified_inbox'])
    .where('user_id', '=', userId)
    .where('enabled', '=', true)
    .orderBy('sort_order')
    .orderBy('created_at')
    .execute();
}

/** In the unified scope: enabled, and not taken out of the unified inbox. */
export const unifiedIds = (accounts: ScopeAccount[]): string[] =>
  accounts.filter((a) => a.include_in_unified_inbox !== false).map((a) => a.id);

/**
 * An `accountId` that is one of the user's enabled accounts selects it; anything else falls back to the
 * unified scope, silently (specs/api/mail-read.md, common rules).
 */
export function resolveScope(
  accounts: ScopeAccount[],
  accountId: string | undefined,
): { accountId: string | null; ids: string[] } {
  if (accountId && accounts.some((a) => a.id === accountId)) return { accountId, ids: [accountId] };
  return { accountId: null, ids: unifiedIds(accounts) };
}

/** The account if it is the user's (enabled or not), else null. */
export async function ownedAccount(db: Database, userId: string, accountId: string) {
  return db
    .selectFrom('email_accounts')
    .select(['id', 'folder_mappings', 'enabled'])
    .where('id', '=', accountId)
    .where('user_id', '=', userId)
    .executeTakeFirst();
}

/** A message row as the action routes need it. `uid` is a decimal string (BIGINT). */
export type OwnedMessage = {
  id: string;
  account_id: string;
  folder: string;
  uid: string;
  message_id: string | null;
  is_read: boolean;
  is_starred: boolean;
  is_deleted: boolean;
  subject: string | null;
  /** With `date` (the INTERNALDATE), the evidence that names a message without a Message-ID. */
  from_email?: string | null;
  date?: Date | string | null;
  thread_id: string | null;
  in_reply_to: string | null;
  thread_references: string | null;
  /** The UIDVALIDITY of the row's folder as last synced (a decimal string, BIGINT), null when unknown. */
  uid_validity: string | null;
  account_enabled: boolean;
};

/** The UIDVALIDITY of the folder of `m`, as a column of a message query. */
export const FOLDER_UID_VALIDITY = sql<string | null>`(SELECT f.uid_validity FROM folders f
  WHERE f.account_id = m.account_id AND f.path = m.folder)`;

/** The user's message rows among `ids` (any account of theirs, deleted rows included). */
export async function ownedMessages(db: Database, userId: string, ids: string[]): Promise<OwnedMessage[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .selectFrom('messages as m')
    .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
    .select([
      'm.id',
      'm.account_id',
      'm.folder',
      'm.uid',
      'm.message_id',
      'm.subject',
      'm.from_email',
      'm.date',
      'm.thread_id',
      'm.in_reply_to',
      'm.thread_references',
    ])
    .select((eb) => [
      eb.fn.coalesce('m.is_read', sql<boolean>`false`).as('is_read'),
      eb.fn.coalesce('m.is_starred', sql<boolean>`false`).as('is_starred'),
      'm.is_deleted',
      eb.fn.coalesce('a.enabled', sql<boolean>`true`).as('account_enabled'),
      FOLDER_UID_VALIDITY.as('uid_validity'),
    ])
    .where('a.user_id', '=', userId)
    .where('m.id', 'in', ids)
    .execute();
  return rows as OwnedMessage[];
}

/** One live (not deleted) message of the user, or undefined. */
export async function ownedMessage(
  db: Database,
  userId: string,
  id: string,
): Promise<OwnedMessage | undefined> {
  const [row] = await ownedMessages(db, userId, [id]);
  return row && !row.is_deleted ? row : undefined;
}

/**
 * The engine ref of a row. With the folder's UIDVALIDITY when the row carries it, so the engine refuses a
 * UID read before the folder was renumbered (`uidvalidity_changed`) instead of acting on another message.
 */
export const refOf = (
  row: Pick<OwnedMessage, 'account_id' | 'folder' | 'uid' | 'message_id'> &
    Partial<Pick<OwnedMessage, 'subject' | 'from_email' | 'date'>> & {
      uid_validity?: string | number | null;
    },
): MessageRef => ({
  accountId: row.account_id,
  folder: row.folder,
  uid: Number(row.uid),
  ...(row.uid_validity !== null && row.uid_validity !== undefined
    ? { uidValidity: Number(row.uid_validity) }
    : {}),
  messageId: row.message_id,
  // Some senders (Proxmox among them) omit the Message-ID: the engine then needs sender, subject and
  // INTERNALDATE to prove the UID still holds this message before it moves it.
  ...(!row.message_id?.trim() && row.date
    ? { fallback: { from: row.from_email ?? null, subject: row.subject ?? null, internalDate: row.date } }
    : {}),
});

// ── Folder roles ──────────────────────────────────────────────────────────────
//
// A mapping in `email_accounts.folder_mappings` wins when it names a selectable folder of the account.
// Otherwise Trash and Drafts are found by special-use, or by a stock name at the top level or directly
// under INBOX (a word inside a user's folder name never counts: deleting from Trash or Drafts is
// permanent). Spam by special-use or a localized name; Archive by special-use, then name, then `\All`.

const TOP_LEVEL = sql`(f.path = f.name OR upper(f.path) = ('INBOX' || f.delimiter || upper(f.name)))`;
export const TRASH_RULE = sql`(f.special_use = '\\Trash' OR (lower(f.name) IN ('trash', 'deleted', 'deleted items', 'deleted messages') AND ${TOP_LEVEL}))`;
const DRAFTS_RULE = sql`(f.special_use = '\\Drafts' OR (lower(f.name) IN ('drafts', 'draft') AND ${TOP_LEVEL}))`;
export const SPAM_RULE = sql`(f.special_use = '\\Junk' OR lower(f.name) ~ '(spam|junk|bulk|indesiderata|spamverdacht|courrier ind|posta indesiderata)')`;
const ARCHIVE_RULE = sql`(f.special_use = '\\Archive' OR lower(f.name) LIKE '%archive%' OR f.special_use = '\\All')`;

export type FolderRole = 'trash' | 'drafts' | 'spam' | 'archive';

const RULES: Record<FolderRole, { rule: RawBuilder<unknown>; rank: RawBuilder<unknown> }> = {
  trash: { rule: TRASH_RULE, rank: sql`CASE WHEN f.special_use = '\\Trash' THEN 0 ELSE 1 END` },
  drafts: { rule: DRAFTS_RULE, rank: sql`CASE WHEN f.special_use = '\\Drafts' THEN 0 ELSE 1 END` },
  spam: { rule: SPAM_RULE, rank: sql`CASE WHEN f.special_use = '\\Junk' THEN 0 ELSE 1 END` },
  archive: {
    rule: ARCHIVE_RULE,
    rank: sql`CASE WHEN f.special_use = '\\Archive' THEN 0 WHEN lower(f.name) LIKE '%archive%' THEN 1 ELSE 2 END`,
  },
};

export type FolderMappings = Partial<Record<string, string>>;

export function mappingsOf(value: unknown): FolderMappings {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as FolderMappings) : {};
}

async function usableMapping(db: Database, accountId: string, path: string | undefined) {
  if (!path) return null;
  const row = await db
    .selectFrom('folders')
    .select('path')
    .where('account_id', '=', accountId)
    .where('path', '=', path)
    .where('no_select', '=', false)
    .executeTakeFirst();
  return row?.path ?? null;
}

/** Every folder of the account that plays `role` (the mapping alone when it is usable). */
export async function rolePaths(
  db: Database,
  accountId: string,
  mappings: FolderMappings,
  role: FolderRole,
): Promise<Set<string>> {
  const mapped = await usableMapping(db, accountId, mappings[role]);
  if (mapped) return new Set([mapped]);
  const { rows } = await sql<{ path: string }>`
    SELECT f.path FROM folders f WHERE f.account_id = ${accountId} AND ${RULES[role].rule}
    ORDER BY ${RULES[role].rank}, f.path`.execute(db);
  return new Set(rows.map((r) => r.path));
}

/** The folder to move mail to for `role`, or null when the account has none. */
export async function roleFolder(
  db: Database,
  accountId: string,
  mappings: FolderMappings,
  role: FolderRole,
): Promise<string | null> {
  const [first] = await rolePaths(db, accountId, mappings, role);
  return first ?? null;
}

export async function folderRow(db: Database, accountId: string, path: string) {
  return db
    .selectFrom('folders')
    .select(['id', 'path', 'name', 'delimiter', 'special_use', 'no_select'])
    .where('account_id', '=', accountId)
    .where('path', '=', path)
    .executeTakeFirst();
}

/** Moves the cached counters of a folder by deltas, never below 0. Best effort. */
export async function adjustCounts(
  db: Database,
  accountId: string,
  path: string,
  totalDelta: number,
  unreadDelta: number,
): Promise<void> {
  if (totalDelta === 0 && unreadDelta === 0) return;
  await db
    .updateTable('folders')
    .set({
      total_count: sql`greatest(0, coalesce(total_count, 0) + ${totalDelta})`,
      unread_count: sql`greatest(0, coalesce(unread_count, 0) + ${unreadDelta})`,
    })
    .where('account_id', '=', accountId)
    .where('path', '=', path)
    .execute()
    .catch(() => {});
}

/**
 * The count deltas of one action over many messages, written once per folder by `flush`: a bulk read of 200
 * messages in one folder is one folder UPDATE, so one change feed row for the folder (and one WAL record),
 * not 200. Signs are summed per folder before the clamp at 0, which only differs from
 * one write per message when a cached count was already wrong; the folder's next sync recounts it anyway.
 */
export class CountDeltas {
  private readonly byFolder = new Map<
    string,
    { accountId: string; path: string; total: number; unread: number }
  >();

  add(accountId: string, path: string, totalDelta: number, unreadDelta: number): void {
    const key = `${accountId}\u0000${path}`;
    const d = this.byFolder.get(key) ?? { accountId, path, total: 0, unread: 0 };
    d.total += totalDelta;
    d.unread += unreadDelta;
    this.byFolder.set(key, d);
  }

  /** One `adjustCounts` per folder with a nonzero delta, then empty. Best effort, as `adjustCounts`. */
  async flush(db: Database): Promise<void> {
    const pending = [...this.byFolder.values()];
    this.byFolder.clear();
    for (const d of pending) await adjustCounts(db, d.accountId, d.path, d.total, d.unread);
  }
}

/**
 * Hides UID-only rows whose envelope has not been fetched yet (`m` is the messages alias). The predicate of
 * `idx_messages_thread_page` (migration 0012) repeats it word for word: change both or the threaded list
 * loses its index (mail/indexes.test.ts).
 */
export const NOT_PLACEHOLDER = sql`NOT (m.message_id IS NULL AND (m.subject IS NULL OR m.subject = '(no subject)') AND coalesce(m.snippet, '') = '')`;

/** A draft: `\Draft` flag, or in a Drafts folder of its account (alias `m`). */
export const IS_DRAFT = sql<boolean>`(coalesce(m.flags ? '\\Draft', false) OR EXISTS (
  SELECT 1 FROM folders f WHERE f.account_id = m.account_id AND f.path = m.folder
    AND (${DRAFTS_RULE} OR f.path = (SELECT ea.folder_mappings->>'drafts' FROM email_accounts ea WHERE ea.id = m.account_id))))`;

/** In a Trash folder of its account (the usable mapping alone when there is one). */
export const IN_TRASH = sql<boolean>`EXISTS (
  SELECT 1 FROM folders f WHERE f.account_id = m.account_id AND f.path = m.folder
    AND coalesce(f.path = (
      SELECT uf.path FROM folders uf JOIN email_accounts ea ON ea.id = uf.account_id
      WHERE uf.account_id = m.account_id AND uf.path = ea.folder_mappings->>'trash' AND uf.no_select = false
    ), ${TRASH_RULE}))`;

/** In a Junk folder of its account (the usable mapping alone when there is one). */
export const IN_JUNK = sql<boolean>`EXISTS (
  SELECT 1 FROM folders f WHERE f.account_id = m.account_id AND f.path = m.folder
    AND coalesce(f.path = (
      SELECT uf.path FROM folders uf JOIN email_accounts ea ON ea.id = uf.account_id
      WHERE uf.account_id = m.account_id AND uf.path = ea.folder_mappings->>'spam' AND uf.no_select = false
    ), ${SPAM_RULE}))`;

/** A snooze record (alias `sm`) counts while its message is still in the snoozed folder. */
export const LIVE_SNOOZE = sql<boolean>`EXISTS (
  SELECT 1 FROM messages lm WHERE lm.account_id = sm.account_id AND lm.message_id = sm.message_id_header
    AND lm.folder = sm.snoozed_folder AND lm.is_deleted = false)`;
