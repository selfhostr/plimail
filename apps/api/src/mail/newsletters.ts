// The Newsletters page (specs/api/mail-read.md#mailnewsletters): one line per account and sender of the mails of the last
// 90 days that carry a `List-Unsubscribe`, outside Junk, discussion lists left out. Reading it asks nobody outside
// anything; unsubscribing goes through `mail.unsubscribe` as from a mail, which keeps the state per sender here.
import type { Database } from '@plimail/core';
import { listHeaders } from '@plimail/imap';
import { sql } from 'kysely';
import { withTimeout } from './body.ts';
import type { MailOps } from './engine.ts';
import { mappingsOf, type OwnedMessage, ownedMessages, refOf, rolePaths } from './store.ts';
import { wayOut } from './unsubscribe.ts';

export const NEWSLETTER_DAYS = 90;
export const NEWSLETTER_LIMIT = 300;
/** A sender that writes this long after « done » writes again. */
export const GRACE_DAYS = 10;
/** Ids of one call of `mail.newsletterMessages`: what one bulk route takes. */
export const NEWSLETTER_BATCH = 500;
/** Mails of before 0109 whose headers one call of the list reads again, and for how long it goes on starting. */
const OLD_HEADERS = 20;
const OLD_HEADERS_BUDGET_MS = 3_000;
const DAY_MS = 86_400_000;

export type SenderState = 'done' | 'page' | 'mail' | 'failed';

type Folders = { out: [string, string][]; trash: [string, string][]; archive: [string, string][] };

/** Where mails are not counted (Junk, Sent, Drafts), where they are binned, and the archive of each account. */
async function foldersOf(
  db: Database,
  accounts: { id: string; folder_mappings: unknown }[],
): Promise<Folders> {
  const found: Folders = { out: [], trash: [], archive: [] };
  if (accounts.length === 0) return found;
  const special = await db
    .selectFrom('folders')
    .select(['account_id', 'path', 'special_use'])
    .where(
      'account_id',
      'in',
      accounts.map((a) => a.id),
    )
    .where('special_use', 'in', ['\\Junk', '\\Trash', '\\Sent', '\\Drafts'])
    .execute();
  for (const f of special) {
    (f.special_use === '\\Trash' ? found.trash : found.out).push([f.account_id, f.path]);
  }
  for (const { id, folder_mappings } of accounts) {
    const mappings = mappingsOf(folder_mappings);
    for (const role of ['spam', 'drafts', 'trash', 'archive'] as const) {
      const into = role === 'trash' ? found.trash : role === 'archive' ? found.archive : found.out;
      for (const path of await rolePaths(db, id, mappings, role)) into.push([id, path]);
    }
    if (mappings.sent) found.out.push([id, mappings.sent]);
  }
  return found;
}

/** `(account_id, folder)` among these pairs; false for none. */
const among = (pairs: [string, string][]) =>
  sql<boolean>`(account_id, folder) IN (SELECT a, p FROM unnest(
    ${pairs.map((x) => x[0])}::uuid[], ${pairs.map((x) => x[1])}::text[]) AS x(a, p))`;

/** The mails the page speaks of. */
const newsletterMails = (accountIds: string[], folders: Folders) =>
  sql`account_id = ANY(${accountIds}::uuid[]) AND list_unsubscribe IS NOT NULL AND is_deleted = false
    AND date > now() - make_interval(days => ${NEWSLETTER_DAYS}) AND NOT ${among(folders.out)}`;

const enabled = (db: Database, userId: string) =>
  db
    .selectFrom('email_accounts')
    .select(['id', 'folder_mappings'])
    .where('user_id', '=', userId)
    .where('enabled', '=', true)
    .execute();

type Group = {
  account_id: string;
  address: string;
  count: number;
  read: number;
  last_at: Date;
  last_id: string;
  state: SenderState | null;
  changed_at: Date | null;
  stored_name: string | null;
};

type Last = {
  id: string;
  from_name: string | null;
  list_unsubscribe: string;
  list_unsubscribe_post: string | null;
  list_post: string | null;
  sender_verified: boolean | null;
  sender_failed: boolean | null;
  recipients: string[];
};

/** A list everybody writes to: `List-Post` gives its address (announcement lists say `NO`). */
const isDiscussion = (listPost: string | null | undefined) => /mailto:/i.test(listPost ?? '');

