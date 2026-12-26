// The database side of the Promotions folder (specs/api/promotions.md): the setting of an account, what decides for one
// mail, and the memory of what was filed. Shared by the engine (new mail) and the API (the mail of the last 30 days, the
// way back). Every query is about one account or one person, named by the caller.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { providerProfile } from '../conn/profiles.ts';
import { loadFolderRoles } from '../sync/exec/folderList.ts';
import { isPromotion, isProtectedSender, isProtectedSubject, plainText } from './classify.ts';

export type PromotionMode = 'off' | 'trial' | 'on';
export type SenderPlace = 'inbox' | 'promotions';
/** Why an account cannot have the folder. */
export type PromotionsUnavailable = 'gmail' | 'jmap' | 'read_only';

/** Longest Message-ID remembered (a B-tree entry is at most 2 700 bytes): a mail with a longer one stays in the inbox. */
export const MAX_MESSAGE_ID = 900;
/** Mail older than this is never « new », wherever it comes from: a second guard behind the memory. */
export const NEW_MAIL_DAYS = 7;
/** How long the memory of a mail that is in no folder any more is kept. */
export const FORGET_AFTER_DAYS = 180;
/** A move nobody finished (a crash) may be asked again by the person after this long. */
const STALE_MOVE = sql`interval '15 minutes'`;

export type PromotionsAccount = {
  accountId: string;
  userId: string;
  mode: PromotionMode;
  /** The folder on the server; null before the first activation. */
  folder: string | null;
  /** The folder is there, can hold mail and is synced. */
  folderReady: boolean;
  enabledAt: Date | null;
  unavailable: PromotionsUnavailable | null;
};

export async function promotionsAccount(
  db: Database,
  accountId: string,
  readOnly: boolean,
): Promise<PromotionsAccount | null> {
  const { rows } = await sql<{
    user_id: string;
    protocol: string;
    imap_host: string | null;
    oauth_provider: string | null;
    mode: PromotionMode | null;
    folder: string | null;
    enabled_at: Date | null;
    ready: boolean;
  }>`SELECT a.user_id, a.protocol, a.imap_host, a.oauth_provider, p.mode, p.folder, p.enabled_at,
      EXISTS (SELECT 1 FROM folders f WHERE f.account_id = a.id AND f.path = p.folder AND f.no_select IS NOT TRUE
        AND NOT EXISTS (SELECT 1 FROM folder_sync_exclusions x WHERE x.account_id = a.id AND x.path = f.path)) AS ready
    FROM email_accounts a LEFT JOIN account_promotions p ON p.account_id = a.id
    WHERE a.id = ${accountId}`.execute(db);
  const r = rows[0];
  if (!r) return null;
  const gmail =
    r.oauth_provider === 'google' || providerProfile(r.imap_host ?? '', r.oauth_provider).name === 'google';
  return {
    accountId,
    userId: r.user_id,
    mode: r.mode ?? 'off',
    folder: r.folder,
    folderReady: r.ready,
    enabledAt: r.enabled_at ? new Date(r.enabled_at) : null,
    unavailable: r.protocol === 'jmap' ? 'jmap' : gmail ? 'gmail' : readOnly ? 'read_only' : null,
  };
}

/** Why a mail goes to the folder: its sender always does, its subject, or a campaign with a shop word. */
export type FileReason = 'sender' | 'subject' | 'campaign';

export type PromotionCandidate = {
  id: string;
  uid: number;
  uidValidity: number | null;
  messageId: string;
  subject: string;
  fromEmail: string;
  fromName: string;
  date: Date;
  isRead: boolean;
  reason: FileReason;
};

type Row = {
  id: string;
  uid: string;
  uid_validity: string | null;
  message_id: string | null;
  subject: string | null;
  from_email: string | null;
  from_name: string | null;
  date: Date | null;
  is_read: boolean | null;
  has_attachments: boolean | null;
  bulk: boolean | null;
  sender_failed: boolean | null;
  answer: boolean;
  kept_by_hand: boolean;
  elsewhere: boolean;
  contact: boolean;
  place: SenderPlace | null;
  state: string | null;
  stale: boolean;
};

const ANSWER = /^(?:re|aw|antw|sv|rif|r|tr|fwd?|wg|i)(?:\[\d+\])? ?:/;

