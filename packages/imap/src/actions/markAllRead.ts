import { MessageMismatchError } from '../engine/errors.ts';
import {
  ActionError,
  type ActionLogger,
  chunk,
  silentLogger,
  sleep,
  uidSet,
  type WithClient,
} from './types.ts';

export const MARK_READ_CHUNK = 500;

export type MarkAllReadOptions = {
  /**
   * Only messages up to this UID: what the user saw when they clicked. Fixed once, before the first
   * search, so neither mail arriving during the pass nor a retry 30 s later reaches past it. 0 marks nothing.
   */
  uidCeiling: number;
  /** The UIDVALIDITY the ceiling and the skipped UIDs belong to. A folder renumbered since is refused. */
  uidValidity?: number;
  /**
   * UIDs to leave alone: unread in the cache by the user's own choice. A function is read after each
   * search, so a message marked unread again during the pass (or between retries) stays unread.
   */
  skipUids?: ReadonlySet<number> | (() => Promise<Iterable<number>>);
  /** Waits between whole-operation retries. */
  retryDelaysMs?: readonly number[];
  chunkRetryDelayMs?: number;
  /** Brackets the operation so the integrity pass does not "heal" unread state meanwhile. */
  marker?: { begin(): void; end(): void };
  onProgress?: (done: number, total: number) => void;
  log?: ActionLogger;
};

export type MarkAllReadResult = {
  /** Messages `\Seen` was added to, by this pass and by the confirmed chunks of the failed attempts before it. */
  marked: number;
  /** Unseen messages under the ceiling left alone because the cache holds them as unread. */
  skipped: number;
  uidCeiling: number;
};

/** `\Seen` on the unseen messages of one folder up to a UID ceiling, in chunks, each confirmed. */
export async function markAllRead(
  withClient: WithClient,
  accountId: string,
  folder: string,
  options: MarkAllReadOptions,
): Promise<MarkAllReadResult> {
  const ceiling = Math.floor(options.uidCeiling);
  if (!(ceiling > 0)) return { marked: 0, skipped: 0, uidCeiling: 0 };
  const delays = options.retryDelaysMs ?? [5000, 30000];
  options.marker?.begin();
  // A failed attempt's confirmed chunks are no longer UNSEEN: the next search does not find them again.
  const progress = { done: 0 };
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await markOnce(withClient, accountId, folder, ceiling, options, progress);
        return { ...result, marked: result.marked + progress.done };
      } catch (error) {
        const delay = delays[attempt];
        // a renumbered folder stays renumbered: retrying would only fail again
        if (delay === undefined || error instanceof MessageMismatchError) throw error;
        (options.log ?? silentLogger).warn('mark all read failed, retrying', {
          folder,
          error: String(error),
        });
        await sleep(delay);
      }
    }
  } finally {
    options.marker?.end();
  }
}

async function markOnce(
  withClient: WithClient,
  accountId: string,
  folder: string,
  ceiling: number,
  options: MarkAllReadOptions,
  earlier: { done: number },
): Promise<MarkAllReadResult> {
  return withClient(accountId, async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      if (options.uidValidity !== undefined) {
        // no open mailbox to read the UIDVALIDITY from: the ceiling cannot be proven to be this numbering's
        if (!client.mailbox)
          throw new MessageMismatchError('unprovable', `${folder} has no UIDVALIDITY to check against`);
        if (Number(client.mailbox.uidValidity) !== options.uidValidity)
          throw new MessageMismatchError('uidvalidity_changed', `${folder} was renumbered`);
      }
      const found = await client.search({ seen: false, uid: `1:${ceiling}` }, { uid: true });
      if (!Array.isArray(found)) throw new ActionError('search_failed', `UNSEEN search failed in ${folder}`);
      const skip =
        typeof options.skipUids === 'function'
          ? new Set(await options.skipUids())
          : (options.skipUids ?? new Set<number>());
      // the answer is not trusted past the ceiling: a UID above it was not seen by the user
      const under = found.filter((uid) => uid <= ceiling);
      const uids = under.filter((uid) => !skip.has(uid));
      let done = 0;
      try {
        for (const part of chunk(uids, MARK_READ_CHUNK)) {
          let ok = await client.messageFlagsAdd(uidSet(part), ['\\Seen'], { uid: true });
          if (!ok) {
            await sleep(options.chunkRetryDelayMs ?? 500);
            ok = await client.messageFlagsAdd(uidSet(part), ['\\Seen'], { uid: true });
          }
          if (!ok)
            throw new ActionError(
              'chunk_unconfirmed',
              `marked ${done} of ${uids.length} before a chunk was not confirmed`,
            );
          done += part.length;
          options.onProgress?.(done, uids.length);
        }
      } catch (error) {
        earlier.done += done;
        throw error;
      }
      return { marked: done, skipped: under.length - uids.length, uidCeiling: ceiling };
    } finally {
      lock.release();
    }
  });
}
