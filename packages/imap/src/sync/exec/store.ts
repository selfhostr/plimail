// Postgres side of a folder sync: the `messages` and `folders` rows the old engine wrote, with
// the same columns and the same merge rules, so the old backend and the frontend read them as is.

import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { applyThreadMerges, assignThreadIds } from '../../readmodel/threading.ts';
import type { CachedFolder, CachedMessage, FlagUpdate, SyncCheckpointState } from '../plan.ts';
import type { Uid } from '../uidSet.ts';
import type { MessageRow } from './rows.ts';
import { judgeRows } from './senderVerdict.ts';

/** A local read/star change younger than this is not overwritten by the server's value. */
export const LOCAL_WINS_SECONDS = 30;
/** Header FETCH refusals before a UID stops counting as missing. */
export const UNFETCHABLE_ATTEMPT_THRESHOLD = 3;
/** A written-off UID is tried again after this long without an attempt. */
export const UNFETCHABLE_RETRY_AFTER_DAYS = 7;

const SEEN = '\\Seen';

const toNum = (v: string | number | bigint | null): number | null => (v === null ? null : Number(v));
const toBig = (v: string | number | bigint | null): bigint | null => (v === null ? null : BigInt(v));

export type LoadedFolder = {
  exists: boolean;
  cached: CachedFolder;
  cachedUnread: number;
};

/** What the database says about a folder, in the planner's terms. */
export async function loadFolder(db: Database, accountId: string, path: string): Promise<LoadedFolder> {
  const folder = await db
    .selectFrom('folders')
    .select([
      'uid_validity',
      'highest_modseq',
      'status_synced_uid_next',
      'status_synced_uid_validity',
      'status_synced_at',
    ])
    .where('account_id', '=', accountId)
    .where('path', '=', path)
    .executeTakeFirst();
  const rows = await db
    .selectFrom('messages')
    .select(['uid', 'flags', 'synced_at', 'is_read'])
    .where('account_id', '=', accountId)
    .where('folder', '=', path)
    .execute();

  const messages = new Map<Uid, CachedMessage>();
  let cachedUnread = 0;
  for (const r of rows) {
    const flags = Array.isArray(r.flags) ? r.flags.filter((f): f is string => typeof f === 'string') : [];
    messages.set(Number(r.uid), { flags, modseq: null, writtenAt: r.synced_at?.getTime() });
    if (r.is_read === false) cachedUnread++;
  }

  const uidValidity = toNum(folder?.uid_validity ?? null);
  // The checkpoint counts only for the epoch the rows belong to.
  const sameEpoch = uidValidity !== null && toNum(folder?.status_synced_uid_validity ?? null) === uidValidity;
  const uidNext = sameEpoch ? toNum(folder?.status_synced_uid_next ?? null) : null;
  return {
    exists: folder !== undefined,
    cachedUnread,
    cached: {
      uidValidity,
      uidNext,
      highestModSeq: sameEpoch && uidNext !== null ? toBig(folder?.highest_modseq ?? null) : null,
      lastMembershipCheckAt: sameEpoch ? (folder?.status_synced_at?.getTime() ?? null) : null,
      messages,
    },
  };
}

export async function dbNow(db: Database): Promise<number> {
  const { rows } = await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(db);
  return (rows[0] as { now: Date }).now.getTime();
}

/** UIDs refused often and recently enough that they no longer count as missing (SPEC rule 54). */
export async function writtenOffUids(
  db: Database,
  accountId: string,
  folder: string,
  uidValidity: number,
): Promise<Uid[]> {
  const rows = await db
    .selectFrom('unfetchable_uids')
    .select('uid')
    .where('account_id', '=', accountId)
    .where('folder', '=', folder)
    .where('uid_validity', '=', String(uidValidity))
    .where('attempts', '>=', UNFETCHABLE_ATTEMPT_THRESHOLD)
    .where('last_attempt_at', '>', sql<Date>`now() - make_interval(days => ${UNFETCHABLE_RETRY_AFTER_DAYS})`)
    .execute();
  return rows.map((r) => Number(r.uid));
}

