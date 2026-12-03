// Snooze (specs/api/mail-actions.md#mailsnooze, #mailchangesnooze, #mailunsnooze). A snooze record is
// written before the move, so a crash after the move never leaves mail in Snoozed with nothing to wake it.
import { sql } from 'kysely';
import { relocate } from './actions.ts';
import type { MailContext } from './context.ts';
import { SNOOZED_FOLDER } from './lists.ts';
import { adjustCounts, folderRow, LIVE_SNOOZE, type OwnedMessage, ownedMessages, refOf } from './store.ts';

const MAX_SNOOZE_MS = 30 * 24 * 3600 * 1000;

/** The `until` of a snooze, or the 400 message. */
export function parseSnoozeUntil(until: string | undefined, now = Date.now()): Date | string {
  if (!until) return 'until is required';
  const t = Date.parse(until);
  if (Number.isNaN(t)) return 'until must be a valid ISO date';
  if (t <= now) return 'until must be in the future';
  if (t - now > MAX_SNOOZE_MS) return 'until must be within 30 days';
  return new Date(t);
}

export type SnoozeFail = { status: 400 | 404 | 500; error: string };

async function liveRecord(ctx: MailContext, userId: string, row: OwnedMessage) {
  if (!row.message_id) return undefined;
  return ctx.db
    .selectFrom('snoozed_messages')
    .selectAll()
    .where('user_id', '=', userId)
    .where('account_id', '=', row.account_id)
    .where('message_id_header', '=', row.message_id)
    .where('snoozed_folder', '=', row.folder)
    .executeTakeFirst();
}

/** The account's snooze folder: one named Snoozed at the top level or under INBOX; created when missing. */
async function snoozeFolder(ctx: MailContext, accountId: string): Promise<string> {
  const { rows } = await sql<{ path: string }>`
    SELECT path FROM folders WHERE account_id = ${accountId} AND lower(name) = 'snoozed'
      AND (path = name OR upper(path) = ('INBOX' || delimiter || upper(name)))
    ORDER BY (path = ${SNOOZED_FOLDER}) DESC LIMIT 1`.execute(ctx.db);
  if (rows[0]) return rows[0].path;
  const path = await ctx.ops.createFolder(accountId, SNOOZED_FOLDER);
  await sql`INSERT INTO folders (account_id, name, path) VALUES (${accountId}, ${SNOOZED_FOLDER}, ${path})
    ON CONFLICT (account_id, path) DO NOTHING`.execute(ctx.db);
  // Synced once while still empty, so its UIDVALIDITY is known before anything moves in. Otherwise the
  // folder's first background sync finds cached rows under an unknown UIDVALIDITY, voids them and fetches
  // them again under new ids, and an Unsnooze of the id the reader holds fails (G2 run 14). Best effort.
  try {
    await ctx.ops.syncFolder(accountId, path);
  } catch (err) {
    ctx.log.warn({ err }, 'snooze folder: first sync failed');
  }
  return path;
}

export type ChainNode = { message_id: string; in_reply_to: string | null; thread_references: string | null };

/**
 * The Message-IDs linked to `start` through Message-ID / In-Reply-To / References, `start` included: the
 * connected part of an undirected graph over `pool`. A `thread_id` also groups by subject, so identical
 * notifications share one; only header links make a conversation here.
 */