export type NewsletterDeps = {
  db: Database;
  ops: Pick<MailOps, 'fetchHeaders'>;
  headerTimeoutMs: number;
  onWarning: (err: unknown, messageId: string) => void;
};

/**
 * `List-Id` and `List-Post` were not kept before 0109: the headers of one mail per sender are read again from the
 * mail server, a few at a time, and written to that row. What is not read now is read at a later call.
 */
async function readOldHeaders(deps: NewsletterDeps, userId: string, rows: Last[]): Promise<void> {
  const unread = rows.filter((r) => r.list_post === null).slice(0, OLD_HEADERS);
  if (unread.length === 0) return;
  const owned = new Map<string, OwnedMessage>(
    (
      await ownedMessages(
        deps.db,
        userId,
        unread.map((r) => r.id),
      )
    ).map((r) => [r.id, r]),
  );
  const started = Date.now();
  for (let i = 0; i < unread.length && Date.now() - started < OLD_HEADERS_BUDGET_MS; i += 4) {
    await Promise.all(
      unread.slice(i, i + 4).map(async (row) => {
        const message = owned.get(row.id);
        if (!message) return;
        try {
          const block = await withTimeout(deps.ops.fetchHeaders(refOf(message)), deps.headerTimeoutMs);
          const { listId, listPost } = listHeaders(block, row.list_unsubscribe);
          row.list_post = listPost;
          await deps.db
            .updateTable('messages')
            .set({ list_id: listId, list_post: listPost })
            .where('id', '=', row.id)
            .execute();
        } catch (err) {
          deps.onWarning(err, row.id);
        }
      }),
    );
  }
}

export async function listNewsletters(deps: NewsletterDeps, userId: string) {
  const { db } = deps;
  const accounts = await enabled(db, userId);
  if (accounts.length === 0) return { senders: [], truncated: false };
  const ids = accounts.map((a) => a.id);
  const folders = await foldersOf(db, accounts);
  // `key`: the same mail in two folders (labels) counts once. The last mail is one outside Trash when there is one.
  const { rows: groups } = await sql<Group>`
    WITH mails AS (
      SELECT id, account_id, lower(from_email) AS address, coalesce(nullif(message_id, ''), id::text) AS key,
             date, is_read, list_post, ${among(folders.trash)} AS binned
      FROM messages WHERE ${newsletterMails(ids, folders)} AND from_email <> ''
    ), senders AS (
      SELECT account_id, address,
             count(DISTINCT key) FILTER (WHERE NOT binned)::int AS count,
             count(DISTINCT key) FILTER (WHERE NOT binned AND is_read)::int AS read,
             max(date) AS last_at,
             (array_agg(id ORDER BY binned, date DESC, id))[1] AS last_id
      FROM mails GROUP BY account_id, address
      HAVING NOT coalesce(bool_or(list_post ILIKE '%mailto:%'), false)
    )
    SELECT m.*, s.state, s.changed_at, s.name AS stored_name
    FROM senders m LEFT JOIN newsletter_senders s ON s.account_id = m.account_id AND s.address = m.address
    WHERE m.count > 0 OR s.state IS NOT NULL
    ORDER BY (s.state IS NOT NULL) DESC, m.count - m.read DESC, m.count DESC, m.address, m.account_id
    LIMIT ${NEWSLETTER_LIMIT + 1}`.execute(db);
  const truncated = groups.length > NEWSLETTER_LIMIT;
  const shown = groups.slice(0, NEWSLETTER_LIMIT);

  const { rows: lasts } = await sql<Last>`
    SELECT id, from_name, list_unsubscribe, list_unsubscribe_post, list_post, sender_verified, sender_failed,
           ARRAY(SELECT a ->> 'email' FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(to_addresses) = 'array' THEN to_addresses ELSE '[]' END
                   || CASE WHEN jsonb_typeof(cc_addresses) = 'array' THEN cc_addresses ELSE '[]' END) AS a
                 WHERE a ->> 'email' <> '')
           || ARRAY(SELECT jsonb_array_elements_text(
                CASE WHEN jsonb_typeof(delivery_addresses) = 'array' THEN delivery_addresses ELSE '[]' END))
             AS recipients
    FROM messages WHERE id = ANY(${shown.map((g) => g.last_id)}::uuid[])`.execute(db);
  await readOldHeaders(deps, userId, lasts);
  const lastById = new Map(lasts.map((l) => [l.id, l]));

  // Done senders whose mails are all gone (older than 90 days, or deleted) stay under « Désabonnés ».
  const gone = await db
    .selectFrom('newsletter_senders as s')
    .select(['s.account_id', 's.address', 's.name', 's.changed_at'])
    .where('s.account_id', 'in', ids)
    .where('s.state', '=', 'done')
    .where('s.changed_at', '>', new Date(Date.now() - NEWSLETTER_DAYS * DAY_MS))
    .execute();
  const listed = new Set(groups.map((g) => `${g.account_id} ${g.address}`));

  const blocked = new Set(
    (await db.selectFrom('block_list').select('email_address').where('user_id', '=', userId).execute()).map(
      (b) => b.email_address.toLowerCase(),
    ),
  );

  const senders = shown.flatMap((g) => {
    const last = lastById.get(g.last_id);
    if (!last || isDiscussion(last.list_post)) return [];
    const done = g.state === 'done' && g.changed_at ? g.changed_at.getTime() : null;
    const since = done === null ? 0 : (g.last_at.getTime() - done) / DAY_MS;
    return [
      {
        accountId: g.account_id,
        address: g.address,
        name: last.from_name?.trim() || g.stored_name || g.address,
        count: g.count,
        read: g.read,
        lastAt: g.last_at.toISOString() as string | null,
        lastMessageId: last.id as string | null,
        ...wayOut(last.list_unsubscribe, last.list_unsubscribe_post, last.sender_failed === true),
        doubtful: last.sender_failed === true,
        unchecked: last.sender_failed !== true && last.sender_verified !== true,
        recipients: last.recipients,
        state: g.state,
        stateAt: g.changed_at?.toISOString() ?? null,
        writesAgain: since > GRACE_DAYS ? Math.round(since) : null,
        blocked: blocked.has(g.address),
      },
    ];
  });
  for (const s of gone) {
    if (listed.has(`${s.account_id} ${s.address}`)) continue;
    senders.push({
      accountId: s.account_id,
      address: s.address,
      name: s.name,
      count: 0,
      read: 0,
      lastAt: null,
      lastMessageId: null,
      method: 'none',
      site: null,
      doubtful: false,
      unchecked: false,
      recipients: [],
      state: 'done',
      stateAt: s.changed_at.toISOString(),
      writesAgain: null,
      blocked: blocked.has(s.address),
    });
  }
  return { senders, truncated };
}

