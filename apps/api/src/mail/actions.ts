// Mail actions (specs/api/mail-actions.md). The data rules that hold throughout:
// - Moves and deletes change the database only after the engine confirmed them (I10). Flags are the
//   exception: the database is the user's truth and is written first (I8).
// - The engine checks UID and Message-ID before moving or expunging (INV-01, INV-02, engine.ts). A
//   refused message is reported as such (bulk: reason `changed`), never silently counted as done.
// - One delete per message at a time (INV-03).
import type { MessageRef } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { MailContext } from './context.ts';
import type { FlagName, MovedRef } from './engine.ts';
import { notePersonalMove } from './promotionsLearn.ts';
import {
  adjustCounts,
  CountDeltas,
  folderRow,
  mappingsOf,
  type OwnedMessage,
  ownedAccount,
  ownedMessages,
  refOf,
  roleFolder,
  rolePaths,
  SPAM_RULE,
} from './store.ts';

/**
 * Columns a moved row carries to its new place: every stored column but the generated ones and three
 * that take their defaults. `synced_at` must be fresh: a destination sync already running keeps a row
 * missing from its UID set only when it was written after that sync started, so a carried old stamp
 * would let it delete the message just moved in. `is_deleted` and `snippet_attempted_at` start over.
 */
const CARRIED = [
  'attachments',
  'bcc_addresses',
  'body_html',
  'body_text',
  'category',
  'cc_addresses',
  'date',
  'delivery_addresses',
  'flags',
  'forwarded_from_email',
  'forwarded_from_name',
  'forwarded_via',
  'from_email',
  'from_name',
  'has_attachments',
  'in_reply_to',
  'is_bulk',
  'is_read',
  'is_starred',
  'list_id',
  'list_post',
  'list_unsubscribe',
  'list_unsubscribe_post',
  'message_id',
  'provider_msgid',
  'reaction_emoji',
  'reaction_parts',
  'read_changed_at',
  'reply_to',
  'sender_email',
  'sender_name',
  'snippet',
  'star_changed_at',
  'subject',
  'thread_id',
  'thread_references',
  'to_addresses',
  'unsubscribe_state',
  'unsubscribed_at',
] as const;

const carriedList = sql.join(CARRIED.map((c) => sql.ref(c)));

/** What the receiving server said of the sender (specs/api/mail-sender-verified.md): of the mail, not of its folder. */
const VERDICT = sql`sender_verified, sender_failed`;
/**
 * The verdict of the moved row `m`, for its new place. Not into nor out of Junk, where a mail is never verified: the next
 * sync judges it again there, from its headers.
 */
const carriedVerdict = (m: string, dest: string) => {
  const kept = (
    column: string,
  ) => sql`CASE WHEN EXISTS (SELECT 1 FROM folders f WHERE f.account_id = ${sql.ref(`${m}.account_id`)}
    AND f.path IN (${sql.ref(`${m}.folder`)}, ${dest}) AND (${SPAM_RULE} OR f.path = (SELECT a.folder_mappings->>'spam' FROM email_accounts a WHERE a.id = f.account_id))) THEN NULL ELSE ${sql.ref(`${m}.${column}`)} END`;
  return { verified: kept('sender_verified'), failed: kept('sender_failed') };
};

type DroppedRow = { message_id: string | null; thread_id: string | null; date: Date | null };
/** Per account and destination folder: the rows dropped after a move without a new UID, waiting for a sync. */
const destinationSyncs = new Map<string, { dropped: DroppedRow[]; tail: Promise<void> }>();

/**
 * Puts a moved row at its destination. Known UID: with `keepId` the row is repointed (a row a sync
 * already put at that UID goes); without, it is re-inserted under a new id, so a replayed delete of the
 * old id cannot reach the copy in Trash (INV-03), and a synced row at that UID wins, keeping what only
 * Plimail knew, and the thread the user saw. Unknown UID: the row goes, the destination is synced, and the
 * copy that sync files gets the dropped row's thread back (restoreThread).
 */
