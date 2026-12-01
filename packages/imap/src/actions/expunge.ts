import type { ImapFlow } from 'imapflow';
import { ActionError, hasCapability, uidSet } from './types.ts';

/**
 * Permanently removes exactly `uids` from the open mailbox. With UIDPLUS that is `UID EXPUNGE`. Without it a plain
 * EXPUNGE would also take every other client's `\Deleted` message, so those are un-flagged for the duration and
 * flagged again afterwards. Anything unconfirmed throws and nothing is expunged.
 */
export async function guardedExpunge(client: ImapFlow, uids: readonly number[]): Promise<void> {
  if (uids.length === 0) return;
  if (hasCapability(client, 'UIDPLUS')) {
    if (!(await client.messageDelete(uidSet(uids), { uid: true }))) {
      throw new ActionError('delete_unconfirmed', 'server did not confirm deletion');
    }
    return;
  }
  const flagged = await client.search({ deleted: true }, { uid: true });
  if (!Array.isArray(flagged))
    throw new ActionError('delete_aborted', 'could not list \\Deleted messages, nothing expunged');
  const ours = new Set(uids);
  const others = flagged.filter((uid) => !ours.has(uid));
  if (others.length > 0 && !(await client.messageFlagsRemove(uidSet(others), ['\\Deleted'], { uid: true }))) {
    await client.messageFlagsAdd(uidSet(others), ['\\Deleted'], { uid: true }).catch(() => {});
    throw new ActionError('delete_aborted', 'could not protect other \\Deleted messages, nothing expunged');
  }
  try {
    if (!(await client.messageDelete(uidSet(uids), { uid: true }))) {
      throw new ActionError('delete_unconfirmed', 'server did not confirm deletion');
    }
  } finally {
    if (others.length > 0)
      await client.messageFlagsAdd(uidSet(others), ['\\Deleted'], { uid: true }).catch(() => {});
  }
}