/** The mails of one sender that the page counts and that can still go to `to`; null for another user's account. */
export async function newsletterMessageIds(
  db: Database,
  userId: string,
  { accountId, address, to }: { accountId: string; address: string; to: 'archive' | 'trash' },
): Promise<string[] | null> {
  const account = (await enabled(db, userId)).find((a) => a.id === accountId.toLowerCase());
  if (!account) return null;
  const folders = await foldersOf(db, [account]);
  // Never what is in Trash: deleting it again would erase it for good.
  const left = to === 'archive' ? [...folders.trash, ...folders.archive] : folders.trash;
  const { rows } = await sql<{ id: string }>`
    SELECT id FROM messages
    WHERE ${newsletterMails([account.id], folders)} AND lower(from_email) = ${address.toLowerCase()}
      AND NOT ${among(left)} AND coalesce(list_post, '') NOT ILIKE '%mailto:%'
    ORDER BY date DESC, id LIMIT ${NEWSLETTER_BATCH}`.execute(db);
  return rows.map((r) => r.id);
}

/**
 * What was done with the sender of a mail. An unsubscription that is done keeps its date for the 10 days a sender
 * may still write; after that a new attempt replaces it.
 */
export async function setSenderState(
  db: Database,
  messageId: string,
  state: SenderState,
  method: string,
): Promise<void> {
  await sql`
    INSERT INTO newsletter_senders (account_id, address, name, state, method)
    SELECT account_id, lower(from_email), coalesce(nullif(from_name, ''), from_email), ${state}, ${method}
    FROM messages WHERE id = ${messageId}::uuid AND from_email <> ''
    ON CONFLICT (account_id, address) DO UPDATE
      SET name = excluded.name, state = excluded.state, method = excluded.method, changed_at = now()
      WHERE newsletter_senders.state <> 'done'
         OR newsletter_senders.changed_at < now() - make_interval(days => ${GRACE_DAYS})`.execute(db);
}