export async function relocate(
  ctx: Pick<MailContext, 'db' | 'ops' | 'log' | 'runtime'>,
  row: OwnedMessage,
  dest: string,
  newUid: number | null,
  keepId: boolean,
): Promise<string | null> {
  const db = ctx.db;
  if (newUid === null) {
    const dropped = await db
      .deleteFrom('messages')
      .where('id', '=', row.id)
      .returning(['message_id', 'thread_id', 'date'])
      .executeTakeFirst();
    const key = `${row.account_id}\u0000${dest}`;
    let queue = destinationSyncs.get(key);
    if (!queue) {
      queue = { dropped: [], tail: Promise.resolve() };
      destinationSyncs.set(key, queue);
    }
    const q = queue;
    if (dropped) q.dropped.push(dropped);
    ctx.runtime.background(ctx.log, 'destination sync', () => {
      // One sync of a destination at a time, each followed by the restores of the rows dropped before it
      // began: two syncs of one folder at once (a bulk move) could each miss the copy the other files.
      const run = q.tail.then(async () => {
        const batch = q.dropped.splice(0);
        if (batch.length === 0 && dropped) return; // an earlier run already took this row
        await ctx.ops.syncFolder(row.account_id, dest);
        for (const d of batch) await restoreThread(db, row.account_id, dest, d);
      });
      const tail = run.catch(() => {});
      q.tail = tail;
      void tail.then(() => {
        if (q.tail === tail && q.dropped.length === 0 && destinationSyncs.get(key) === q)
          destinationSyncs.delete(key);
      });
      return run;
    });
    return null;
  }
  const verdict = carriedVerdict('messages', dest);
  return db.transaction().execute(async (trx) => {
    const there = await trx
      .selectFrom('messages')
      .select('id')
      .where('account_id', '=', row.account_id)
      .where('folder', '=', dest)
      .where('uid', '=', String(newUid))
      .where('id', '<>', row.id)
      .executeTakeFirst();
    if (keepId) {
      if (there) await trx.deleteFrom('messages').where('id', '=', there.id).execute();
      await trx
        .updateTable('messages')
        .set({
          folder: dest,
          uid: String(newUid),
          synced_at: sql`now()`,
          sender_verified: sql<boolean | null>`${verdict.verified}`,
          sender_failed: sql<boolean | null>`${verdict.failed}`,
        })
        .where('id', '=', row.id)
        .execute();
      return row.id;
    }
    if (there) {
      // The synced row stays, and takes what only Plimail knew from the moved row when it had it.
      await sql`UPDATE messages t SET category = coalesce(s.category, t.category),
          unsubscribed_at = coalesce(s.unsubscribed_at, t.unsubscribed_at),
          unsubscribe_state = coalesce(s.unsubscribe_state, t.unsubscribe_state),
          bcc_addresses = coalesce(s.bcc_addresses, t.bcc_addresses),
          thread_id = coalesce(s.thread_id, t.thread_id)
        FROM messages s WHERE t.id = ${there.id} AND s.id = ${row.id}`.execute(trx);
      // Pinned if either was.
      await sql`INSERT INTO message_pins (message_id) SELECT ${there.id}::uuid
        WHERE EXISTS (SELECT 1 FROM message_pins WHERE message_id = ${row.id})
        ON CONFLICT (message_id) DO NOTHING`.execute(trx);
      await trx.deleteFrom('messages').where('id', '=', row.id).execute();
      return there.id;
    }
    const { rows } = await sql<{ id: string }>`
      INSERT INTO messages (account_id, folder, uid, ${carriedList}, ${VERDICT})
      SELECT account_id, ${dest}, ${String(newUid)}, ${carriedList}, ${verdict.verified}, ${verdict.failed}
      FROM messages WHERE id = ${row.id}
      RETURNING id`.execute(trx);
    // The new row keeps the pin of the old one, which the delete below takes away.
    if (rows[0])
      await sql`INSERT INTO message_pins (message_id)
        SELECT ${rows[0].id}::uuid WHERE EXISTS (SELECT 1 FROM message_pins WHERE message_id = ${row.id})`.execute(
        trx,
      );
    await trx.deleteFrom('messages').where('id', '=', row.id).execute();
    return rows[0]?.id ?? null;
  });
}

/**
 * `relocate(…, keepId = false)` for the rows of one account the server moved to known UIDs, in one transaction of
 * five statements whatever their number: a bulk move or archive of 50 messages was 50 transactions. Same result per
 * row: a row a sync already put at the new UID stays and takes what only Plimail knew; any other is re-inserted
 * under a new id and the old one goes.
 */
