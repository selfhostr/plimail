// Snooze (specs/api/mail-actions.md#mailsnooze, #mailchangesnooze, #mailunsnooze). A snooze record is
// written before the move, so a crash after the move never leaves mail in Snoozed with nothing to wake it.
import { sql } from 'kysely';
import { relocate } from './actions.ts';
import type { MailContext } from './context.ts';
import { SNOOZED_FOLDER } from './lists.ts';
import { adjustCounts, folderRow, type OwnedMessage, ownedMessages, refOf } from './store.ts';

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
  return path;
}

/** The reply chain snoozed together: same account, folder and thread, with a Message-ID, not snoozed. */
async function chain(ctx: MailContext, userId: string, row: OwnedMessage): Promise<OwnedMessage[]> {
  const { rows } = await sql<{ id: string }>`
    SELECT DISTINCT ON (m.message_id) m.id FROM messages m
    WHERE m.account_id = ${row.account_id} AND m.folder = ${row.folder} AND coalesce(m.is_deleted, false) = false
      AND m.message_id IS NOT NULL AND m.id <> ${row.id}
      AND m.thread_key = coalesce(${row.thread_id}::text, ${row.id}::text)
      AND m.message_id <> ${row.message_id}
      AND NOT EXISTS (SELECT 1 FROM snoozed_messages sm WHERE sm.account_id = m.account_id
        AND sm.message_id_header = m.message_id AND sm.snoozed_folder = m.folder)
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
    const report = await ctx.ops.move([refOf(m)], dest);
    const [done] = report.moved;
    if (!done) {
      await ctx.db.deleteFrom('snoozed_messages').where('id', '=', record.id).execute();
      if (m === row) return { status: 500, error: 'Failed to move message to Snoozed folder' };
      continue;
    }
    await relocate(ctx, m, dest, done.newUid, true);
    await adjustCounts(ctx.db, m.account_id, m.folder, -1, m.is_read ? 0 : -1);
    if (done.newUid !== null) await adjustCounts(ctx.db, m.account_id, dest, 1, m.is_read ? 0 : 1);
  }
  return null;
}

/** The live records snoozed together with this message: same folder, same wake time, same thread. */
async function together(ctx: MailContext, userId: string, row: OwnedMessage, until: Date) {
  const { rows } = await sql<{ id: string; message_id_header: string; original_folder: string }>`
    SELECT sm.id, sm.message_id_header, sm.original_folder FROM snoozed_messages sm
    WHERE sm.user_id = ${userId} AND sm.account_id = ${row.account_id} AND sm.snoozed_folder = ${row.folder}
      AND sm.snooze_until = ${until}
      AND EXISTS (SELECT 1 FROM messages m WHERE m.account_id = sm.account_id AND m.message_id = sm.message_id_header
        AND m.folder = sm.snoozed_folder AND coalesce(m.is_deleted, false) = false
        AND m.thread_key = coalesce(${row.thread_id}::text, ${row.id}::text))`.execute(ctx.db);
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
    const original = await folderRow(ctx.db, row.account_id, rec.original_folder);
    const dest = original && !original.no_select ? original.path : 'INBOX';
    const report = await ctx.ops.move([refOf(msg)], dest);
    const [done] = report.moved;
    if (!done) continue;
    await relocate(ctx, msg, dest, done.newUid, true);
    await ctx.db.deleteFrom('snoozed_messages').where('id', '=', rec.id).execute();
    await adjustCounts(ctx.db, msg.account_id, msg.folder, -1, msg.is_read ? 0 : -1);
    if (done.newUid !== null) await adjustCounts(ctx.db, msg.account_id, dest, 1, msg.is_read ? 0 : 1);
    restored++;
  }
  if (restored === 0) return { status: 500, error: 'Failed to bring the message back' };
  ctx.notify(userId, { type: 'snooze_wakeup', accountId: row.account_id });
  return { restored };
}