/** One more refusal for each UID. A different epoch restarts the count: they are other messages. */
export async function recordUnfetchable(
  db: Database,
  accountId: string,
  folder: string,
  uids: readonly Uid[],
  uidValidity: number,
): Promise<void> {
  if (uids.length === 0) return;
  await db
    .insertInto('unfetchable_uids')
    .values(uids.map((uid) => ({ account_id: accountId, folder, uid, uid_validity: uidValidity })))
    .onConflict((oc) =>
      oc.columns(['account_id', 'folder', 'uid']).doUpdateSet({
        attempts: sql`CASE WHEN unfetchable_uids.uid_validity IS DISTINCT FROM excluded.uid_validity
                           THEN 1 ELSE unfetchable_uids.attempts + 1 END`,
        last_attempt_at: sql`now()`,
        uid_validity: sql`excluded.uid_validity`,
      }),
    )
    .execute();
}

function lastSegment(path: string, delimiter: string | null): string {
  if (!delimiter) return path;
  const parts = path.split(delimiter);
  return parts[parts.length - 1] || path;
}

export type PrepareInput = {
  accountId: string;
  path: string;
  delimiter: string | null;
  uidValidity: number;
  reset: boolean;
  deleteUids: readonly Uid[];
  flagUpdates: readonly FlagUpdate[];
};

/**
 * First transaction of a sync: tie the folder row to the server's epoch, drop what the plan says
 * is gone and apply flag changes. The epoch is written before any row of it so an interrupted
 * initial sync resumes instead of discarding rows it cannot attribute.
 */
export async function prepareFolder(
  db: Database,
  input: PrepareInput,
): Promise<{ deleted: number; flagsChanged: number }> {
  const { accountId, path } = input;
  return db.transaction().execute(async (tx) => {
    await tx
      .insertInto('folders')
      .values({
        account_id: accountId,
        path,
        name: lastSegment(path, input.delimiter),
        delimiter: input.delimiter,
        uid_validity: input.uidValidity,
      })
      .onConflict((oc) => oc.columns(['account_id', 'path']).doNothing())
      .execute();

    let deleted = 0;
    if (input.reset) {
      const res = await tx
        .deleteFrom('messages')
        .where('account_id', '=', accountId)
        .where('folder', '=', path)
        .executeTakeFirst();
      deleted += Number(res.numDeletedRows);
      await tx
        .deleteFrom('unfetchable_uids')
        .where('account_id', '=', accountId)
        .where('folder', '=', path)
        .execute();
    }
    await tx
      .updateTable('folders')
      .set(
        input.reset
          ? {
              uid_validity: input.uidValidity,
              highest_modseq: null,
              status_synced_uid_next: null,
              status_synced_uid_validity: null,
              status_synced_modseq: null,
              status_synced_at: null,
            }
          : { uid_validity: input.uidValidity },
      )
      .where('account_id', '=', accountId)
      .where('path', '=', path)
      .execute();

    if (input.deleteUids.length > 0) {
      const res = await tx
        .deleteFrom('messages')
        .where('account_id', '=', accountId)
        .where('folder', '=', path)
        .where('uid', '=', sql<string>`ANY(${input.deleteUids.map(String)}::bigint[])`)
        .executeTakeFirst();
      deleted += Number(res.numDeletedRows);
      await tx
        .deleteFrom('unfetchable_uids')
        .where('account_id', '=', accountId)
        .where('folder', '=', path)
        .where('uid', '=', sql<string>`ANY(${input.deleteUids.map(String)}::bigint[])`)
        .execute();
    }

    const flagsChanged = await applyFlagUpdatesIn(tx, accountId, path, input.flagUpdates);
    return { deleted, flagsChanged };
  });
}

/**
 * Server flags onto cached rows, except a read/star the user changed within the last 30 seconds.
 * Returns the rows whose read or starred state changed.
 */