export async function relocateMany(
  ctx: Pick<MailContext, 'db'>,
  moves: { row: OwnedMessage; newUid: number }[],
  dest: string,
): Promise<void> {
  if (moves.length === 0) return;
  const accountId = (moves[0] as { row: OwnedMessage }).row.account_id;
  if (moves.some((m) => m.row.account_id !== accountId))
    throw new Error('relocateMany: one account at a time');
  const ids = moves.map((m) => m.row.id);
  const uids = moves.map((m) => String(m.newUid));
  const verdict = carriedVerdict('messages', dest);
  await ctx.db.transaction().execute(async (trx) => {
    const there = await sql<{ id: string; uid: string }>`
      SELECT id, uid FROM messages
      WHERE account_id = ${accountId} AND folder = ${dest} AND uid = ANY(${uids}::bigint[])
        AND id <> ALL(${ids}::uuid[])`.execute(trx);
    const synced = new Map(there.rows.map((r) => [String(r.uid), r.id]));
    const merge = moves.flatMap((m) => {
      const target = synced.get(String(m.newUid));
      return target ? [{ from: m.row.id, to: target }] : [];
    });
    if (merge.length > 0) {
      // The synced row stays, and takes what only Plimail knew from the moved row when it had it.
      await sql`UPDATE messages t SET category = coalesce(s.category, t.category),
          unsubscribed_at = coalesce(s.unsubscribed_at, t.unsubscribed_at),
          unsubscribe_state = coalesce(s.unsubscribe_state, t.unsubscribe_state),
          bcc_addresses = coalesce(s.bcc_addresses, t.bcc_addresses),
          thread_id = coalesce(s.thread_id, t.thread_id)
        FROM unnest(${merge.map((m) => m.to)}::uuid[], ${merge.map((m) => m.from)}::uuid[]) AS v(target, source)
        JOIN messages s ON s.id = v.source
        WHERE t.id = v.target`.execute(trx);
      // Pinned if either was.
      await sql`INSERT INTO message_pins (message_id)
        SELECT v.target FROM unnest(${merge.map((m) => m.to)}::uuid[], ${merge.map((m) => m.from)}::uuid[]) AS v(target, source)
        WHERE EXISTS (SELECT 1 FROM message_pins p WHERE p.message_id = v.source)
        ON CONFLICT (message_id) DO NOTHING`.execute(trx);
    }
    const fresh = moves.filter((m) => !synced.has(String(m.newUid)));
    if (fresh.length > 0) {
      await sql`INSERT INTO messages (account_id, folder, uid, ${carriedList}, ${VERDICT})
        SELECT account_id, ${dest}, v.new_uid, ${carriedList}, ${verdict.verified}, ${verdict.failed}
        FROM unnest(${fresh.map((m) => m.row.id)}::uuid[], ${fresh.map((m) => String(m.newUid))}::bigint[]) AS v(old_id, new_uid)
        JOIN messages ON messages.id = v.old_id`.execute(trx);
      // The new rows keep the pin of the old ones, which the delete below takes away.
      await sql`INSERT INTO message_pins (message_id)
        SELECT n.id
        FROM unnest(${fresh.map((m) => m.row.id)}::uuid[], ${fresh.map((m) => String(m.newUid))}::bigint[]) AS v(old_id, new_uid)
        JOIN message_pins p ON p.message_id = v.old_id
        JOIN messages n ON n.account_id = ${accountId} AND n.folder = ${dest} AND n.uid = v.new_uid`.execute(
        trx,
      );
    }
    await sql`DELETE FROM messages WHERE id = ANY(${ids}::uuid[])`.execute(trx);
  });
}

/**
 * Gives a message re-filed by the destination sync after a move without a new UID the thread its dropped
 * row had. The sync threads it again from its headers, which loses a thread formed on the subject alone
 * once the mail is older than the subject window (90 days) or a merge the headers do not show. Only a copy
 * with the same Message-ID and Date (one second of slack) takes it, and only while another live row of
 * the account is still in that thread: a thread merged away since, or one the message was alone in, is
 * left to the sync.
 */
async function restoreThread(
  db: Database,
  accountId: string,
  folder: string,
  dropped: DroppedRow,
): Promise<void> {
  const { message_id: messageId, thread_id: threadId, date } = dropped;
  if (!messageId || !threadId) return;
  const sameDate =
    date === null
      ? sql`true`
      : sql`(m.date IS NULL OR abs(extract(epoch FROM m.date - ${date}::timestamptz)) <= 1)`;
  await sql`UPDATE messages m SET thread_id = ${threadId}
    WHERE m.account_id = ${accountId} AND m.folder = ${folder} AND m.message_id = ${messageId}
      AND m.is_deleted = false AND m.thread_id IS DISTINCT FROM ${threadId} AND ${sameDate}
      AND EXISTS (SELECT 1 FROM messages o WHERE o.account_id = ${accountId} AND o.thread_id = ${threadId}
                  AND o.id <> m.id AND o.is_deleted = false)`.execute(db);
}

const unreadDelta = (row: OwnedMessage) => (row.is_read ? 0 : 1);

/** A moved row leaves its folder's counts and, when the destination UID is known, joins the destination's. */
function countMove(counts: CountDeltas, row: OwnedMessage, dest: string | null, newUid: number | null) {
  counts.add(row.account_id, row.folder, -1, -unreadDelta(row));
  if (dest && newUid !== null) counts.add(row.account_id, dest, 1, unreadDelta(row));
}

/** Runs `fn` with a fresh `CountDeltas` and writes it once at the end, also when `fn` throws half-way. */
async function withCounts<T>(db: Database, fn: (counts: CountDeltas) => Promise<T>): Promise<T> {
  const counts = new CountDeltas();
  try {
    return await fn(counts);
  } finally {
    await counts.flush(db);
  }
}

// ── Flags ─────────────────────────────────────────────────────────────────────

const FLAG_COLUMN = { seen: 'is_read', flagged: 'is_starred' } as const;

/**
 * Sets read or star on the user's live messages among `ids`. The database first (with the change
 * stamp the flag sync honours), counts and `message_flags`, then the IMAP STORE in the background.
 * Returns the ids whose value changed. `withAccountId`: the event names the message's account, as the
 * single-message routes do (specs/api/mail-actions.md); the bulk routes leave it out.
 */
