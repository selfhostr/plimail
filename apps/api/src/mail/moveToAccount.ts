// Moving messages to a folder of another account of the user (specs/api/mail-actions.md#mailbulkmovetoaccount).
// IMAP has no move between servers: each message is read from its source, APPENDed to the destination, the copy
// is read back there, and only then is the source removed. An expunge is permanent, so every doubt keeps the
// source: the message may then be in both accounts, which is reported, never lost.
import type { Flag, MessageRef } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { relocate } from './actions.ts';
import type { MailContext } from './context.ts';
import { notePersonalMove } from './promotionsLearn.ts';
import {
  CountDeltas,
  folderRow,
  mappingsOf,
  type OwnedMessage,
  ownedAccount,
  ownedMessages,
  refOf,
  rolePaths,
} from './store.ts';

export type MoveToAccountFailReason =
  | 'not_found'
  | 'busy'
  | 'same_account'
  | 'no_message_id'
  | 'changed'
  | 'fetch_failed'
  | 'append_failed'
  | 'not_verified'
  | 'source_kept';

export type MoveToAccountResult = {
  moved: string[];
  failed: Array<{ id: string; reason: MoveToAccountFailReason }>;
};

export type MoveToAccountAnswer = MoveToAccountResult | { status: 400 | 404; error: string };

/** Flags an APPEND carries over. Keywords stay behind: a folder without `\*` in PERMANENTFLAGS may refuse them. */
const CARRIED_FLAGS: readonly Flag[] = ['\\Answered', '\\Draft'];

/** What a row says that the APPEND keeps: its INTERNALDATE (`date`) and the flags the sync stored. */
type Extra = { date: Date | null; flags: unknown };

/**
 * `\Seen` and `\Flagged` from the row, which is the user's truth while a flag push is pending (I8); `\Answered` and
 * `\Draft` from the server flags the sync stored.
 */
export function transferFlags(row: Pick<OwnedMessage, 'is_read' | 'is_starred'>, stored: unknown): Flag[] {
  const flags: Flag[] = [];
  if (row.is_read) flags.push('\\Seen');
  if (row.is_starred) flags.push('\\Flagged');
  const known = Array.isArray(stored) ? stored.filter((f): f is string => typeof f === 'string') : [];
  for (const f of CARRIED_FLAGS) if (known.some((k) => k.toLowerCase() === f.toLowerCase())) flags.push(f);
  return flags;
}

async function extras(db: Database, ids: string[]): Promise<Map<string, Extra>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .selectFrom('messages')
    .select(['id', 'date', 'flags'])
    .where('id', 'in', ids)
    .execute();
  return new Map(rows.map((r) => [r.id, { date: r.date ? new Date(r.date) : null, flags: r.flags }]));
}

/** How the source account gets rid of a message whose copy is confirmed elsewhere. */
type SourcePlan = { exact: true } | { exact: false; trash: string | null; trashPaths: Set<string> };

async function sourcePlan(ctx: MailContext, userId: string, accountId: string): Promise<SourcePlan> {
  if (await ctx.ops.supportsUidExpunge(accountId)) return { exact: true };
  const account = await ownedAccount(ctx.db, userId, accountId);
  const trashPaths = await rolePaths(ctx.db, accountId, mappingsOf(account?.folder_mappings), 'trash');
  const [trash] = trashPaths;
  return { exact: false, trash: trash ?? null, trashPaths };
}

type Outcome =
  | { kind: 'moved'; trashed: boolean; resync?: boolean }
  | { kind: 'failed'; reason: MoveToAccountFailReason; resync?: boolean };

const isMismatch = (err: unknown) => {
  const name = (err as { name?: unknown } | null)?.name;
  return name === 'MessageMismatchError' || name === 'NotFoundError';
};

/**
 * One message, in this order and never another: read the source (identity checked), APPEND, read the copy back,
 * remove the source (identity checked again), update the source row. A step that fails stops there.
 */
async function moveOne(
  ctx: MailContext,
  row: OwnedMessage,
  extra: Extra | undefined,
  dest: { accountId: string; folder: string },
  plan: SourcePlan,
  counts: CountDeltas,
): Promise<Outcome> {
  const ref = refOf(row);
  let raw: Uint8Array;
  try {
    raw = await ctx.ops.fetchRaw(ref);
  } catch (err) {
    if (isMismatch(err)) return { kind: 'failed', reason: 'changed', resync: true };
    ctx.log.warn({ err, accountId: ref.accountId, folder: ref.folder }, 'move to account: source not read');
    return { kind: 'failed', reason: 'fetch_failed' };
  }

  let uid: number | null;
  try {
    uid = await ctx.ops.append(
      dest.accountId,
      dest.folder,
      raw,
      transferFlags(row, extra?.flags),
      extra?.date ?? undefined,
    );
  } catch (err) {
    ctx.log.warn({ err, accountId: dest.accountId, folder: dest.folder }, 'move to account: APPEND failed');
    return { kind: 'failed', reason: 'append_failed' };
  }

  const copy: MessageRef = {
    accountId: dest.accountId,
    folder: dest.folder,
    uid: uid ?? 0,
    messageId: row.message_id,
  };
  if (uid === null || !(await ctx.ops.holds(copy))) {
    ctx.log.warn(
      { accountId: dest.accountId, folder: dest.folder, uid },
      'move to account: the copy was not found at the destination, the source is kept',
    );
    return { kind: 'failed', reason: 'not_verified' };
  }

  if (plan.exact) {
    const removed = await ctx.ops.remove([ref]);
    if (removed.deleted.length !== 1) {
      ctx.log.warn(
        { accountId: ref.accountId, folder: ref.folder, refused: removed.refused.length },
        'move to account: the copy is confirmed but the source was not removed; the message is in both accounts',
      );
      return { kind: 'failed', reason: 'source_kept', resync: removed.refused.length > 0 };
    }
    return settled(
      ctx,
      row,
      async () => {
        await ctx.db.deleteFrom('messages').where('id', '=', row.id).execute();
        counts.add(row.account_id, row.folder, -1, row.is_read ? 0 : -1);
      },
      false,
    );
  }

  // No UIDPLUS: a plain EXPUNGE would take every `\Deleted` message of the folder. The source goes to Trash.
  if (!plan.trash || plan.trashPaths.has(row.folder)) return { kind: 'failed', reason: 'source_kept' };
  const report = await ctx.ops.move([ref], plan.trash);
  const [done] = report.moved;
  if (!done) return { kind: 'failed', reason: 'source_kept', resync: report.refused.length > 0 };
  const trash = plan.trash;
  return settled(
    ctx,
    row,
    async () => {
      await relocate(ctx, row, trash, done.newUid, false);
      counts.add(row.account_id, row.folder, -1, row.is_read ? 0 : -1);
      if (done.newUid !== null) counts.add(row.account_id, trash, 1, row.is_read ? 0 : 1);
    },
    true,
  );
}

