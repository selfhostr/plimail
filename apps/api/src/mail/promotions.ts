// The Promotions folder of each account (specs/api/promotions.md): turning it on and off, what it would file, the mail of
// the last 30 days, and every way back to the inbox. New mail is filed by the engine (packages/imap/src/promotions). All
// of these only move mail, with the same checked moves as the person's own; nothing here deletes any.
import {
  claimMoves,
  type PromotionCandidate,
  type PromotionMode,
  type PromotionsAccount,
  promotionCandidates,
  promotionsAccount,
  rememberFolder,
  rememberReturned,
  type SenderPlace,
  settleMoves,
} from '@plimail/imap';
import { sql } from 'kysely';
import { moveOwned } from './actions.ts';
import type { MailContext } from './context.ts';
import { createFolder } from './folders.ts';
import { senderAddress, setSenderPlace } from './promotionsLearn.ts';
import { imapReadOnly } from './snoozeWaker.ts';
import { enabledAccounts, ownedAccount, ownedMessage, ownedMessages, unifiedIds } from './store.ts';

export const RECENT_DAYS = 30;
/** Mails one request files or puts back: the caller asks again while some are left. */
export const BATCH = 200;
/** Mails a preview names; its count is of all of them. */
export const PREVIEW = 100;
const FOLDER_NAME = 'Promotions';
/** A folder (alias `f`) of that name at the top of the account, under INBOX on some servers. */
const NAMED = sql`(lower(f.name) = lower(${FOLDER_NAME}) AND f.no_select IS NOT TRUE AND f.special_use IS NULL
  AND (f.path = f.name OR upper(f.path) = ('INBOX' || f.delimiter || upper(f.name))))`;

export type Refusal = {
  status: 404 | 409 | 502;
  error: string;
  code?: 'gmail' | 'jmap' | 'read_only' | 'no_move' | 'off' | 'no_folder' | 'not_filed' | 'unreachable';
};

const NOT_FOUND: Refusal = { status: 404, error: 'Account not found' };
const UNREACHABLE: Refusal = {
  status: 502,
  code: 'unreachable',
  error: 'The mail server did not answer. Nothing was changed.',
};
const UNAVAILABLE = {
  gmail: 'Gmail already sorts promotions into its own tab',
  jmap: 'This account is read-only',
  read_only: 'This server is in read-only mode',
} as const;

const readOnly = () => imapReadOnly(process.env);

async function settingOf(ctx: MailContext, userId: string, accountId: string) {
  if (!(await ownedAccount(ctx.db, userId, accountId))) return null;
  return promotionsAccount(ctx.db, accountId, readOnly());
}

export type PromotionsAccountState = {
  accountId: string;
  mode: PromotionMode;
  available: boolean;
  reason: PromotionsAccount['unavailable'];
  folder: string | null;
  folderMissing: boolean;
  unread: number;
  total: number;
  filed: number;
  trial: number;
};

/**
 * The folder advertising is in while Plimail does not sort the account: the one it filed in before, or one the mail
 * provider fills itself. Null when there is none, or it is left out of the sync.
 */
async function unsortedFolder(ctx: MailContext, accountId: string): Promise<string | null> {
  const { rows } = await sql<{ path: string }>`
    SELECT f.path FROM folders f LEFT JOIN account_promotions own ON own.account_id = f.account_id
    WHERE f.account_id = ${accountId} AND f.no_select IS NOT TRUE AND (f.path = own.folder OR ${NAMED})
      AND NOT EXISTS (SELECT 1 FROM folder_sync_exclusions x WHERE x.account_id = f.account_id AND x.path = f.path)
    ORDER BY (f.path IS NOT DISTINCT FROM own.folder) DESC, f.path LIMIT 1`.execute(ctx.db);
  return rows[0]?.path ?? null;
}