async function applyFlagUpdatesIn(
  tx: Database,
  accountId: string,
  path: string,
  updates: readonly FlagUpdate[],
): Promise<number> {
  // One UPDATE per distinct flag set: a mark-all-read elsewhere is thousands of rows, few sets.
  const bySet = new Map<string, { flags: readonly string[]; uids: string[] }>();
  for (const u of updates) {
    const key = JSON.stringify([...u.flags].sort());
    const group = bySet.get(key) ?? { flags: u.flags, uids: [] };
    group.uids.push(String(u.uid));
    bySet.set(key, group);
  }
  // Counted: rows whose read or starred state changed. A flag the user does not see (\Recent, the
  // \Seen of a local change the queue just pushed) is stored but is no reason to reload the list.
  let flagsChanged = 0;
  for (const { flags, uids } of bySet.values()) {
    const res = await tx
      .updateTable('messages as m')
      .from('messages as prev')
      .set({
        flags: JSON.stringify(flags),
        is_read: sql`CASE WHEN m.read_changed_at > now() - make_interval(secs => ${LOCAL_WINS_SECONDS})
                          THEN m.is_read ELSE ${flags.includes(SEEN)}::boolean END`,
        is_starred: sql`CASE WHEN m.star_changed_at > now() - make_interval(secs => ${LOCAL_WINS_SECONDS})
                             THEN m.is_starred ELSE ${flags.includes('\\Flagged')}::boolean END`,
      })
      .whereRef('prev.id', '=', 'm.id')
      .where('m.account_id', '=', accountId)
      .where('m.folder', '=', path)
      .where('m.uid', '=', sql<string>`ANY(${uids}::bigint[])`)
      .returning(
        sql<boolean>`m.is_read IS DISTINCT FROM prev.is_read
                     OR m.is_starred IS DISTINCT FROM prev.is_starred`.as('visible'),
      )
      .execute();
    flagsChanged += res.filter((r) => r.visible).length;
  }
  return flagsChanged;
}

/**
 * Flags a server pushed (an IDLE FETCH) or answered for a few messages, applied outside a sync. Only
 * while the folder row is still of `uidValidity`: a UID of another epoch names another message. Returns
 * the rows whose read or starred state changed, or null when the epoch differs or the folder is unknown.
 */
export async function applyServerFlags(
  db: Database,
  accountId: string,
  path: string,
  uidValidity: number,
  updates: readonly FlagUpdate[],
): Promise<number | null> {
  return db.transaction().execute(async (tx) => {
    const folder = await tx
      .selectFrom('folders')
      .select('uid_validity')
      .where('account_id', '=', accountId)
      .where('path', '=', path)
      .forShare()
      .executeTakeFirst();
    if (!folder || folder.uid_validity === null || Number(folder.uid_validity) !== uidValidity) return null;
    return applyFlagUpdatesIn(tx, accountId, path, updates);
  });
}

export type InsertedRow = { id: string; uid: number; isNew: boolean };

/**
 * One transaction per header batch. Existing rows keep what was learnt about them (bodies,
 * attachments, bulk verdict, category) and take the server's flags, except a read/star the user
 * changed within the last 30 seconds.
 */
export async function upsertMessages(
  db: Database,
  accountId: string,
  folder: string,
  rows: readonly MessageRow[],
): Promise<InsertedRow[]> {
  if (rows.length === 0) return [];
  return db.transaction().execute((tx) => upsertMessagesIn(tx, accountId, folder, rows));
}

/**
 * `upsertMessages` inside the caller's transaction: the JMAP engine writes its sync state in the same
 * transaction as the rows it covers.
 */