export async function setFlags(
  ctx: MailContext,
  userId: string,
  ids: string[],
  flag: FlagName,
  value: boolean,
  opts: { withAccountId?: boolean } = {},
): Promise<{ found: OwnedMessage[]; changed: OwnedMessage[] }> {
  const found = (await ownedMessages(ctx.db, userId, ids)).filter((r) => !r.is_deleted);
  const col = FLAG_COLUMN[flag];
  const current = (r: OwnedMessage) => (flag === 'seen' ? r.is_read : r.is_starred);
  const changed = found.filter((r) => current(r) !== value);
  // The single-message routes write (and push) unconditionally; the bulk routes only the rows whose value
  // changes, so opening an already-read message neither restamps it nor overrides another client's
  // "unread" on the server.
  const written = opts.withAccountId ? found : changed;
  if (written.length > 0) {
    const stamp = flag === 'seen' ? 'read_changed_at' : 'star_changed_at';
    await ctx.db
      .updateTable('messages')
      .set({ [col]: value, [stamp]: sql`now()` })
      .where(
        'id',
        'in',
        written.map((r) => r.id),
      )
      .execute();
  }
  if (flag === 'seen') {
    // One counts write per folder, not per message (CountDeltas).
    const counts = new CountDeltas();
    for (const r of changed) counts.add(r.account_id, r.folder, 0, value ? -1 : 1);
    await counts.flush(ctx.db);
  }
  if (changed.length > 0) {
    const changes = changed.map((r) => ({ id: r.id, [col]: value }));
    const accountId = opts.withAccountId ? changed[0]?.account_id : undefined;
    ctx.notify(userId, {
      type: 'message_flags',
      ...(accountId ? { accountId } : {}),
      changes,
    } as never);
  }
  const refs = written.map(refOf);
  if (refs.length === 0) return { found, changed };
  ctx.runtime.background(ctx.log, 'flag push', async () => {
    const report = await ctx.ops.setFlag(refs, flag, value);
    if (report.failed.length > 0) {
      ctx.log.warn({ flag, failed: report.failed.length }, 'flag push failed; the next sync re-checks it');
    }
  });
  return { found, changed };
}

/**
 * The rows first, then one `markAllRead` on the server, bounded by the highest UID the user's rows hold now
 * and the folder's UIDVALIDITY: mail that arrives meanwhile stays unread, and the engine skips the rows the
 * cache holds as unread again by the time its search runs. The ceiling and the UIDVALIDITY come from one
 * statement, so one snapshot: a sync that renumbers the folder commits its new UIDVALIDITY and the removal
 * of the old rows together, and a ceiling of the old numbering never leaves with the new one. Without a
 * known UIDVALIDITY nothing goes to the server (the UIDs could not be checked there).
 */
export async function markAllRead(ctx: MailContext, userId: string, accountId: string, folder: string) {
  const { rows } = await sql<{ uid_ceiling: string | null; uid_validity: string | null }>`
    WITH seen AS (
      SELECT
        (SELECT max(uid) FROM messages
          WHERE account_id = ${accountId} AND folder = ${folder} AND is_deleted = false) AS uid_ceiling,
        (SELECT uid_validity FROM folders WHERE account_id = ${accountId} AND path = ${folder}) AS uid_validity
    ), marked AS (
      UPDATE messages SET is_read = true, read_changed_at = now()
      WHERE account_id = ${accountId} AND folder = ${folder} AND is_deleted = false
      RETURNING 1
    ), counted AS (
      UPDATE folders SET unread_count = 0 WHERE account_id = ${accountId} AND path = ${folder}
      RETURNING 1
    )
    SELECT uid_ceiling, uid_validity FROM seen`.execute(ctx.db);
  ctx.notify(userId, { type: 'sync_complete', accountId });
  const uidCeiling = Number(rows[0]?.uid_ceiling ?? 0);
  if (!(uidCeiling > 0)) return;
  const known = rows[0]?.uid_validity;
  if (known == null) {
    ctx.log.error(
      { accountId, folder, uidCeiling },
      'mark-all-read not sent to the server: the folder has no known UIDVALIDITY',
    );
    return;
  }
  const uidValidity = Number(known);
  ctx.runtime.background(ctx.log, 'mark all read', async () => {
    try {
      await ctx.ops.markAllRead(accountId, folder, { uidCeiling, uidValidity });
    } catch (err) {
      const where = { err, accountId, folder, uidCeiling };
      // The engine queues a pass its retries did not get to the server and replays it on reconnect (it logs
      // that, and skips it for an account it no longer runs): a warning. A renumbered folder or read-only
      // mode is never retried: an error.
      if (NOT_QUEUED.has(String((err as { name?: unknown } | null)?.name)))
        ctx.log.error(where, 'mark-all-read failed and will not be retried');
      else ctx.log.warn(where, 'mark-all-read failed, left to the engine to replay');
    }
  });
}

/** `markAllRead` errors the engine does not queue for a replay (packages/imap). */
const NOT_QUEUED: ReadonlySet<string> = new Set(['MessageMismatchError', 'ReadOnlyError']);

// ── Delete, move, archive ──────────────────────────────────────────────────────

export type DeleteFailReason = 'not_found' | 'no_trash' | 'changed' | 'imap';

type AccountPlan = {
  trash: string | null;
  trashPaths: Set<string>;
  draftsPaths: Set<string>;
};

async function deletePlan(db: Database, userId: string, accountId: string): Promise<AccountPlan> {
  const account = await ownedAccount(db, userId, accountId);
  const mappings = mappingsOf(account?.folder_mappings);
  const trashPaths = await rolePaths(db, accountId, mappings, 'trash');
  const [trash] = trashPaths;
  return {
    trash: trash ?? null,
    trashPaths,
    draftsPaths: await rolePaths(db, accountId, mappings, 'drafts'),
  };
}