/**
 * The server side is done: the row update follows. If it fails the move still happened (the answer must say so,
 * or the front would show the message again where it no longer is); the source folder's sync fixes the row.
 */
async function settled(
  ctx: MailContext,
  row: OwnedMessage,
  update: () => Promise<void>,
  trashed: boolean,
): Promise<Outcome> {
  try {
    await update();
    return { kind: 'moved', trashed };
  } catch (err) {
    ctx.log.error({ err, accountId: row.account_id, folder: row.folder }, 'move to account: row not updated');
    return { kind: 'moved', trashed, resync: true };
  }
}

/**
 * Moves the user's messages of other accounts to `folder` of `accountId`, one at a time. Every requested id ends
 * in exactly one list.
 */
export async function moveToAccount(
  ctx: MailContext,
  userId: string,
  ids: string[],
  accountId: string,
  folder: string,
): Promise<MoveToAccountAnswer> {
  const account = await ownedAccount(ctx.db, userId, accountId);
  if (!account || account.enabled === false) return { status: 404, error: 'Account not found' };
  const target = await folderRow(ctx.db, accountId, folder);
  if (!target || target.no_select) return { status: 400, error: 'Invalid destination folder' };

  const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
  const rows = (await ownedMessages(ctx.db, userId, unique)).filter((r) => !r.is_deleted);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const result: MoveToAccountResult = { moved: [], failed: [] };
  const todo: OwnedMessage[] = [];
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) result.failed.push({ id, reason: 'not_found' });
    else if (row.account_id === accountId) result.failed.push({ id, reason: 'same_account' });
    else if (!row.message_id?.trim()) result.failed.push({ id, reason: 'no_message_id' });
    else if (ctx.runtime.deleting.has(`${userId}:${id}`)) result.failed.push({ id, reason: 'busy' });
    else todo.push(row);
  }
  // One delete or move of a message at a time (INV-03): a second tab sending the same move gets `busy`.
  const keys = todo.map((r) => `${userId}:${r.id}`);
  for (const k of keys) ctx.runtime.deleting.add(k);
  const left = new Map<string, OwnedMessage>();
  const resync = new Map<string, OwnedMessage>();
  const counts = new CountDeltas();
  try {
    const plans = new Map<string, SourcePlan>();
    const more = await extras(
      ctx.db,
      todo.map((r) => r.id),
    );
    // The person wants them in that inbox: its Promotions folder does not take them.
    await notePersonalMove(ctx.db, userId, accountId, todo, folder === 'INBOX' ? folder : '');
    for (const row of todo) {
      let plan = plans.get(row.account_id);
      if (!plan) {
        plan = await sourcePlan(ctx, userId, row.account_id);
        plans.set(row.account_id, plan);
      }
      const p = plan;
      const outcome = await ctx.ops
        .guarded([refOf(row)], () => moveOne(ctx, row, more.get(row.id), { accountId, folder }, p, counts))
        .catch((err): Outcome => {
          // Every server step reports instead of throwing: this is a bug, and where it stopped is unknown.
          ctx.log.error({ err, accountId: row.account_id, folder: row.folder }, 'move to account failed');
          return { kind: 'failed', reason: 'source_kept', resync: true };
        });
      if (outcome.resync) resync.set(`${row.account_id}\u0000${row.folder}`, row);
      if (outcome.kind === 'moved') {
        result.moved.push(row.id);
        left.set(`${row.account_id}\u0000${row.folder}`, row);
        if (outcome.trashed && p.exact === false && p.trash)
          left.set(`${row.account_id}\u0000${p.trash}`, { ...row, folder: p.trash });
      } else {
        result.failed.push({ id: row.id, reason: outcome.reason });
      }
    }
  } finally {
    for (const k of keys) ctx.runtime.deleting.delete(k);
    await counts.flush(ctx.db);
  }
  for (const r of resync.values())
    ctx.runtime.background(ctx.log, 'folder sync', () => ctx.ops.syncFolder(r.account_id, r.folder));
  for (const r of left.values())
    ctx.notify(userId, { type: 'folder_updated', accountId: r.account_id, folder: r.folder });
  // The APPEND started the destination's sync; this tells the lists the folder changed.
  if (result.moved.length > 0 || result.failed.some((f) => f.reason === 'source_kept'))
    ctx.notify(userId, { type: 'folder_updated', accountId, folder });
  return result;
}
