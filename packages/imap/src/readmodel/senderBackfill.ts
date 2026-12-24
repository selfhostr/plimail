// `messages.sender_verified` of the mail that was there before the column: the last 30 days, newest first, in small
// batches with a pause between them, reading only the header block again. A row nothing can be said about (the mail is
// gone from the server, or its headers name no server) is written false, so the backlog always drains. It runs
// through the snippet scheduler (same pacing, same back-off on a provider refusal).

import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { isProviderRefusal } from '../body/prefetch.ts';
import { loadFolderRoles } from '../sync/exec/folderList.ts';
import { rowFromHeaders } from '../sync/exec/rows.ts';
import {
  ensureRule,
  isInbox,
  learnedServer,
  recordVotes,
  SENDER_RULE,
  VOTE_WINDOW,
} from '../sync/exec/senderServer.ts';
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

/** The rows waiting for a verdict: not what the user sent or is writing, where the badge is never shown. */
const pendingIn = (outgoing: readonly string[]) =>
  outgoing.length === 0
    ? sql<boolean>`sender_verified IS NULL AND (is_deleted IS NULL OR is_deleted = false)
  AND date > now() - make_interval(days => ${SENDER_BACKFILL_DAYS})`
    : sql<boolean>`sender_verified IS NULL AND (is_deleted IS NULL OR is_deleted = false)
  AND date > now() - make_interval(days => ${SENDER_BACKFILL_DAYS})
  AND folder NOT IN (${sql.join(outgoing)})`;

async function outgoingOf(db: Database, accountId: string): Promise<string[]> {
  const roles = await loadFolderRoles(db, accountId);
  return [roles.sent, roles.drafts].filter((f): f is string => f !== null);
}

export async function hasSenderBacklog(db: Database, accountId: string): Promise<boolean> {
  // An account judged with an older rule (or never) is looked at once, so that `ensureRule` takes its verdicts back.
  const state = await db
    .selectFrom('sender_account_state')
    .select('rule')
    .where('account_id', '=', accountId)
    .executeTakeFirst();
  if (!state || state.rule < SENDER_RULE) return true;
  const row = await db
    .selectFrom('messages')
    .select(sql`1`.as('one'))
    .where('account_id', '=', accountId)
    .where(pendingIn(await outgoingOf(db, accountId)))
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

const LEARN_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const lastLearn = new Map<string, number>();

/**
 * The account's server name from the headers of its newest INBOX mails, when the sync has not seen enough of them to
 * vote. False when no name is known, so nothing is judged: the mails stay as they are, to be looked at again later.
 */
async function learnServer(deps: SnippetDeps, accountId: string, at: number): Promise<boolean> {
  const known = async () =>
    !!(
      await deps.db
        .selectFrom('email_accounts')
        .select('trusted_authserv_id')
        .where('id', '=', accountId)
        .executeTakeFirst()
    )?.trusted_authserv_id;
  await deps.db.transaction().execute((tx) => ensureRule(tx, accountId));
  if (await known()) return true;
  if (at - (lastLearn.get(accountId) ?? 0) < LEARN_COOLDOWN_MS) return false;
  lastLearn.set(accountId, at);
  const inbox = await deps.db
    .selectFrom('messages')
    .select(['folder', 'uid'])
    .where('account_id', '=', accountId)
    .where(sql<boolean>`upper(folder) = 'INBOX'`)
    .where((eb) => eb.or([eb('is_deleted', 'is', null), eb('is_deleted', '=', false)]))
    .orderBy('date', 'desc')
    .limit(VOTE_WINDOW)
    .execute();
  const folder = inbox[0]?.folder;
  if (!folder || !isInbox(folder)) return false;
  const found = await deps
    .withClient(accountId, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        return await client.fetchAll(
          inbox.map((m) => m.uid).join(','),
          { uid: true, flags: true, envelope: true, internalDate: true, headers: true },
          { uid: true },
        );
      } finally {
        lock.release();
      }
    })
    .catch((err) => {
      deps.log.warn({ accountId, err }, 'sender check: server name not learnt');
      return [];
    });
  const rows = found.flatMap((m) => {
    try {
      return [rowFromHeaders(m, false)];
    } catch {
      return [];
    }
  });
  await deps.db.transaction().execute(async (tx) => {
    await recordVotes(tx, accountId, folder, rows);
    await learnedServer(tx, accountId);
  });
  if (await known()) return true;
  // No name stands out: the names seen go to the log at the end of the run, which is the case an administrator needs.
  for (const r of rows) {
    const stamp = r.senderEvidence?.stamp;
    if (stamp)
      senderStats.record(accountId, null, 'unknown_server', {
        receivedBy: stamp.receivedBy,
        authservId: stamp.entries[0]?.id ?? null,
        trusted: null,
      });
  }
  return false;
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
    // A server not known (any more) says nothing about any mail: nothing is written, false least of all.
    const known = await tx
      .selectFrom('email_accounts')
      .select('trusted_authserv_id')
      .where('id', '=', accountId)
      .executeTakeFirst();
    if (!known?.trusted_authserv_id) return -1;
    let written = 0;
    // The mails the server no longer has, or whose headers it would not give, get false: nothing more can be said.
    const byUid = new Map(rows.map((r, i) => [r.uid, verdicts[i]]));
    for (const uid of uids) {
      const res = await tx
        .updateTable('messages')
        .set({
          sender_verified: byUid.get(uid)?.verified ?? false,
          sender_failed: byUid.get(uid)?.failed ?? false,
        })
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

  if (!(await learnServer(deps, accountId, now()))) return result;
  const pending = pendingIn(await outgoingOf(deps.db, accountId));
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
        const written = await batch(deps, accountId, folder, uids);
        if (written < 0) return { ...result, stopped: 'done' };
        result.indexed += written;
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