async function stateOf(ctx: MailContext, s: PromotionsAccount): Promise<PromotionsAccountState> {
  const folder = s.mode === 'on' ? s.folder : ((await unsortedFolder(ctx, s.accountId)) ?? s.folder);
  const { rows } = await sql<{ unread: number; total: number; filed: number; trial: number }>`
    SELECT coalesce((SELECT f.unread_count FROM folders f WHERE f.account_id = ${s.accountId} AND f.path = ${folder}), 0)::int AS unread,
      coalesce((SELECT f.total_count FROM folders f WHERE f.account_id = ${s.accountId} AND f.path = ${folder}), 0)::int AS total,
      (SELECT count(*) FROM promotion_moves p JOIN messages m ON m.account_id = p.account_id AND m.message_id = p.message_id
        WHERE p.account_id = ${s.accountId} AND ${FILED_HERE} AND m.folder = ${s.folder} AND m.is_deleted = false)::int AS filed,
      (SELECT count(*) FROM promotion_moves p JOIN messages m ON m.account_id = p.account_id AND m.message_id = p.message_id
        WHERE p.account_id = ${s.accountId} AND ${NOTED})::int AS trial`.execute(ctx.db);
  const n = rows[0] ?? { unread: 0, total: 0, filed: 0, trial: 0 };
  return {
    accountId: s.accountId,
    mode: s.mode,
    available: s.unavailable === null,
    reason: s.unavailable,
    folder,
    folderMissing: s.mode === 'on' && !s.folderReady,
    unread: Math.max(0, n.unread),
    total: Math.max(0, n.total),
    filed: n.filed,
    trial: n.trial,
  };
}

/** What trial mode noted (`p`, its mail `m`), less the senders the person kept in the inbox since. */
const NOTED = sql`p.state = 'trial' AND m.folder = 'INBOX' AND m.is_deleted = false AND NOT EXISTS (
  SELECT 1 FROM promotion_senders s JOIN email_accounts a ON a.user_id = s.user_id
  WHERE a.id = p.account_id AND s.address = lower(trim(m.from_email)) AND s.place = 'inbox')`;

/** The lines (alias `p`) of mail Plimail filed, not the person: the only mail put back in the inbox. */
const FILED_HERE = sql`(p.by_person = false AND p.state NOT IN ('trial', 'kept'))`;

export async function promotionsState(ctx: MailContext, userId: string) {
  const enabled = await enabledAccounts(ctx.db, userId);
  const accounts: PromotionsAccountState[] = [];
  for (const { id } of enabled) {
    const s = await promotionsAccount(ctx.db, id, readOnly());
    if (s) accounts.push(await stateOf(ctx, s));
  }
  const together = new Set(unifiedIds(enabled));
  const shown = accounts.filter((a) => a.mode === 'on' && a.folder !== null && together.has(a.accountId));
  return {
    accounts,
    unread: shown.reduce((n, a) => n + a.unread, 0),
    total: shown.reduce((n, a) => n + a.total, 0),
  };
}

/** The folder of that name at the top of the account, else a new one. Throws when the server refuses. */
async function folderFor(ctx: MailContext, s: PromotionsAccount): Promise<string> {
  if (s.folder && s.folderReady) return s.folder;
  const { rows } = await sql<{ path: string }>`
    SELECT f.path FROM folders f WHERE f.account_id = ${s.accountId} AND ${NAMED}
    ORDER BY (f.path = ${s.folder ?? ''}) DESC, f.path LIMIT 1`.execute(ctx.db);
  const path = rows[0]?.path ?? (await createFolder(ctx, s.accountId, FOLDER_NAME, null));
  // A folder left out of the sync would hide what is filed in it.
  const back = await sql`DELETE FROM folder_sync_exclusions
    WHERE account_id = ${s.accountId} AND path = ${path}`.execute(ctx.db);
  if (Number(back.numAffectedRows ?? 0) > 0) await ctx.ops.reloadSyncSelection(s.accountId);
  return path;
}

