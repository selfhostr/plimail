import type { MessageRef } from '@plimail/contract';
import { ActionError, groupBy, uidSet, type WithClient } from './types.ts';

/** UID COPY; `false` throws. `newUid` is null when the server gave no COPYUID (the caller syncs the destination). */
export async function copyMessages(
  withClient: WithClient,
  refs: readonly MessageRef[],
  target: string,
): Promise<Array<{ from: MessageRef; newUid: number | null }>> {
  const copied: Array<{ from: MessageRef; newUid: number | null }> = [];
  for (const group of groupBy(refs, (r) => `${r.accountId}\u0000${r.folder}`).values()) {
    const [first] = group;
    if (!first) continue;
    await withClient(first.accountId, async (client) => {
      const lock = await client.getMailboxLock(first.folder);
      try {
        const res = await client.messageCopy(uidSet(group.map((r) => r.uid)), target, { uid: true });
        if (!res) throw new ActionError('copy_failed', `COPY ${first.folder} to ${target} failed`);
        for (const from of group) copied.push({ from, newUid: res.uidMap?.get(from.uid) ?? null });
      } finally {
        lock.release();
      }
    });
  }
  return copied;
}
