// Snippet backfill. The sync fetches headers only, so a row has no preview until its body is
// opened or this job reads its text parts. Each row is tried once (`snippet_attempted_at`): a
// message with no readable text, or gone from the server, is never selected again, so the
// backlog always drains.

import type { Database, Logger } from '@plimail/core';
import { detectInlinePgp, PGP_ENCRYPTED_SNIPPET, pgpKindOfStructure } from '@plimail/mime';
import type { ImapFlow } from 'imapflow';
import { sql } from 'kysely';
import { downloadText } from '../body/download.ts';
import { isProviderRefusal } from '../body/prefetch.ts';
import { snippetFromBody } from '../body/snippet.ts';
import { analyzeStructure, type BodyPart, type StructNode } from '../body/structure.ts';
import type { WithClient } from '../status/index.ts';

export const SNIPPET_BATCH_SIZE = 50;
/** One run reads at most this many batches; the next run resumes the backlog. */
export const SNIPPET_MAX_BATCHES_PER_RUN = 200;
/** Never less than this between two batches, whatever the caller asks. */
export const SNIPPET_MIN_BATCH_DELAY_MS = 2000;
export const SNIPPET_MAX_CONSECUTIVE_ERRORS = 3;
/** The start of a text part is enough for a 200-character preview, even behind a long <style>. */
export const SNIPPET_PART_MAX_BYTES = 256 * 1024;
/** Background reads wait until the user has been idle this long. */
export const SNIPPET_QUIET_WINDOW_MS = 8000;

export type SnippetDeps = {
  db: Database;
  withClient: WithClient;
  log: Pick<Logger, 'warn' | 'info' | 'debug'>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** When the user last asked for something on this account; background reads yield to it. */
  lastUserActivity?: () => number;
  isRefusal?: (err: unknown) => boolean;
};

export type SnippetRunOptions = {
  /** Pause between batches (raised to at least SNIPPET_MIN_BATCH_DELAY_MS). */
  batchDelayMs?: number;
  /** Pause after a failed batch. */
  errorDelayMs?: number;
  batchSize?: number;
  maxBatches?: number;
  signal?: AbortSignal;
};

export type SnippetRunResult = {
  /** Rows that got a snippet. */
  indexed: number;
  /** Rows marked attempted, with or without a snippet. */
  attempted: number;
  batches: number;
  /**
   * `refusal`: the provider refused us, the caller should back the whole host off.
   * `errors`: too many failed batches in a row. `capped`: work is left for the next run.
   */
  stopped: 'done' | 'capped' | 'refusal' | 'errors' | 'aborted';
};

const missing = sql<boolean>`(snippet IS NULL OR snippet = '') AND snippet_attempted_at IS NULL`;

/** Whether the account has rows the job has never tried. */
export async function hasSnippetBacklog(db: Database, accountId: string): Promise<boolean> {
  const row = await db
    .selectFrom('messages')
    .select(sql`1`.as('one'))
    .where('account_id', '=', accountId)
    .where(missing)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** The preview of one message, from its first text/plain and first text/html part. */
export async function readSnippet(
  client: ImapFlow,
  uid: number,
  structure: StructNode,
  maxBytes = SNIPPET_PART_MAX_BYTES,
): Promise<string> {
  // PGP/MIME is only visible at the root; the list shows a fixed line, never ciphertext.
  if (pgpKindOfStructure(structure) === 'encrypted') return PGP_ENCRYPTED_SNIPPET;
  const { bodyParts } = analyzeStructure(structure);
  const plain = bodyParts.find((p) => p.type === 'text/plain');
  const html = bodyParts.find((p) => p.type === 'text/html');
  // The same decoding as the reader (charset, transfer encoding, a cut at maxBytes), so both agree.
  const read = async (p: BodyPart | undefined) =>
    p ? (await downloadText(client, uid, p.part, maxBytes, p.charset)).toString('utf8') : null;
  // Both parts when there are both: a degenerate plain part ("view it in your browser") defers to the HTML.
  const text = await read(plain);
  if (detectInlinePgp(text)?.kind === 'inline-encrypted') return PGP_ENCRYPTED_SNIPPET;
  return snippetFromBody(text, await read(html));
}

async function indexBatch(
  deps: SnippetDeps,
  accountId: string,
  folder: string,
  uids: number[],
): Promise<number> {
  const snippets = await deps.withClient(accountId, async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      const out = new Map<number, string>();
      const found = await client.fetchAll(uids.join(','), { uid: true, bodyStructure: true }, { uid: true });
      for (const m of found) {
        if (!m.bodyStructure) continue;
        try {
          const s = await readSnippet(client, m.uid, m.bodyStructure as unknown as StructNode);
          if (s) out.set(m.uid, s.replaceAll('\u0000', ''));
        } catch (err) {
          if (!client.usable) throw err;
          deps.log.debug({ accountId, folder, uid: m.uid, err }, 'snippet: message skipped');
        }
      }
      return out;
    } finally {
      lock.release();
    }
  });

  return storeSnippets(deps.db, accountId, folder, snippets, uids);
}

/**
 * Writes the previews read for `uids` of one folder (never over one already there) and marks every
 * one of them attempted, so the indexer does not read them again. Returns how many rows got one.
 */
export async function storeSnippets(
  db: Database,
  accountId: string,
  folder: string,
  snippets: ReadonlyMap<number, string>,
  uids: readonly number[],
): Promise<number> {
  let indexed = 0;
  await db.transaction().execute(async (tx) => {
    for (const [uid, snippet] of snippets) {
      const res = await tx
        .updateTable('messages')
        .set({ snippet })
        .where('account_id', '=', accountId)
        .where('folder', '=', folder)
        .where('uid', '=', String(uid))
        .where(sql<boolean>`(snippet IS NULL OR snippet = '')`)
        .executeTakeFirst();
      indexed += Number(res.numUpdatedRows);
    }
    await tx
      .updateTable('messages')
      .set({ snippet_attempted_at: sql`now()` })
      .where('account_id', '=', accountId)
      .where('folder', '=', folder)
      .where('uid', '=', sql<string>`ANY(${uids.map(String)}::bigint[])`)
      .where(missing)
      .execute();
  });
  return indexed;
}

/**
 * One run over the account's backlog, INBOX first, then the folder with the most missing previews and the
 * newest mail of each folder first. Stops at the run cap, on a provider refusal (the caller
 * backs the host off), after repeated failures, or when aborted; the next run resumes.
 */
export async function indexSnippets(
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
    .select(['folder', sql<string>`count(*)`.as('n')])
    .where('account_id', '=', accountId)
    .where(missing)
    .groupBy('folder')
    // INBOX first whatever its size: it is what the user reads, and a huge archive must not starve it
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
        .where(missing)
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
        result.indexed += await indexBatch(deps, accountId, folder, uids);
        result.attempted += uids.length;
        result.batches++;
        errors = 0;
      } catch (err) {
        if (refusal(err)) {
          deps.log.warn({ accountId, err }, 'snippet indexer stopped: the provider is refusing connections');
          return { ...result, stopped: 'refusal' };
        }
        deps.log.warn({ accountId, folder, err }, 'snippet indexer: batch failed');
        if (++errors >= SNIPPET_MAX_CONSECUTIVE_ERRORS) return { ...result, stopped: 'errors' };
        await sleep(opts.errorDelayMs ?? delay);
        // A folder that fails (gone, unselectable) must not hold up the others.
        break;
      }
    }
  }
  if (result.batches > 0)
    deps.log.info({ accountId, batches: result.batches, indexed: result.indexed }, 'snippet indexer done');
  return result;
}
