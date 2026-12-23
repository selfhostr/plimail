// `messages.sender_verified` of the mail that was there before the column: the last 30 days, newest first, in small
// batches with a pause between them, reading only the header block again. A row nothing can be said about (the mail is
// gone from the server, or its headers name no server) is written false, so the backlog always drains. It runs
// through the snippet scheduler (same pacing, same back-off on a provider refusal).

import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { isProviderRefusal } from '../body/prefetch.ts';
import { rowFromHeaders } from '../sync/exec/rows.ts';
import { senderStats } from '../sync/exec/senderStats.ts';
import { judgeRows } from '../sync/exec/senderVerdict.ts';
import {
  SNIPPET_BATCH_SIZE,
  SNIPPET_MAX_BATCHES_PER_RUN,
  SNIPPET_MAX_CONSECUTIVE_ERRORS,
  SNIPPET_MIN_BATCH_DELAY_MS,
  SNIPPET_QUIET_WINDOW_MS,
  type SnippetDeps,
  type SnippetRunOptions,
  type SnippetRunResult,
} from './snippets.ts';

/** How far back the backfill looks. */
export const SENDER_BACKFILL_DAYS = 30;

const pending = sql<boolean>`sender_verified IS NULL AND (is_deleted IS NULL OR is_deleted = false)
  AND date > now() - make_interval(days => ${SENDER_BACKFILL_DAYS})`;

export async function hasSenderBacklog(db: Database, accountId: string): Promise<boolean> {
  const row = await db
    .selectFrom('messages')
    .select(sql`1`.as('one'))
    .where('account_id', '=', accountId)
    .where(pending)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

async function batch(deps: SnippetDeps, accountId: string, folder: string, uids: number[]): Promise<number> {
  const found = await deps.withClient(accountId, async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      return await client.fetchAll(
        uids.join(','),
        { uid: true, flags: true, envelope: true, internalDate: true, headers: true },
        { uid: true },
      );
    } finally {
      lock.release();
    }
  });
  const rows = found.flatMap((m) => {
    try {
      return [rowFromHeaders(m, false)];
    } catch {
      return [];
    }
  });
  return deps.db.transaction().execute(async (tx) => {
    const verdicts = await judgeRows(tx, accountId, folder, rows);
    let written = 0;
    // The mails the server no longer has, or whose headers it would not give, get false: nothing more can be said.
    const byUid = new Map(rows.map((r, i) => [r.uid, verdicts[i] ?? false]));
    for (const uid of uids) {
      const res = await tx
        .updateTable('messages')
        .set({ sender_verified: byUid.get(uid) ?? false })
        .where('account_id', '=', accountId)
        .where('folder', '=', folder)
        .where('uid', '=', String(uid))
        .where('sender_verified', 'is', null)
        .executeTakeFirst();
      written += Number(res.numUpdatedRows);
    }
    return written;
  });
}

/**
 * One run over the account's recent mail, INBOX first. Same contract as `indexSnippets`. At the end of a run that
 * judged something, the account's counts go to the log: why, and the server names the mails showed (no address, no
 * subject, no sender domain).
 */
export async function backfillSenders(
  deps: SnippetDeps,
  accountId: string,
  opts: SnippetRunOptions = {},
): Promise<SnippetRunResult> {
  try {
    return await run(deps, accountId, opts);
  } finally {
    const counts = senderStats.takeOne(accountId);
    if (counts) deps.log.info({ accountId, ...counts }, 'sender check, backfill pass');
  }
}

async function run(
  deps: SnippetDeps,
  accountId: string,
  opts: SnippetRunOptions = {},
): Promise<SnippetRunResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const refusal = deps.isRefusal ?? isProviderRefusal;
  const batchSize = opts.batchSize ?? SNIPPET_BATCH_SIZE;
  const maxBatches = opts.maxBatches ?? SNIPPET_MAX_BATCHES_PER_RUN;
  const delay = Math.max(opts.batchDelayMs ?? 0, SNIPPET_MIN_BATCH_DELAY_MS);
  const result: SnippetRunResult = { indexed: 0, attempted: 0, batches: 0, stopped: 'done' };

  const folders = await deps.db
    .selectFrom('messages')
    .select('folder')
    .where('account_id', '=', accountId)
    .where(pending)
    .groupBy('folder')
    .orderBy(sql`upper(folder) = 'INBOX'`, 'desc')
    .orderBy(sql`count(*)`, 'desc')
    .execute();

  let errors = 0;
  for (const { folder } of folders) {
    for (;;) {
      if (opts.signal?.aborted) return { ...result, stopped: 'aborted' };
      if (result.batches >= maxBatches) return { ...result, stopped: 'capped' };
      const rows = await deps.db
        .selectFrom('messages')
        .select('uid')
        .where('account_id', '=', accountId)
        .where('folder', '=', folder)
        .where(pending)
        .orderBy('date', (ob) => ob.desc().nullsLast())
        .limit(batchSize)
        .execute();
      if (rows.length === 0) break;
      const uids = rows.map((r) => Number(r.uid));
      if (result.batches > 0) {
        const quiet = SNIPPET_QUIET_WINDOW_MS - (now() - (deps.lastUserActivity?.() ?? 0));
        await sleep(delay + Math.max(0, quiet));
        if (opts.signal?.aborted) return { ...result, stopped: 'aborted' };
      }
      try {
        result.indexed += await batch(deps, accountId, folder, uids);
        result.attempted += uids.length;
        result.batches++;
        errors = 0;
      } catch (err) {
        if (refusal(err)) return { ...result, stopped: 'refusal' };
        deps.log.warn({ accountId, folder, err }, 'sender check: batch failed');
        if (++errors >= SNIPPET_MAX_CONSECUTIVE_ERRORS) return { ...result, stopped: 'errors' };
        await sleep(opts.errorDelayMs ?? delay);
        break;
      }
    }
  }
  return result;
}