export async function setPromotionsMode(
  ctx: MailContext,
  userId: string,
  accountId: string,
  mode: PromotionMode,
): Promise<{ account: PromotionsAccountState } | Refusal> {
  const before = await settingOf(ctx, userId, accountId);
  if (!before) return NOT_FOUND;
  let folder = before.folder;
  if (mode !== 'off') {
    if (before.unavailable)
      return { status: 409, code: before.unavailable, error: UNAVAILABLE[before.unavailable] };
    try {
      if (!(await ctx.ops.promotionEvidence(accountId, [])).canMove)
        return {
          status: 409,
          code: 'no_move',
          error: 'This mail server cannot move mail safely by itself',
        };
      if (mode === 'on') folder = await folderFor(ctx, before);
    } catch (err) {
      ctx.log.warn({ err, accountId }, 'promotions: not turned on');
      return UNREACHABLE;
    }
  }
  await ctx.db.transaction().execute(async (trx) => {
    await sql`INSERT INTO account_promotions AS p (account_id, mode, folder, enabled_at)
      VALUES (${accountId}, ${mode}, ${folder}, now())
      ON CONFLICT (account_id) DO UPDATE SET mode = excluded.mode, folder = excluded.folder,
        enabled_at = CASE WHEN p.mode = excluded.mode THEN p.enabled_at ELSE now() END`.execute(trx);
    if (mode !== 'trial')
      await trx
        .deleteFrom('promotion_moves')
        .where('account_id', '=', accountId)
        .where('state', '=', 'trial')
        .execute();
  });
  if (mode === 'on' && folder) {
    const path = folder;
    await rememberFolder(ctx.db, accountId, path);
    ctx.notify(userId, { type: 'folders_synced', accountId });
    ctx.runtime.background(ctx.log, 'promotions folder sync', () => ctx.ops.syncFolder(accountId, path));
  }
  const after = await promotionsAccount(ctx.db, accountId, readOnly());
  return after ? { account: await stateOf(ctx, after) } : NOT_FOUND;
}

const recentSince = () => new Date(Date.now() - RECENT_DAYS * 86_400_000);

const previewOf = (c: PromotionCandidate) => ({
  id: c.id,
  subject: c.subject,
  from_name: c.fromName,
  from_email: c.fromEmail,
  date: c.date.toISOString(),
  reason: c.reason,
});

/** The inbox mail of the last 30 days that would be filed; nothing moves. Works before the folder is turned on. */
export async function recentPromotions(ctx: MailContext, userId: string, accountId: string) {
  const s = await settingOf(ctx, userId, accountId);
  if (!s) return NOT_FOUND;
  if (s.unavailable) return { days: RECENT_DAYS, count: 0, messages: [] };
  const { candidates } = await promotionCandidates(ctx.db, s, { since: recentSince() });
  const newest = [...candidates].sort((a, b) => b.date.getTime() - a.date.getTime());
  return { days: RECENT_DAYS, count: candidates.length, messages: newest.slice(0, PREVIEW).map(previewOf) };
}

/** What trial mode noted since it is on, newest first; the mail is still in the inbox. */
export async function trialPromotions(ctx: MailContext, userId: string, accountId: string) {
  const s = await settingOf(ctx, userId, accountId);
  if (!s) return NOT_FOUND;
  const { rows } = await sql<{
    id: string;
    subject: string | null;
    from_name: string | null;
    from_email: string | null;
    date: Date | null;
    n: number;
  }>`SELECT m.id, m.subject, m.from_name, m.from_email, m.date, count(*) OVER ()::int AS n
    FROM promotion_moves p JOIN messages m ON m.account_id = p.account_id AND m.message_id = p.message_id
    WHERE p.account_id = ${accountId} AND ${NOTED}
    ORDER BY m.date DESC NULLS LAST, m.id LIMIT ${PREVIEW}`.execute(ctx.db);
  return {
    since: s.mode === 'trial' && s.enabledAt ? s.enabledAt.toISOString() : null,
    count: rows[0]?.n ?? 0,
    messages: rows.map((r) => ({
      id: r.id,
      subject: r.subject ?? '',
      from_name: r.from_name ?? '',
      from_email: r.from_email ?? '',
      date: r.date ? new Date(r.date).toISOString() : null,
    })),
  };
}