/** The order of decision of the spec, on what the database knows. Null: the mail stays in the inbox. */
export function decide(row: Row): FileReason | null {
  const from = (row.from_email ?? '').trim();
  const subject = row.subject ?? '';
  if (row.place === 'inbox') return null;
  if (
    !from ||
    row.contact ||
    row.answer ||
    ANSWER.test(plainText(subject)) ||
    row.has_attachments === true ||
    row.sender_failed === true ||
    isProtectedSubject(subject) ||
    isProtectedSender(from)
  )
    return null;
  if (row.place === 'promotions') return 'sender';
  const verdict = isPromotion({
    subject,
    fromEmail: from,
    fromName: row.from_name ?? '',
    bulk: row.bulk === true,
  });
  return verdict === 'sure' ? 'subject' : verdict === 'maybe' ? 'campaign' : null;
}

/** The mail looked at: the new one, by row, or everything in the inbox since a date (the person asked). */
export type CandidateScope = { ids: readonly string[]; notBefore: Date } | { since: Date };

/**
 * The inbox mail of the account that would be filed, oldest first, before the last look at the server. A mail already in
 * the memory is left out; those that came back to the inbox are given in `returned`, to be written down.
 */
export async function promotionCandidates(
  db: Database,
  account: PromotionsAccount,
  scope: CandidateScope,
): Promise<{ candidates: PromotionCandidate[]; returned: string[] }> {
  const asked = 'since' in scope;
  if (!asked && scope.ids.length === 0) return { candidates: [], returned: [] };
  const which = asked ? sql`m.date >= ${scope.since}` : sql`m.id = ANY(${[...scope.ids]}::uuid[])`;
  const { rows } = await sql<Row>`
    SELECT m.id, m.uid, f.uid_validity, m.message_id, m.subject, m.from_email, m.from_name, m.date, m.is_read,
      m.has_attachments, (m.is_bulk IS TRUE OR m.list_unsubscribe IS NOT NULL) AS bulk, m.sender_failed,
      (coalesce(m.in_reply_to, '') <> '' OR coalesce(m.thread_references, '') <> '') AS answer,
      (m.is_starred IS TRUE OR coalesce(m.flags ? '\\Answered', false)
        OR EXISTS (SELECT 1 FROM message_pins pin WHERE pin.message_id = m.id)) AS kept_by_hand,
      EXISTS (SELECT 1 FROM messages o WHERE o.account_id = m.account_id AND o.message_id = m.message_id
        AND o.id <> m.id) AS elsewhere,
      EXISTS (SELECT 1 FROM contacts c WHERE c.user_id = ${account.userId} AND (c.is_auto = false OR c.send_count > 0)
        AND (lower(c.primary_email) = lower(trim(m.from_email)) OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.emails) = 'array' THEN c.emails ELSE '[]' END) e
          WHERE lower(e->>'value') = lower(trim(m.from_email))))) AS contact,
      s.place, p.state, coalesce(p.moved_at < now() - ${STALE_MOVE}, false) AS stale
    FROM messages m
    LEFT JOIN folders f ON f.account_id = m.account_id AND f.path = m.folder
    LEFT JOIN promotion_senders s ON s.user_id = ${account.userId} AND s.address = lower(trim(m.from_email))
    LEFT JOIN promotion_moves p ON p.account_id = m.account_id AND p.message_id = m.message_id
    WHERE m.account_id = ${account.accountId} AND m.folder = 'INBOX' AND m.is_deleted IS NOT TRUE AND ${which}
    ORDER BY (p.state IS NOT DISTINCT FROM 'failed'), m.date, m.id`.execute(db);
  const candidates: PromotionCandidate[] = [];
  const returned: string[] = [];
  for (const r of rows) {
    // Without a Message-ID nothing can be remembered, so nothing is filed.
    if (!r.message_id?.trim() || r.message_id.length > MAX_MESSAGE_ID || !r.date) continue;
    if (r.state === 'moved' || r.state === 'failed' || r.state === 'moving') {
      // In the inbox although it was filed: somebody took it out (or the move never happened).
      if (!asked && r.state !== 'moving') returned.push(r.message_id);
      if (!asked || r.state === 'moved' || (r.state === 'moving' && !r.stale)) continue;
    } else if (r.state !== null && r.state !== 'trial') continue;
    if (r.kept_by_hand || r.elsewhere) continue;
    const date = new Date(r.date);
    if (!asked && date < scope.notBefore) continue;
    const reason = decide(r);
    if (!reason) continue;
    candidates.push({
      id: r.id,
      uid: Number(r.uid),
      uidValidity: r.uid_validity === null ? null : Number(r.uid_validity),
      messageId: r.message_id,
      subject: r.subject ?? '',
      fromEmail: (r.from_email ?? '').trim().toLowerCase(),
      fromName: r.from_name ?? '',
      date,
      isRead: r.is_read === true,
      reason,
    });
  }
  if (candidates.length === 0) return { candidates, returned };
  const written = await writtenTo(
    db,
    account.userId,
    candidates.map((c) => c.fromEmail),
  );
  return { candidates: candidates.filter((c) => !written.has(c.fromEmail)), returned };
}

