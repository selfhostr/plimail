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
  /** Only messages up to this UID (what the user saw when they clicked). */
  uidCeiling?: number;
  /** UIDs the cache already holds as unread by the user's own choice: left alone. */
  skipUids?: ReadonlySet<number>;
  /** Waits between whole-operation retries. */
  retryDelaysMs?: readonly number[];
  chunkRetryDelayMs?: number;
  /** Brackets the operation so the integrity pass does not "heal" unread state meanwhile. */
  marker?: { begin(): void; end(): void };
  onProgress?: (done: number, total: number) => void;
  log?: ActionLogger;
};

/** `\Seen` on every unseen message of a folder, in chunks, each confirmed. Returns the number of messages marked. */
export async function markAllRead(
  withClient: WithClient,
  accountId: string,
  folder: string,
  options: MarkAllReadOptions = {},
): Promise<number> {
  const delays = options.retryDelaysMs ?? [5000, 30000];
  options.marker?.begin();
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await markOnce(withClient, accountId, folder, options);
      } catch (error) {
        const delay = delays[attempt];
        if (delay === undefined) throw error;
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
  options: MarkAllReadOptions,
): Promise<number> {
  return withClient(accountId, async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      const query = options.uidCeiling ? { seen: false, uid: `1:${options.uidCeiling}` } : { seen: false };
      const found = await client.search(query, { uid: true });
      if (!Array.isArray(found)) throw new ActionError('search_failed', `UNSEEN search failed in ${folder}`);
      const uids = found.filter((uid) => !options.skipUids?.has(uid));
      let done = 0;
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
      return done;
    } finally {
      lock.release();
    }
  });
}
