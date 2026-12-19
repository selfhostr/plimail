import type { ImapFlow } from 'imapflow';
import { ActionError, hasCapability, KeyedMutex, uidSet } from './types.ts';

/** The mailbox a destructive operation runs on. */
export type ExpungeScope = { accountId: string; folder: string };

/**
 * Serialises every destructive sequence (flag `\Deleted`, EXPUNGE) of this process per account and folder. Pool
 * sessions of one account are separate connections, so without it two plain EXPUNGEs could interleave and one
 * would take the other's (or the other's protection would hide) `\Deleted` messages.
 */
const destructive = new KeyedMutex();

export function withDestructiveLock<T>(scope: ExpungeScope, fn: () => Promise<T>): Promise<T> {
  return destructive.run(`${scope.accountId}\u0000${scope.folder}`, fn);
}

/** Thrown when, without UIDPLUS, a plain EXPUNGE would also remove `\Deleted` messages that are not ours. */
export const EXPUNGE_BLOCKED = 'expunge_blocked';

/**
 * Permanently removes exactly `uids` from the open mailbox (the caller holds its mailbox lock). With UIDPLUS that
 * is `UID EXPUNGE`. Without it a plain EXPUNGE takes every `\Deleted` message of the folder, so it only runs when
 * no other message carries `\Deleted`, checked (on a view synced by a NOOP) before and again after our own flags
 * are set; otherwise nothing
 * is expunged and `expunge_blocked` is thrown. Other clients' flags are never touched. Anything unconfirmed
 * throws; the caller checks by UID SEARCH what really left.
 *
 * Residual window without UIDPLUS: another client can flag a message between the last check and the EXPUNGE
 * (one STORE round trip). The protocol offers no way to close it; UIDPLUS servers are not affected.
 */
export async function guardedExpunge(
  client: ImapFlow,
  scope: ExpungeScope,
  uids: readonly number[],
): Promise<void> {
  if (uids.length === 0) return;
  await withDestructiveLock(scope, async () => {
    if (hasCapability(client, 'UIDPLUS')) {
      if (!(await client.messageDelete(uidSet(uids), { uid: true }))) {
        throw new ActionError('delete_unconfirmed', 'server did not confirm deletion');
      }
      return;
    }
    // Sync the session's view first: a server shows a session the messages another session expunged, flags
    // included, until it syncs (Dovecot does), and such a message, gone already, is not a foreign one. Two
    // deletes in one folder on two pooled sessions, serialised by the lock above, otherwise refused the
    // second one for the first one's expunged \Deleted message.
    await client.noop();
    const ours = new Set(uids);
    const foreign = async (): Promise<number[]> => {
      const flagged = await client.search({ deleted: true }, { uid: true });
      if (!Array.isArray(flagged))
        throw new ActionError('delete_aborted', 'could not list \\Deleted messages, nothing expunged');
      return flagged.filter((uid) => !ours.has(uid));
    };
    const blocked = (count: number) =>
      new ActionError(
        EXPUNGE_BLOCKED,
        `${count} other \\Deleted message(s) in the folder and no UIDPLUS: nothing expunged`,
      );
    const before = await foreign();
    if (before.length > 0) throw blocked(before.length);
    if (!(await client.messageFlagsAdd(uidSet(uids), ['\\Deleted'], { uid: true })))
      throw new ActionError('delete_aborted', 'server refused the \\Deleted flag, nothing expunged');
    let after: number[];
    try {
      after = await foreign();
    } catch (error) {
      await unflag(client, uids);
      throw error;
    }
    if (after.length > 0) {
      await unflag(client, uids);
      throw blocked(after.length);
    }
    if (!(await client.messageDelete(uidSet(uids), { uid: true }))) {
      throw new ActionError('delete_unconfirmed', 'server did not confirm deletion');
    }
  });
}

/** Takes our own `\Deleted` back after a refusal; if that fails too the error says so. */
async function unflag(client: ImapFlow, uids: readonly number[]): Promise<void> {
  const ok = await client.messageFlagsRemove(uidSet(uids), ['\\Deleted'], { uid: true }).catch(() => false);
  if (!ok)
    throw new ActionError(
      'delete_aborted',
      'nothing expunged, but the \\Deleted flag set on the target messages could not be removed',
    );
}