/**
 * The addresses among `addresses` this person wrote to, from any application: read from the Sent folder of each account,
 * because `contacts.send_count` only knows what was sent from here.
 */
export async function writtenTo(
  db: Database,
  userId: string,
  addresses: readonly string[],
): Promise<Set<string>> {
  if (addresses.length === 0) return new Set();
  const accounts = await db.selectFrom('email_accounts').select('id').where('user_id', '=', userId).execute();
  const sent: Array<{ id: string; path: string }> = [];
  for (const { id } of accounts) {
    const path = (await loadFolderRoles(db, id)).sent;
    if (path) sent.push({ id, path });
  }
  if (sent.length === 0) return new Set();
  const list = (column: string) =>
    sql`CASE WHEN jsonb_typeof(${sql.ref(column)}) = 'array' THEN ${sql.ref(column)} ELSE '[]'::jsonb END`;
  const { rows } = await sql<{ address: string }>`
    SELECT DISTINCT lower(e->>'email') AS address
    FROM unnest(${sent.map((s) => s.id)}::uuid[], ${sent.map((s) => s.path)}::text[]) AS box(account_id, path)
    JOIN messages m ON m.account_id = box.account_id AND m.folder = box.path
    CROSS JOIN LATERAL jsonb_array_elements(${list('m.to_addresses')} || ${list('m.cc_addresses')}) e
    WHERE lower(e->>'email') = ANY(${[...new Set(addresses)]}::text[])`.execute(db);
  return new Set(rows.map((r) => r.address));
}

// ── The memory ────────────────────────────────────────────────────────────────

/**
 * Takes the mails for one move, before it: one line each, in one statement, so two runs never move the same mail and a
 * crash in the middle leaves a line that says so. Returns the ones this call may move.
 */
export async function claimMoves(
  db: Database,
  accountId: string,
  messageIds: readonly string[],
  asked = false,
): Promise<Set<string>> {
  if (messageIds.length === 0) return new Set();
  const again = asked
    ? sql`p.state IN ('trial', 'failed') OR (p.state = 'moving' AND p.moved_at < now() - ${STALE_MOVE})`
    : sql`p.state = 'trial'`;
  const { rows } = await sql<{ message_id: string }>`
    INSERT INTO promotion_moves AS p (account_id, message_id, state)
    SELECT ${accountId}::uuid, x, 'moving' FROM unnest(${[...new Set(messageIds)].sort()}::text[]) AS x
    ON CONFLICT (account_id, message_id) DO UPDATE
      SET state = 'moving', by_person = false, moved_at = now(), returned_at = NULL, missing_since = NULL
      WHERE ${again}
    RETURNING message_id`.execute(db);
  return new Set(rows.map((r) => r.message_id));
}

/** What became of the mails `claimMoves` gave. A mail that came back meanwhile keeps `returned`. */
export async function settleMoves(
  db: Database,
  accountId: string,
  messageIds: readonly string[],
  state: 'moved' | 'failed' | 'kept',
): Promise<void> {
  if (messageIds.length === 0) return;
  await db
    .updateTable('promotion_moves')
    .set({ state })
    .where('account_id', '=', accountId)
    .where('state', '=', 'moving')
    .where('message_id', '=', sql<string>`ANY(${[...messageIds]}::text[])`)
    .execute();
}