export async function upsertMessagesIn(
  tx: Database,
  accountId: string,
  folder: string,
  rows: readonly MessageRow[],
): Promise<InsertedRow[]> {
  if (rows.length === 0) return [];
  const { threadIds, merges } = await assignThreadIds(tx, accountId, rows);
  // Rows that waited for one of these messages, and threads one of them links, join first.
  await applyThreadMerges(tx, accountId, merges);

  const verdicts = await judgeRows(tx, accountId, folder, rows);
  const values = rows.map((r, i) => ({
    account_id: accountId,
    uid: r.uid,
    folder,
    message_id: r.messageId,
    subject: r.subject,
    from_name: r.fromName,
    from_email: r.fromEmail,
    to_addresses: JSON.stringify(r.to),
    cc_addresses: JSON.stringify(r.cc),
    reply_to: JSON.stringify(r.replyTo),
    in_reply_to: r.inReplyTo,
    date: r.date,
    is_read: r.isRead,
    is_starred: r.isStarred,
    has_attachments: r.hasAttachments,
    flags: JSON.stringify(r.flags),
    thread_references: r.references,
    thread_id: threadIds[i] ?? null,
    is_bulk: r.isBulk,
    list_unsubscribe: r.listUnsubscribe,
    list_unsubscribe_post: r.listUnsubscribePost,
    provider_msgid: r.providerMsgid,
    sender_name: r.senderName,
    sender_email: r.senderEmail,
    delivery_addresses: JSON.stringify(r.deliveryAddresses),
    category: r.category ?? null,
    sender_verified: verdicts[i]?.verified ?? null,
    sender_failed: verdicts[i]?.failed ?? null,
    synced_at: sql<Date>`now()`,
  }));

  const window = sql`make_interval(secs => ${LOCAL_WINS_SECONDS})`;
  const result = await tx
    .insertInto('messages')
    .values(values)
    .onConflict((oc) =>
      oc.columns(['account_id', 'uid', 'folder']).doUpdateSet({
        provider_msgid: sql`COALESCE(excluded.provider_msgid, messages.provider_msgid)`,
        subject: sql`CASE WHEN excluded.subject IS NOT NULL AND excluded.subject <> ''
                               AND excluded.subject <> '(no subject)'
                          THEN excluded.subject ELSE messages.subject END`,
        from_name: sql`COALESCE(NULLIF(excluded.from_name, ''), messages.from_name)`,
        from_email: sql`COALESCE(NULLIF(excluded.from_email, ''), messages.from_email)`,
        to_addresses: sql`CASE WHEN excluded.to_addresses IS NOT NULL AND excluded.to_addresses <> '[]'::jsonb
                               THEN excluded.to_addresses ELSE messages.to_addresses END`,
        cc_addresses: sql`CASE WHEN excluded.cc_addresses IS NOT NULL AND excluded.cc_addresses <> '[]'::jsonb
                               THEN excluded.cc_addresses ELSE messages.cc_addresses END`,
        reply_to: sql`COALESCE(NULLIF(messages.reply_to, '[]'::jsonb), excluded.reply_to)`,
        in_reply_to: sql`COALESCE(messages.in_reply_to, excluded.in_reply_to)`,
        is_read: sql`CASE WHEN messages.read_changed_at > now() - ${window}
                          THEN messages.is_read ELSE excluded.is_read END`,
        is_starred: sql`CASE WHEN messages.star_changed_at > now() - ${window}
                             THEN messages.is_starred ELSE excluded.is_starred END`,
        flags: sql`excluded.flags`,
        thread_references: sql`COALESCE(messages.thread_references, excluded.thread_references)`,
        // A row an older upsert rooted on itself adopts the real root once it is known.
        thread_id: sql`CASE WHEN messages.thread_id = messages.message_id
                                 AND excluded.thread_id IS NOT NULL
                                 AND excluded.thread_id <> messages.message_id
                            THEN excluded.thread_id
                            ELSE COALESCE(messages.thread_id, excluded.thread_id) END`,
        is_bulk: sql`COALESCE(messages.is_bulk, excluded.is_bulk)`,
        category: sql`COALESCE(messages.category, excluded.category)`,
        list_unsubscribe: sql`COALESCE(messages.list_unsubscribe, excluded.list_unsubscribe)`,
        list_unsubscribe_post: sql`COALESCE(messages.list_unsubscribe_post, excluded.list_unsubscribe_post)`,
        delivery_addresses: sql`COALESCE(messages.delivery_addresses, excluded.delivery_addresses)`,
        sender_name: sql`COALESCE(excluded.sender_name, messages.sender_name)`,
        sender_email: sql`COALESCE(excluded.sender_email, messages.sender_email)`,
        // Decided once: a later sync of the same mail never changes it.
        sender_verified: sql`COALESCE(messages.sender_verified, excluded.sender_verified)`,
        sender_failed: sql`CASE WHEN messages.sender_verified IS NULL THEN excluded.sender_failed
                                ELSE messages.sender_failed END`,
        synced_at: sql`now()`,
      }),
    )
    .returning(['id', 'uid', sql<boolean>`(xmax = 0)`.as('is_new')])
    .execute();

  await tx
    .deleteFrom('unfetchable_uids')
    .where('account_id', '=', accountId)
    .where('folder', '=', folder)
    .where('uid', '=', sql<string>`ANY(${rows.map((r) => String(r.uid))}::bigint[])`)
    .execute();

  return result.map((r) => ({ id: r.id, uid: Number(r.uid), isNew: r.is_new }));
}

/**
 * Read-state repair from UID SEARCH UNSEEN, for servers whose flag changes cannot be asked for
 * by modseq. Only rows below `uidNext` (those the search could see) and outside the local-wins
 * window are touched. Returns how many rows changed.
 */