/** Rows the engine refused to expunge describe a message the server no longer has at that UID: they go. */
async function dropRefused(ctx: MailContext, userId: string, rows: OwnedMessage[]) {
  if (rows.length === 0) return;
  await ctx.db
    .deleteFrom('messages')
    .where(
      'id',
      'in',
      rows.map((r) => r.id),
    )
    .execute();
  const folders = new Map<string, OwnedMessage>();
  const counts = new CountDeltas();
  for (const r of rows) {
    counts.add(r.account_id, r.folder, -1, -unreadDelta(r));
    folders.set(`${r.account_id}\u0000${r.folder}`, r);
  }
  await counts.flush(ctx.db);
  for (const r of folders.values()) {
    ctx.runtime.background(ctx.log, 'folder sync', () => ctx.ops.syncFolder(r.account_id, r.folder));
    ctx.notify(userId, { type: 'folder_updated', accountId: r.account_id, folder: r.folder });
  }
}

const byRef = (rows: OwnedMessage[]) => {
  const map = new Map<string, OwnedMessage>();
  for (const r of rows) map.set(refKey(refOf(r)), r);
  return (ref: MessageRef) => map.get(refKey(ref)) as OwnedMessage;
};
const refKey = (r: MessageRef) => `${r.accountId}\u0000${r.folder}\u0000${r.uid}`;

export type BulkDeleteResult = { deleted: string[]; failed: Array<{ id: string; reason: DeleteFailReason }> };

/**
 * Trash, or expunge what already is in Trash or Drafts. Every requested id ends in exactly one list. With
 * `expunge: false` nothing is deleted for good: a row found in Trash or Drafts is left there and fails `changed`.
 */
export async function bulkDelete(
  ctx: MailContext,
  userId: string,
  ids: string[],
  opts: { expunge?: boolean } = {},
): Promise<BulkDeleteResult> {
  // UUIDs compare without case: an owned id sent in uppercase is the same message.
  const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
  const rows = (await ownedMessages(ctx.db, userId, unique)).filter((r) => !r.is_deleted);
  const result: BulkDeleteResult = { deleted: [], failed: [] };
  const owned = new Set(rows.map((r) => r.id));
  for (const id of unique) if (!owned.has(id)) result.failed.push({ id, reason: 'not_found' });
  const keys = unique.map((id) => `${userId}:${id}`).filter((k) => owned.has(k.slice(userId.length + 1)));
  const busy = keys.filter((k) => ctx.runtime.deleting.has(k));
  for (const k of busy) result.failed.push({ id: k.slice(userId.length + 1), reason: 'imap' });
  const mine = keys.filter((k) => !ctx.runtime.deleting.has(k));
  for (const k of mine) ctx.runtime.deleting.add(k);
  try {
    const todo = rows.filter((r) => mine.includes(`${userId}:${r.id}`));
    const accounts = new Map<string, OwnedMessage[]>();
    for (const r of todo) accounts.set(r.account_id, [...(accounts.get(r.account_id) ?? []), r]);
    for (const [accountId, list] of accounts) {
      const plan = await deletePlan(ctx.db, userId, accountId);
      if (!plan.trash) {
        for (const r of list) result.failed.push({ id: r.id, reason: 'no_trash' });
        continue;
      }
      const binned = list.filter((r) => plan.trashPaths.has(r.folder) || plan.draftsPaths.has(r.folder));
      const expunge = opts.expunge === false ? [] : binned;
      for (const r of opts.expunge === false ? binned : [])
        result.failed.push({ id: r.id, reason: 'changed' });
      const trash = list.filter((r) => !binned.includes(r));
      const rowOf = byRef(list);

      const removed = await ctx.ops.remove(expunge.map(refOf));
      const gone = removed.deleted.map(rowOf);
      if (gone.length > 0) {
        await ctx.db
          .deleteFrom('messages')
          .where(
            'id',
            'in',
            gone.map((r) => r.id),
          )
          .execute();
        const counts = new CountDeltas();
        for (const r of gone) counts.add(r.account_id, r.folder, -1, -unreadDelta(r));
        await counts.flush(ctx.db);
      }
      result.deleted.push(...gone.map((r) => r.id));
      const refused = removed.refused.map(rowOf);
      await dropRefused(ctx, userId, refused);
      for (const r of refused) result.failed.push({ id: r.id, reason: 'changed' });
      for (const ref of removed.failed) result.failed.push({ id: rowOf(ref).id, reason: 'imap' });

      const moved = await ctx.ops.guarded(trash.map(refOf), async () => {
        const report = await ctx.ops.move(trash.map(refOf), plan.trash as string);
        await applyMoves(ctx, report.moved, rowOf, plan.trash as string, false);
        return report;
      });
      result.deleted.push(...moved.moved.map((m) => rowOf(m.ref).id));
      for (const ref of moved.refused) result.failed.push({ id: rowOf(ref).id, reason: 'changed' });
      for (const ref of moved.failed) result.failed.push({ id: rowOf(ref).id, reason: 'imap' });
      resyncSources(ctx, [...moved.refused, ...moved.failed]);
      if (moved.moved.length > 0) {
        ctx.notify(userId, { type: 'folder_updated', accountId, folder: plan.trash });
      }
    }
  } finally {
    for (const k of mine) ctx.runtime.deleting.delete(k);
  }
  return result;
}