/** These mails are back in the inbox, or on their way: nothing files them again, ever. */
export async function rememberReturned(
  db: Database,
  accountId: string,
  messageIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(messageIds)].filter((id) => id.trim() && id.length <= MAX_MESSAGE_ID).sort();
  if (ids.length === 0) return;
  await sql`INSERT INTO promotion_moves (account_id, message_id, state, by_person, returned_at)
    SELECT ${accountId}::uuid, x, 'returned', true, now() FROM unnest(${ids}::text[]) AS x
    ON CONFLICT (account_id, message_id) DO UPDATE SET state = 'returned', returned_at = now(), missing_since = NULL`.execute(
    db,
  );
}

/** A person put these mails in the folder. */
export async function rememberFiledByHand(
  db: Database,
  accountId: string,
  messageIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(messageIds)].filter((id) => id.trim() && id.length <= MAX_MESSAGE_ID).sort();
  if (ids.length === 0) return;
  await sql`INSERT INTO promotion_moves (account_id, message_id, state, by_person)
    SELECT ${accountId}::uuid, x, 'moved', true FROM unnest(${ids}::text[]) AS x
    ON CONFLICT (account_id, message_id) DO UPDATE
      SET state = 'moved', by_person = true, moved_at = now(), returned_at = NULL, missing_since = NULL`.execute(
    db,
  );
}

/** Trial mode: the mail would have been filed. */
export async function rememberTrial(
  db: Database,
  accountId: string,
  messageIds: readonly string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  await sql`INSERT INTO promotion_moves (account_id, message_id, state)
    SELECT ${accountId}::uuid, x, 'trial' FROM unnest(${[...new Set(messageIds)].sort()}::text[]) AS x
    ON CONFLICT (account_id, message_id) DO NOTHING`.execute(db);
}

/**
 * After a sync of `folder`: when it is the Promotions folder, whatever it holds that is recent enough to pass for new is
 * remembered, whoever put it there (another application, a filter of the server). Taken out later, it stays out.
 */
export async function rememberFolder(db: Database, accountId: string, folder: string): Promise<void> {
  await sql`INSERT INTO promotion_moves (account_id, message_id, state, by_person)
    SELECT DISTINCT m.account_id, m.message_id, 'moved', true
    FROM account_promotions a JOIN messages m ON m.account_id = a.account_id AND m.folder = a.folder
    WHERE a.account_id = ${accountId} AND a.folder = ${folder} AND a.mode = 'on'
      AND m.date > now() - ${sql.lit(`${NEW_MAIL_DAYS + 1} days`)}::interval
      AND trim(m.message_id) <> '' AND length(m.message_id) <= ${MAX_MESSAGE_ID}
    ON CONFLICT (account_id, message_id) DO NOTHING`.execute(db);
}

/**
 * Forgets the mails that have been in no folder for `FORGET_AFTER_DAYS`: long, because a folder that is read again, or
 * left out of the sync, is empty for a while too. A trial line goes after 30 days.
 */
export async function pruneMoves(db: Database): Promise<number> {
  const there = sql`EXISTS (SELECT 1 FROM messages m WHERE m.account_id = p.account_id AND m.message_id = p.message_id)`;
  await sql`UPDATE promotion_moves p SET missing_since = now() WHERE missing_since IS NULL AND NOT ${there}`.execute(
    db,
  );
  await sql`UPDATE promotion_moves p SET missing_since = NULL WHERE missing_since IS NOT NULL AND ${there}`.execute(
    db,
  );
  const gone = await sql`DELETE FROM promotion_moves
    WHERE missing_since < now() - ${sql.lit(`${FORGET_AFTER_DAYS} days`)}::interval
      OR (state = 'trial' AND moved_at < now() - interval '30 days')`.execute(db);
  return Number(gone.numAffectedRows ?? 0);
}

/** The important senders of the person (`notifyVips`), in lower case. */
export async function importantSenders(db: Database, userId: string): Promise<Set<string>> {
  const { rows } = await sql<{ vips: unknown }>`
    SELECT preferences->'notifyVips' AS vips FROM users WHERE id = ${userId}`.execute(db);
  const vips = rows[0]?.vips;
  return new Set(
    Array.isArray(vips)
      ? vips.filter((v): v is string => typeof v === 'string').map((v) => v.trim().toLowerCase())
      : [],
  );
}