/** Files the promotions of the last 30 days, `BATCH` at most. */
export async function fileRecent(ctx: MailContext, userId: string, accountId: string) {
  const s = await settingOf(ctx, userId, accountId);
  if (!s) return NOT_FOUND;
  if (s.unavailable) return { status: 409, code: s.unavailable, error: UNAVAILABLE[s.unavailable] } as const;
  if (s.mode !== 'on')
    return { status: 409, code: 'off', error: 'Promotions are off for this account' } as const;
  if (!s.folder || !s.folderReady)
    return {
      status: 409,
      code: 'no_folder',
      error: 'The Promotions folder is gone. Turn it on again.',
    } as const;
  const { candidates } = await promotionCandidates(ctx.db, s, { since: recentSince() });
  const batch = candidates.slice(0, BATCH);
  if (batch.length === 0) return { moved: 0, kept: 0, remaining: 0 };
  let fit: Set<number>;
  try {
    const evidence = await ctx.ops.promotionEvidence(accountId, batch);
    if (!evidence.canMove)
      return {
        status: 409,
        code: 'no_move',
        error: 'This mail server cannot move mail safely by itself',
      } as const;
    fit = evidence.fit;
  } catch (err) {
    ctx.log.warn({ err, accountId }, 'promotions: recent mail not filed');
    return UNREACHABLE;
  }
  const claimed = await claimMoves(
    ctx.db,
    accountId,
    batch.map((c) => c.messageId),
    true,
  );
  const mine = batch.filter((c) => claimed.has(c.messageId));
  const ids = (list: readonly { messageId: string }[]) => list.map((c) => c.messageId);
  // Looked at closely and not a promotion after all: it stays, and is not counted again.
  const kept = mine.filter((c) => !fit.has(c.uid));
  await settleMoves(ctx.db, accountId, ids(kept), 'kept');
  const going = mine.filter((c) => fit.has(c.uid));
  const rows = (
    await ownedMessages(
      ctx.db,
      userId,
      going.map((c) => c.id),
    )
  ).filter((r) => !r.is_deleted && r.folder === 'INBOX');
  const moved = new Set((await moveOwned(ctx, userId, rows, s.folder, false)).map((m) => m.row.id));
  await settleMoves(ctx.db, accountId, ids(going.filter((c) => moved.has(c.id))), 'moved');
  await settleMoves(ctx.db, accountId, ids(going.filter((c) => !moved.has(c.id))), 'failed');
  return {
    moved: moved.size,
    kept: kept.length,
    remaining: Math.max(0, candidates.length - moved.size - kept.length),
  };
}

/** Puts what Plimail filed, and is still in the folder, back in the inbox, `BATCH` at most. On or off. */
export async function putBack(ctx: MailContext, userId: string, accountId: string) {
  const s = await settingOf(ctx, userId, accountId);
  if (!s) return NOT_FOUND;
  if (s.unavailable) return { status: 409, code: s.unavailable, error: UNAVAILABLE[s.unavailable] } as const;
  if (!s.folder) return { moved: 0, failed: 0, remaining: 0 };
  const { rows } = await sql<{ id: string; message_id: string; n: number }>`
    SELECT m.id, m.message_id, count(*) OVER ()::int AS n
    FROM promotion_moves p JOIN messages m ON m.account_id = p.account_id AND m.message_id = p.message_id
    WHERE p.account_id = ${accountId} AND ${FILED_HERE} AND m.folder = ${s.folder} AND m.is_deleted = false
    ORDER BY (p.state = 'returned'), m.date DESC NULLS LAST, m.id LIMIT ${BATCH}`.execute(ctx.db);
  if (rows.length === 0) return { moved: 0, failed: 0, remaining: 0 };
  // First: a mail back in the inbox is read by a sync at once, and must not be filed again.
  await rememberReturned(
    ctx.db,
    accountId,
    rows.map((r) => r.message_id),
  );
  const owned = await ownedMessages(
    ctx.db,
    userId,
    rows.map((r) => r.id),
  );
  const moved = (
    await moveOwned(
      ctx,
      userId,
      owned.filter((r) => !r.is_deleted && r.folder === s.folder),
      'INBOX',
      false,
    )
  ).length;
  return { moved, failed: rows.length - moved, remaining: Math.max(0, (rows[0]?.n ?? 0) - moved) };
}

export type CorrectionResult = {
  /** Null when the server did not name the new place: the inbox sync brings the mail under a new id. */
  id: string | null;
  folder: string;
  moved: boolean;
  sender: { address: string; place: SenderPlace | null } | null;
};

/**
 * « Ce n'est pas une promotion »: back to the inbox. The sender stays there when Plimail sorts; else there is nothing to
 * promise about its next mails, the mail provider sorts them.
 */