/** A move the engine did not make leaves the row; its folder is synced so a stale row is corrected. */
function resyncSources(ctx: MailContext, refs: MessageRef[]) {
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = `${ref.accountId}\u0000${ref.folder}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ctx.runtime.background(ctx.log, 'folder sync', () => ctx.ops.syncFolder(ref.accountId, ref.folder));
  }
}

async function applyMoves(
  ctx: MailContext,
  moved: MovedRef[],
  rowOf: (ref: MessageRef) => OwnedMessage,
  dest: string,
  keepId: boolean,
) {
  await withCounts(ctx.db, async (counts) => {
    if (keepId) {
      for (const m of moved) {
        const row = rowOf(m.ref);
        await relocate(ctx, row, dest, m.newUid, keepId);
        countMove(counts, row, dest, m.newUid);
      }
      return;
    }
    const known: { row: OwnedMessage; newUid: number }[] = [];
    for (const m of moved) {
      const row = rowOf(m.ref);
      if (m.newUid === null) {
        await relocate(ctx, row, dest, null, false);
        countMove(counts, row, dest, null);
      } else known.push({ row, newUid: m.newUid });
    }
    await relocateMany(ctx, known, dest);
    for (const { row, newUid } of known) countMove(counts, row, dest, newUid);
  });
}

export type DeleteOneResult = { ok: true } | { status: 404 | 409 | 422 | 500; error: string };

export const CHANGED_ON_SERVER =
  'This message changed on the server and was not deleted. Refresh and try again.';

export async function deleteMessage(ctx: MailContext, userId: string, id: string): Promise<DeleteOneResult> {
  // Checked before the lookup, as the old route did: a second DELETE while the first is in flight is the
  // 409 even when the first one already moved or dropped the row. Lowercase: `ABC...` and `abc...` are
  // one message, and the key is the row id the bulk delete uses.
  const key = `${userId}:${id.toLowerCase()}`;
  if (ctx.runtime.deleting.has(key)) return { status: 409, error: 'This message is already being deleted' };
  ctx.runtime.deleting.add(key);
  try {
    const [row] = (await ownedMessages(ctx.db, userId, [id])).filter((r) => !r.is_deleted);
    if (!row) return { status: 404, error: 'Message not found' };
    const plan = await deletePlan(ctx.db, userId, row.account_id);
    const isDraft = plan.draftsPaths.has(row.folder);
    if (!isDraft && !plan.trash) return { status: 422, error: 'No Trash folder configured for this account' };
    if (isDraft || plan.trashPaths.has(row.folder)) {
      const report = await ctx.ops.remove([refOf(row)]);
      if (report.refused.length > 0) {
        await dropRefused(ctx, userId, [row]);
        return { status: 409, error: CHANGED_ON_SERVER };
      }
      if (report.deleted.length === 0) {
        return { status: 500, error: isDraft ? 'Failed to delete draft' : 'Failed to delete message' };
      }
      await ctx.db.deleteFrom('messages').where('id', '=', row.id).execute();
      await adjustCounts(ctx.db, row.account_id, row.folder, -1, -unreadDelta(row));
    } else {
      const trash = plan.trash as string;
      const report = await ctx.ops.guarded([refOf(row)], async () => {
        const moved = await ctx.ops.move([refOf(row)], trash);
        const [done] = moved.moved;
        if (done) {
          await relocate(ctx, row, trash, done.newUid, false);
          await withCounts(ctx.db, async (counts) => countMove(counts, row, trash, done.newUid));
        }
        return moved;
      });
      if (report.moved.length === 0) {
        resyncSources(ctx, [refOf(row)]);
        // Said in the log: a delete that silently answers 500 is how a message that cannot be trashed hides.
        ctx.log.warn(
          { accountId: row.account_id, folder: row.folder, refused: report.refused.length > 0 },
          'delete: the message was not moved to Trash',
        );
        if (report.refused.length > 0) return { status: 409, error: CHANGED_ON_SERVER };
        return { status: 500, error: 'Failed to delete message' };
      }
    }
    ctx.notify(userId, { type: 'folder_updated', accountId: row.account_id, folder: row.folder });
    return { ok: true };
  } finally {
    ctx.runtime.deleting.delete(key);
  }
}

/** Moves the user's messages to `folder` of their own account. Returns the ids the server moved. */
export async function bulkMove(
  ctx: MailContext,
  userId: string,
  ids: string[],
  folder: string,
): Promise<string[]> {
  const rows = (await ownedMessages(ctx.db, userId, [...new Set(ids)])).filter((r) => !r.is_deleted);
  const done: string[] = [];
  for (const [accountId, list] of groupByAccount(rows)) {
    if (!(await folderRow(ctx.db, accountId, folder))) continue;
    // Before the move: once in its folder, a mail may be read by a sync at any time.
    const learn = await notePersonalMove(ctx.db, userId, accountId, list, folder);
    const moved = await moveOwned(ctx, userId, list, folder, false);
    await learn(moved.map((m) => m.row));
    done.push(...moved.map((m) => m.row.id));
  }
  return done;
}

/**
 * Moves rows of one account of the user on the server, then in the database; the ones the server moved. `keepId`: a row
 * keeps its id (one by one), when the new UID is known.
 */
export async function moveOwned(
  ctx: MailContext,
  userId: string,
  rows: OwnedMessage[],
  folder: string,
  keepId: boolean,
): Promise<{ row: OwnedMessage; newUid: number | null }[]> {
  const accountId = rows[0]?.account_id;
  if (!accountId) return [];
  const rowOf = byRef(rows);
  const report = await ctx.ops.guarded(rows.map(refOf), async () => {
    const moved = await ctx.ops.move(rows.map(refOf), folder);
    await applyMoves(ctx, moved.moved, rowOf, folder, keepId);
    return moved;
  });
  resyncSources(ctx, [...report.refused, ...report.failed]);
  if (report.moved.length > 0) ctx.notify(userId, { type: 'folder_updated', accountId, folder });
  return report.moved.map((m) => ({ row: rowOf(m.ref), newUid: m.newUid }));
}

export async function bulkArchive(ctx: MailContext, userId: string, ids: string[]) {
  const rows = (await ownedMessages(ctx.db, userId, [...new Set(ids)])).filter((r) => !r.is_deleted);
  const archived: string[] = [];
  const noArchiveFolder: string[] = [];
  for (const [accountId, list] of groupByAccount(rows)) {
    const account = await ownedAccount(ctx.db, userId, accountId);
    const dest = await roleFolder(ctx.db, accountId, mappingsOf(account?.folder_mappings), 'archive');
    if (!dest) {
      noArchiveFolder.push(accountId);
      continue;
    }
    const destRow = await folderRow(ctx.db, accountId, dest);
    const allMail = destRow?.special_use === '\\All';
    const movable = list.filter((r) => r.folder !== dest);
    const rowOf = byRef(movable);
    const report = await ctx.ops.guarded(movable.map(refOf), async () => {
      const moved = await ctx.ops.move(movable.map(refOf), dest);
      if (allMail) {
        // All Mail is not synced: the messages leave our view.
        const rows = moved.moved.map((m) => rowOf(m.ref));
        await withCounts(ctx.db, async (counts) => {
          if (rows.length > 0)
            await ctx.db
              .deleteFrom('messages')
              .where(
                'id',
                'in',
                rows.map((r) => r.id),
              )
              .execute();
          for (const row of rows) countMove(counts, row, null, null);
        });
        archived.push(...rows.map((r) => r.id));
      } else {
        await applyMoves(ctx, moved.moved, rowOf, dest, false);
        archived.push(...moved.moved.map((m) => rowOf(m.ref).id));
      }
      return moved;
    });
    resyncSources(ctx, [...report.refused, ...report.failed]);
    if (report.moved.length > 0 && !allMail)
      ctx.notify(userId, { type: 'folder_updated', accountId, folder: dest });
  }
  return { archived, noArchiveFolder };
}

function groupByAccount(rows: OwnedMessage[]): Map<string, OwnedMessage[]> {
  const out = new Map<string, OwnedMessage[]>();
  for (const r of rows) out.set(r.account_id, [...(out.get(r.account_id) ?? []), r]);
  return out;
}

// ── Spam, ham, copy ───────────────────────────────────────────────────────────

export type SpamResult =
  | { ok: true; folder: string; newUid: number | null }
  | { ok: true; alreadyInFolder: true; folder: string }
  | { status: 400 | 404 | 422 | 502; error: string };

export async function moveSpam(
  ctx: MailContext,
  userId: string,
  id: string,
  spam: boolean,
): Promise<SpamResult> {
  const [row] = (await ownedMessages(ctx.db, userId, [id])).filter((r) => !r.is_deleted);
  if (!row) return { status: 404, error: 'Message not found' };
  const account = await ownedAccount(ctx.db, userId, row.account_id);
  const mappings = mappingsOf(account?.folder_mappings);
  const spamPaths = await rolePaths(ctx.db, row.account_id, mappings, 'spam');
  let dest: string;
  if (spam) {
    const [first] = spamPaths;
    if (!first) return { status: 422, error: 'No spam folder configured for this account' };
    // Only the resolved spam folder is "already there": a message in a secondary spam-like folder moves.
    if (row.folder === first) return { ok: true, alreadyInFolder: true, folder: first };
    dest = first;
  } else {
    if (!spamPaths.has(row.folder)) return { status: 400, error: 'Message is not in the spam folder' };
    dest = mappings.inbox || 'INBOX';
    if (row.folder === dest) return { ok: true, alreadyInFolder: true, folder: dest };
  }
  const { report, done } = await ctx.ops.guarded([refOf(row)], async () => {
    const report = await ctx.ops.move([refOf(row)], dest);
    const [done] = report.moved;
    if (done) {
      await relocate(ctx, row, dest, done.newUid, true);
      await withCounts(ctx.db, async (counts) => countMove(counts, row, dest, done.newUid));
    }
    return { report, done };
  });
  if (!done) {
    resyncSources(ctx, [refOf(row)]);
    const detail =
      report.refused.length > 0 ? 'the message changed on the server' : 'the server refused the move';
    return { status: 502, error: `IMAP move failed: ${detail}` };
  }
  if (spam && !mappings.spam) {
    await sql`UPDATE email_accounts SET folder_mappings = coalesce(folder_mappings, '{}'::jsonb) || jsonb_build_object('spam', ${dest}::text)
      WHERE id = ${row.account_id}`
      .execute(ctx.db)
      .catch(() => {});
  }
  ctx.notify(userId, { type: 'folder_updated', accountId: row.account_id, folder: dest });
  return { ok: true, folder: dest, newUid: done.newUid };
}

const SYSTEM_SPECIAL_USE = new Set([
  '\\inbox',
  '\\sent',
  '\\drafts',
  '\\trash',
  '\\junk',
  '\\spam',
  '\\archive',
  '\\all',
  '\\flagged',
]);
const SYSTEM_NAMES = new Set([
  'inbox',
  'sent',
  'drafts',
  'trash',
  'spam',
  'junk',
  'archive',
  'all mail',
  'starred',
  'important',
]);

const errorCode = (err: unknown): unknown =>
  err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;

const COPY_REFUSALS = new Set(['mismatch', 'unprovable', 'uidvalidity_changed']);

/**
 * The engine's copy errors, told apart by `name` and `code` (packages/imap `CopyGoneError` and
 * `CopyRefusedError`, not imported): `gone` when nothing is at the UID any more, `refused` when the UID may
 * name another message. Neither copied anything.
 */
export function copyErrorKind(err: unknown): 'gone' | 'refused' | 'other' {
  if (!(err instanceof Error)) return 'other';
  const code = errorCode(err);
  if (err.name === 'NotFoundError' && code === 'gone') return 'gone';
  if (err.name === 'MessageMismatchError' && typeof code === 'string' && COPY_REFUSALS.has(code))
    return 'refused';
  return 'other';
}

export type CopyResult = { ok: true; uid: number | null } | { status: 400 | 404 | 502; error: string };

/** A "label": a copy into a user folder; the message stays where it is. */
export async function copyMessage(
  ctx: MailContext,
  userId: string,
  id: string,
  folder: string,
): Promise<CopyResult> {
  const [row] = (await ownedMessages(ctx.db, userId, [id])).filter((r) => !r.is_deleted && r.account_enabled);
  if (!row) return { status: 404, error: 'Message not found' };
  const target = await folderRow(ctx.db, row.account_id, folder);
  if (!target || target.no_select || target.path === row.folder) {
    return { status: 400, error: 'Folder is not a copy target' };
  }
  const account = await ownedAccount(ctx.db, userId, row.account_id);
  const mapped = Object.values(mappingsOf(account?.folder_mappings));
  if (
    SYSTEM_SPECIAL_USE.has((target.special_use ?? '').toLowerCase()) ||
    SYSTEM_NAMES.has(target.name.toLowerCase()) ||
    mapped.includes(target.path)
  ) {
    return { status: 400, error: 'System folder is not a label target' };
  }
  let uid: number | null;
  try {
    uid = await ctx.ops.copy(refOf(row), folder);
  } catch (err) {
    const kind = copyErrorKind(err);
    if (kind !== 'other') resyncSources(ctx, [refOf(row)]);
    if (kind === 'gone') return { status: 404, error: 'Message not found' };
    if (kind === 'refused') {
      // Not a server failure: the row is stale (the UID names another message, or the folder was
      // renumbered). The front shows the same error; the log tells it apart.
      ctx.log.warn(
        { err, accountId: row.account_id, folder: row.folder, uid: row.uid, code: errorCode(err) },
        'copy refused: the uid no longer names the message',
      );
    } else {
      ctx.log.warn({ err }, 'copy failed');
    }
    return { status: 502, error: 'Could not copy message' };
  }
  try {
    if (uid === null) throw new Error('no destination uid');
    const verdict = carriedVerdict('messages', folder);
    const { rows } = await sql<{
      id: string;
    }>`INSERT INTO messages (account_id, folder, uid, ${carriedList}, ${VERDICT})
      SELECT account_id, ${folder}, ${String(uid)}, ${carriedList}, ${verdict.verified}, ${verdict.failed}
      FROM messages WHERE id = ${row.id}
      ON CONFLICT DO NOTHING RETURNING id`.execute(ctx.db);
    // A sync already filed that uid: its row stands, and the folder's sync settles the counts.
    if (rows.length === 0) throw new Error('destination uid already filed');
    await adjustCounts(ctx.db, row.account_id, folder, 1, unreadDelta(row));
  } catch {
    // The copy exists on the server: a retry would make a second one. The sync brings the row.
    ctx.runtime.background(ctx.log, 'folder sync', () => ctx.ops.syncFolder(row.account_id, folder));
  }
  ctx.notify(userId, { type: 'folder_updated', accountId: row.account_id, folder });
  return { ok: true, uid };
}
