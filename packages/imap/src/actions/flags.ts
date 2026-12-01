import type { MessageRef } from '@plimail/contract';
import { ActionError, groupBy, KeyedMutex, sleep, uidSet, type WithClient } from './types.ts';

const accountLock = new KeyedMutex();

export type SetFlagsOptions = { attempts?: number; retryDelayMs?: number };

/**
 * UID STORE on every ref, grouped by folder, serialised per account. Each group gets `attempts` tries; an
 * unconfirmed store (`false`) is a failure, never a success. Throws after the last attempt so the caller can
 * queue a durable push.
 */
export async function setFlags(
  withClient: WithClient,
  refs: readonly MessageRef[],
  flags: readonly string[],
  mode: 'add' | 'remove',
  { attempts = 2, retryDelayMs = 400 }: SetFlagsOptions = {},
): Promise<void> {
  for (const [accountId, forAccount] of groupBy(refs, (r) => r.accountId)) {
    await accountLock.run(accountId, async () => {
      for (const group of groupBy(forAccount, (r) => r.folder).values()) {
        const [first] = group;
        if (!first) continue;
        const uids = group.map((r) => r.uid);
        let lastError: unknown;
        for (let attempt = 1; attempt <= attempts; attempt++) {
          try {
            await withClient(accountId, async (client) => {
              const lock = await client.getMailboxLock(first.folder);
              try {
                const apply = mode === 'add' ? client.messageFlagsAdd : client.messageFlagsRemove;
                if (!(await apply.call(client, uidSet(uids), [...flags], { uid: true }))) {
                  throw new ActionError('flags_not_applied', `no matching message in ${first.folder}`);
                }
              } finally {
                lock.release();
              }
            });
            lastError = undefined;
            break;
          } catch (error) {
            lastError = error;
            if (attempt < attempts) await sleep(retryDelayMs);
          }
        }
        if (lastError) throw lastError;
      }
    });
  }
}