export function replyChain(pool: ChainNode[], start: string): Set<string> {
  const links = new Map<string, Set<string>>();
  const node = (id: string) => {
    let set = links.get(id);
    if (!set) {
      set = new Set();
      links.set(id, set);
    }
    return set;
  };
  node(start);
  for (const r of pool) node(r.message_id);
  for (const r of pool) {
    const refs: string[] = [...((r.thread_references ?? '').match(/<[^>]+>/g) ?? [])];
    if (r.in_reply_to) refs.push(r.in_reply_to);
    for (const ref of refs) {
      if (ref === r.message_id || !links.has(ref)) continue;
      node(r.message_id).add(ref);
      node(ref).add(r.message_id);
    }
  }
  const seen = new Set([start]);
  const queue = [start];
  for (let cur = queue.shift(); cur !== undefined; cur = queue.shift()) {
    for (const next of links.get(cur) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/** The Message-IDs of `row`'s reply chain, over its thread in every folder (the links often sit in Sent). */
async function chainIds(ctx: MailContext, row: OwnedMessage): Promise<Set<string>> {
  const start = row.message_id as string;
  const { rows: [thread] = [] } = await sql<{ thread_id: string | null }>`
    SELECT thread_id FROM messages WHERE id = ${row.id}`.execute(ctx.db);
  if (!thread?.thread_id) return new Set([start]);
  const { rows: pool } = await sql<ChainNode>`
    SELECT message_id, in_reply_to, thread_references FROM messages
    WHERE account_id = ${row.account_id} AND thread_id = ${thread.thread_id} AND message_id IS NOT NULL`.execute(
    ctx.db,
  );
  return replyChain(pool, start);
}

/** The reply chain snoozed together: its members in `row`'s folder, not already snoozed, `row` first. */
async function chain(ctx: MailContext, userId: string, row: OwnedMessage): Promise<OwnedMessage[]> {
  const ids = [...(await chainIds(ctx, row))].filter((id) => id !== row.message_id);
  if (ids.length === 0) return [row];
  const { rows } = await sql<{ id: string }>`
    SELECT DISTINCT ON (m.message_id) m.id FROM messages m
    WHERE m.account_id = ${row.account_id} AND m.folder = ${row.folder} AND m.is_deleted = false
      AND m.message_id = ANY(${ids}::text[])
      AND NOT EXISTS (SELECT 1 FROM snoozed_messages sm WHERE sm.account_id = m.account_id
        AND sm.message_id_header = m.message_id AND ${LIVE_SNOOZE})
    ORDER BY m.message_id, m.date`.execute(ctx.db);
  const others = await ownedMessages(
    ctx.db,
    userId,
    rows.map((r) => r.id),
  );
  return [row, ...others];
}

export async function snooze(
  ctx: MailContext,
  userId: string,
  id: string,
  until: Date,
): Promise<SnoozeFail | null> {
  const [row] = (await ownedMessages(ctx.db, userId, [id])).filter((r) => !r.is_deleted);
  if (!row) return { status: 404, error: 'Message not found' };
  if (!row.message_id) return { status: 400, error: 'Message has no Message-ID header — cannot snooze' };
  if (await liveRecord(ctx, userId, row)) return { status: 400, error: 'Message is already snoozed' };
  let dest: string;
  try {
    dest = await snoozeFolder(ctx, row.account_id);
  } catch (err) {
    ctx.log.warn({ err }, 'snooze folder unavailable');
    return { status: 500, error: 'Failed to move message to Snoozed folder' };
  }
  if (row.folder === dest) return { status: 400, error: 'Message is already in Snoozed folder' };
  const group = await chain(ctx, userId, row);
  for (const m of group) {
    const messageId = m.message_id as string;
    await ctx.db
      .deleteFrom('snoozed_messages')
      .where('account_id', '=', m.account_id)
      .where('message_id_header', '=', messageId)
      .execute();
    const record = await ctx.db
      .insertInto('snoozed_messages')
      .values({
        user_id: userId,
        account_id: m.account_id,
        message_id_header: messageId,
        original_folder: m.folder,
        snoozed_folder: dest,
        snooze_until: until,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const done = await ctx.ops.guarded([refOf(m)], async () => {
      const [first] = (await ctx.ops.move([refOf(m)], dest)).moved;
      if (!first) return null;
      await relocate(ctx, m, dest, first.newUid, true);
      await adjustCounts(ctx.db, m.account_id, m.folder, -1, m.is_read ? 0 : -1);
      if (first.newUid !== null) await adjustCounts(ctx.db, m.account_id, dest, 1, m.is_read ? 0 : 1);
      return first;
    });
    if (!done) {
      await ctx.db.deleteFrom('snoozed_messages').where('id', '=', record.id).execute();
      if (m === row) return { status: 500, error: 'Failed to move message to Snoozed folder' };
    }
  }
  return null;
}

/** The live records snoozed together with this message: same folder, same wake time, same reply chain. */
async function together(ctx: MailContext, userId: string, row: OwnedMessage, until: Date) {
  const ids = [...(await chainIds(ctx, row))];
  const { rows } = await sql<{ id: string; message_id_header: string; original_folder: string }>`
    SELECT sm.id, sm.message_id_header, sm.original_folder FROM snoozed_messages sm
    WHERE sm.user_id = ${userId} AND sm.account_id = ${row.account_id} AND sm.snoozed_folder = ${row.folder}
      AND sm.snooze_until = ${until} AND sm.message_id_header = ANY(${ids}::text[]) AND ${LIVE_SNOOZE}`.execute(
    ctx.db,
  );
  return rows;
}

export async function changeSnooze(
  ctx: MailContext,
  userId: string,
  id: string,
  until: Date,
): Promise<SnoozeFail | { until: string }> {
  const [row] = (await ownedMessages(ctx.db, userId, [id])).filter((r) => !r.is_deleted);
  if (!row) return { status: 404, error: 'Message not found' };
  const record = await liveRecord(ctx, userId, row);
  if (!record) return { status: 404, error: 'Message is not snoozed' };
  const group = await together(ctx, userId, row, record.snooze_until);
  const ids = [...new Set([record.id, ...group.map((g) => g.id)])];
  await ctx.db.updateTable('snoozed_messages').set({ snooze_until: until }).where('id', 'in', ids).execute();
  ctx.notify(userId, { type: 'folder_updated', accountId: row.account_id, folder: row.folder });
  return { until: until.toISOString() };
}

/** What a wake-up needs from the mail context (the routes' one, or the snooze waker's). */
export type WakeContext = Pick<MailContext, 'db' | 'ops' | 'log' | 'runtime'>;

/**
 * Brings one snoozed message back to the folder it was snoozed from: that folder gone or `\Noselect`,
 * to INBOX. Moved (I3, I4), the row is repointed (or dropped and the destination synced when the server
 * named no UID), the record deleted and the counts adjusted. With `markUnread` (its own wake-up, not a
 * reader's Unsnooze) it comes back unread: in the database first, then `\Seen` removed on the server.
 * Answers whether the message moved; a refused or failed move leaves the record as it was.
 */
export async function wakeSnoozed(
  ctx: WakeContext,
  userId: string,
  rec: { id: string; original_folder: string },
  msg: OwnedMessage,
  { markUnread }: { markUnread: boolean },
): Promise<boolean> {
  const original = await folderRow(ctx.db, msg.account_id, rec.original_folder);
  const dest = original && !original.no_select ? original.path : 'INBOX';
  return ctx.ops.guarded([refOf(msg)], async () => {
    const report = await ctx.ops.move([refOf(msg)], dest);
    const [done] = report.moved;
    if (!done) return false;
    const kept = await relocate(ctx, msg, dest, done.newUid, true);
    if (markUnread) {
      if (kept) await markUnreadOnWake(ctx, userId, kept);
      else
        ctx.runtime.background(ctx.log, 'snooze wake-up unread', () =>
          unreadAfterSync(ctx, userId, msg, dest),
        );
    }
    await ctx.db.deleteFrom('snoozed_messages').where('id', '=', rec.id).execute();
    await adjustCounts(ctx.db, msg.account_id, msg.folder, -1, msg.is_read ? 0 : -1);
    if (done.newUid !== null) {
      await adjustCounts(ctx.db, msg.account_id, dest, 1, markUnread || !msg.is_read ? 1 : 0);
    }
    return true;
  });
}

/** Unread in the database first (a sync reading `\Seen` meanwhile cannot leave it read), then on the server. */
async function markUnreadOnWake(ctx: WakeContext, userId: string, id: string): Promise<void> {
  await ctx.db
    .updateTable('messages')
    .set({ is_read: false, read_changed_at: sql`now()` })
    .where('id', '=', id)
    .execute();
  const [row] = await ownedMessages(ctx.db, userId, [id]);
  if (!row) return;
  const report = await ctx.ops.setFlag([refOf(row)], 'seen', false);
  if (report.failed.length > 0) {
    ctx.log.warn(
      { folder: row.folder },
      'snooze wake-up: \\Seen not removed on the server; the next sync re-checks it',
    );
  }
}

/**
 * The move named no UID: the row was dropped and the destination is synced. Once that sync filed the
 * message, it is marked unread, only when exactly one message of the folder carries its Message-ID.
 */
async function unreadAfterSync(
  ctx: WakeContext,
  userId: string,
  msg: OwnedMessage,
  dest: string,
): Promise<void> {
  await ctx.ops.syncFolder(msg.account_id, dest);
  const rows = await ctx.db
    .selectFrom('messages')
    .select('id')
    .where('account_id', '=', msg.account_id)
    .where('folder', '=', dest)
    .where('message_id', '=', msg.message_id as string)
    .where('is_deleted', '=', false)
    .execute();
  const [only] = rows;
  if (only && rows.length === 1) await markUnreadOnWake(ctx, userId, only.id);
  else ctx.log.warn({ folder: dest, found: rows.length }, 'snooze wake-up: message not marked unread');
}

export async function unsnooze(
  ctx: MailContext,
  userId: string,
  id: string,
): Promise<SnoozeFail | { restored: number }> {
  const [row] = (await ownedMessages(ctx.db, userId, [id])).filter((r) => !r.is_deleted);
  if (!row) return { status: 404, error: 'Message not found' };
  const record = await liveRecord(ctx, userId, row);
  if (!record) return { status: 404, error: 'Message is not snoozed' };
  const group = await together(ctx, userId, row, record.snooze_until);
  const records = group.some((g) => g.id === record.id) ? group : [record, ...group];
  let restored = 0;
  for (const rec of records) {
    const m = await ctx.db
      .selectFrom('messages')
      .select('id')
      .where('account_id', '=', row.account_id)
      .where('message_id', '=', rec.message_id_header)
      .where('folder', '=', row.folder)
      .executeTakeFirst();
    const [msg] = m ? await ownedMessages(ctx.db, userId, [m.id]) : [];
    if (!msg) continue;
    if (await wakeSnoozed(ctx, userId, rec, msg, { markUnread: false })) restored++;
  }
  if (restored === 0) return { status: 500, error: 'Failed to bring the message back' };
  ctx.notify(userId, { type: 'snooze_wakeup', accountId: row.account_id });
  return { restored };
}