export async function notPromotion(
  ctx: MailContext,
  userId: string,
  id: string,
): Promise<CorrectionResult | Refusal> {
  const row = await ownedMessage(ctx.db, userId, id);
  if (!row) return { status: 404, error: 'Message not found' };
  const s = await promotionsAccount(ctx.db, row.account_id, readOnly());
  const here = s?.folder === row.folder || (await unsortedFolder(ctx, row.account_id)) === row.folder;
  if (!here && row.folder !== 'INBOX')
    return { status: 409, code: 'not_filed', error: 'This message is not in the Promotions folder' };
  let newId: string | null = row.id;
  if (here) {
    if (row.message_id) await rememberReturned(ctx.db, row.account_id, [row.message_id]);
    const [done] = await moveOwned(ctx, userId, [row], 'INBOX', true);
    if (!done) return UNREACHABLE;
    if (done.newUid === null) newId = null;
  }
  // In the inbox (trial mode), only the sender is kept.
  const address = !here || s?.mode === 'on' ? senderAddress(row) : null;
  if (address) await setSenderPlace(ctx.db, userId, [address], 'inbox');
  return { id: newId, folder: 'INBOX', moved: here, sender: address ? { address, place: 'inbox' } : null };
}

/** « Annuler » after `notPromotion`: the sender as before and, with `refile`, the mail back in the folder. */
export async function undoNotPromotion(
  ctx: MailContext,
  userId: string,
  id: string,
  refile: boolean,
): Promise<CorrectionResult | Refusal> {
  const row = await ownedMessage(ctx.db, userId, id);
  if (!row) return { status: 404, error: 'Message not found' };
  const s = await promotionsAccount(ctx.db, row.account_id, readOnly());
  // A mail moved back to its folder while Plimail does not sort never changed anything about its sender.
  const address = !refile || s?.mode === 'on' ? senderAddress(row) : null;
  let place: SenderPlace | null = null;
  if (address) {
    place = await ctx.db.transaction().execute(async (trx) => {
      const was = await trx
        .selectFrom('promotion_senders')
        .select(['place', 'previous_place'])
        .where('user_id', '=', userId)
        .where('address', '=', address)
        .forUpdate()
        .executeTakeFirst();
      if (was?.place !== 'inbox') return (was?.place ?? null) as SenderPlace | null;
      const one = trx
        .updateTable('promotion_senders')
        .where('user_id', '=', userId)
        .where('address', '=', address);
      if (was.previous_place) {
        await one.set({ place: was.previous_place, previous_place: null, updated_at: sql`now()` }).execute();
        return was.previous_place as SenderPlace;
      }
      await trx
        .deleteFrom('promotion_senders')
        .where('user_id', '=', userId)
        .where('address', '=', address)
        .execute();
      return null;
    });
  }
  const sender = address ? { address, place } : null;
  let folder: string | null = null;
  if (refile && row.folder === 'INBOX') {
    if (s?.mode === 'on') folder = s.folderReady ? s.folder : null;
    else folder = await unsortedFolder(ctx, row.account_id);
  }
  if (!folder) return { id: row.id, folder: row.folder, moved: false, sender };
  const [done] = await moveOwned(ctx, userId, [row], folder, true);
  if (!done) return UNREACHABLE;
  // Filed again as it was; the line keeps saying whether Plimail or the person had put it there.
  if (row.message_id)
    await ctx.db
      .updateTable('promotion_moves')
      .set({ state: 'moved', returned_at: null })
      .where('account_id', '=', row.account_id)
      .where('message_id', '=', row.message_id)
      .execute();
  return { id: done.newUid === null ? null : row.id, folder, moved: true, sender };
}

export async function promotionSenders(ctx: MailContext, userId: string) {
  const rows = await ctx.db
    .selectFrom('promotion_senders')
    .select(['address', 'place', 'updated_at'])
    .where('user_id', '=', userId)
    .orderBy('updated_at', 'desc')
    .orderBy('address')
    .limit(5000)
    .execute();
  return rows.map((r) => ({
    address: r.address,
    place: r.place as SenderPlace,
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

/** The sender is judged like any other again. */
export async function forgetSender(ctx: MailContext, userId: string, address: string): Promise<boolean> {
  const gone = await ctx.db
    .deleteFrom('promotion_senders')
    .where('user_id', '=', userId)
    .where('address', '=', address.trim().toLowerCase())
    .executeTakeFirst();
  return Number(gone.numDeletedRows) > 0;
}