export async function repairReadState(
  db: Database,
  accountId: string,
  folder: string,
  unseen: readonly Uid[],
  uidNext: number,
): Promise<number> {
  const set = unseen.map(String);
  const isUnseen = sql<boolean>`(uid = ANY(${set}::bigint[]))`;
  const res = await db
    .updateTable('messages')
    .set({
      is_read: sql`NOT ${isUnseen}`,
      flags: sql`CASE WHEN ${isUnseen} THEN COALESCE(flags, '[]'::jsonb) - ${SEEN}::text
                      WHEN COALESCE(flags, '[]'::jsonb) @> ${JSON.stringify([SEEN])}::jsonb THEN flags
                      ELSE COALESCE(flags, '[]'::jsonb) || ${JSON.stringify([SEEN])}::jsonb END`,
    })
    .where('account_id', '=', accountId)
    .where('folder', '=', folder)
    .where('uid', '<', String(uidNext))
    .where(sql<boolean>`is_read IS DISTINCT FROM NOT ${isUnseen}`)
    .where(
      sql<boolean>`(read_changed_at IS NULL OR read_changed_at <= now() - make_interval(secs => ${LOCAL_WINS_SECONDS}))`,
    )
    .executeTakeFirst();
  return Number(res.numUpdatedRows);
}

/** The folder's cached counts, from its rows: what list totals and the old badges read, never proof of a sync. */
function countsFromRows(accountId: string, path: string) {
  const mine = sql`m.account_id = ${accountId} AND m.folder = ${path}`;
  return {
    total_count: sql<number>`(SELECT COUNT(*) FROM messages m WHERE ${mine} AND NOT m.is_deleted)`,
    unread_count: sql<number>`(SELECT COUNT(*) FILTER (WHERE m.is_read = false) FROM messages m WHERE ${mine})`,
  };
}

/**
 * Recomputes the cached counts of a folder whose sync is still under way or ended without a checkpoint, as
 * the old engine did after every pass: a large first sync shows its total as it fills, not 0 until its end.
 */
export async function refreshCachedCounts(db: Database, accountId: string, path: string): Promise<void> {
  await db
    .updateTable('folders')
    .set(countsFromRows(accountId, path))
    .where('account_id', '=', accountId)
    .where('path', '=', path)
    .execute();
}

/**
 * Last step, only after the whole plan was applied: record the checkpoint, recompute the cached
 * counts and stamp the account. Refused (false) when the folder's epoch changed meanwhile.
 *
 * `highest_modseq` is the CHANGEDSINCE baseline and is null unless flags were read by modseq;
 * `status_synced_modseq` is what the server reported, so the status poll can tell "unchanged".
 */
export async function recordCheckpoint(
  db: Database,
  accountId: string,
  path: string,
  next: SyncCheckpointState,
  observedModSeq: bigint | null,
): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    const res = await tx
      .updateTable('folders')
      .set({
        highest_modseq: next.highestModSeq === null ? null : next.highestModSeq.toString(),
        status_synced_uid_next: next.uidNext,
        status_synced_uid_validity: next.uidValidity,
        status_synced_modseq: observedModSeq === null ? null : observedModSeq.toString(),
        status_synced_at: next.lastMembershipCheckAt === null ? null : new Date(next.lastMembershipCheckAt),
        ...countsFromRows(accountId, path),
        updated_at: sql`now()`,
      })
      .where('account_id', '=', accountId)
      .where('path', '=', path)
      .where('uid_validity', '=', String(next.uidValidity))
      .executeTakeFirst();
    if (Number(res.numUpdatedRows) === 0) return false;
    await tx
      .updateTable('email_accounts')
      .set({ last_sync: sql`now()` })
      .where('id', '=', accountId)
      .execute();
    return true;
  });
}

/**
 * An account that never synced gets its `last_sync` as soon as the first rows land, as the old engine
 * stamped it once the newest INBOX mail of a connect was in. Later stamps wait for a checkpoint.
 */
export async function stampFirstSync(db: Database, accountId: string): Promise<void> {
  await db
    .updateTable('email_accounts')
    .set({ last_sync: sql`now()` })
    .where('id', '=', accountId)
    .where('last_sync', 'is', null)
    .execute();
}
