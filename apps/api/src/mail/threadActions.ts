// Archive and trash a whole conversation of a folder (specs/api/mail-actions.md#mailarchivethreads): the server
// finds the messages from the thread key and the folder itself, then hands them to the bulk actions.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { bulkArchive, bulkDelete, bulkMove } from './actions.ts';
import type { MailContext } from './context.ts';
import { enabledAccounts, NOT_PLACEHOLDER, unifiedIds } from './store.ts';

export type ThreadInFolder = { threadId: string; folder: string; accountId?: string | undefined };
export type ThreadMoved = {
  threadId: string;
  folder: string;
  accountId: string | null;
  ids: string[];
  moved: string[];
};

/**
 * The live messages of each conversation in its folder, in the order asked: the user's rows of that thread key
 * and that exact folder, in the account named (enabled and the user's) or the unified scope without one. The
 * rows the list leaves out (placeholders) are left out here too, so only what the row stood for moves.
 */
export async function threadMessageIds(
  db: Database,
  userId: string,
  threads: readonly ThreadInFolder[],
): Promise<string[][]> {
  const accounts = await enabledAccounts(db, userId);
  const unified = unifiedIds(accounts);
  const out: string[][] = [];
  for (const t of threads) {
    const ids = t.accountId ? accounts.filter((a) => a.id === t.accountId).map((a) => a.id) : unified;
    if (ids.length === 0) {
      out.push([]);
      continue;
    }
    const { rows } = await sql<{ id: string }>`
      SELECT m.id FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE a.user_id = ${userId} AND m.account_id = ANY(${ids}::uuid[]) AND m.folder = ${t.folder}
        AND m.thread_key = ${t.threadId} AND m.is_deleted = false AND ${NOT_PLACEHOLDER}
      ORDER BY m.date, m.id`.execute(db);
    out.push(rows.map((r) => r.id));
  }
  return out;
}

function perThread(threads: readonly ThreadInFolder[], found: string[][], done: Set<string>): ThreadMoved[] {
  return threads.map((t, i) => {
    const ids = found[i] ?? [];
    return {
      threadId: t.threadId,
      folder: t.folder,
      accountId: t.accountId ?? null,
      ids,
      moved: ids.filter((id) => done.has(id)),
    };
  });
}

const union = (found: string[][]) => [...new Set(found.flat())];

export async function archiveThreads(ctx: MailContext, userId: string, threads: readonly ThreadInFolder[]) {
  const found = await threadMessageIds(ctx.db, userId, threads);
  const all = union(found);
  const res = all.length > 0 ? await bulkArchive(ctx, userId, all) : { archived: [], noArchiveFolder: [] };
  return {
    threads: perThread(threads, found, new Set(res.archived)),
    noArchiveFolder: res.noArchiveFolder,
  };
}

/** To the Trash, never expunged: a message already in Trash or Drafts stays there (`bulkDelete`, `expunge: false`). */
export async function trashThreads(ctx: MailContext, userId: string, threads: readonly ThreadInFolder[]) {
  const found = await threadMessageIds(ctx.db, userId, threads);
  const all = union(found);
  const res = all.length > 0 ? await bulkDelete(ctx, userId, all, { expunge: false }) : { deleted: [] };
  return { threads: perThread(threads, found, new Set(res.deleted)) };
}

/** Every mail of each conversation, in its folder, to `folder`: a move, never an expunge (`bulkMove`). */
export async function moveThreads(
  ctx: MailContext,
  userId: string,
  threads: readonly ThreadInFolder[],
  folder: string,
) {
  const found = await threadMessageIds(ctx.db, userId, threads);
  const all = union(found);
  const moved = all.length > 0 ? await bulkMove(ctx, userId, all, folder) : [];
  return { threads: perThread(threads, found, new Set(moved)) };
}
