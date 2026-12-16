import type { MessageRef } from '@plimail/contract';
import { guardedExpunge } from './expunge.ts';
import { type ExpectedFallback, uidValidityChanged, verifyIdentity } from './identity.ts';
import {
  type ActionLogger,
  fetchIdentities,
  groupBy,
  silentLogger,
  uidSet,
  type WithClient,
} from './types.ts';

/** A message to delete. `fallback` is only needed when the message has no Message-ID. */
export type DeleteTarget = MessageRef & { fallback?: ExpectedFallback };

export type DeleteReport = {
  /** Gone from the server after this call (including UIDs that were already gone). */
  deleted: MessageRef[];
  /** The part of `deleted` that was already gone before this call. */
  gone: MessageRef[];
  /** The server holds another message (or one we cannot prove) under that UID: left untouched. */
  refused: Array<{ ref: MessageRef; reason: 'mismatch' | 'unprovable' | 'uidvalidity_changed' }>;
  /** The expunge was not confirmed. */
  failed: MessageRef[];
};

/**
 * Permanent delete. IMAP expunge is irreversible, so every UID is checked on the server (Message-ID, or the
 * fallback evidence) right before; anything that does not check out is reported and never touched.
 */
export async function removeMessages(
  withClient: WithClient,
  targets: readonly DeleteTarget[],
  log: ActionLogger = silentLogger,
): Promise<DeleteReport> {
  const report: DeleteReport = { deleted: [], gone: [], refused: [], failed: [] };
  const groups = groupBy(targets, (t) => `${t.accountId}\u0000${t.folder}`);
  for (const group of groups.values()) {
    const [first] = group;
    if (!first) continue;
    await withClient(first.accountId, async (client) => {
      const lock = await client.getMailboxLock(first.folder);
      try {
        const identities = await fetchIdentities(
          client,
          group.map((t) => t.uid),
        );
        const verified: DeleteTarget[] = [];
        for (const target of group) {
          if (uidValidityChanged(client, target)) {
            report.refused.push({ ref: target, reason: 'uidvalidity_changed' });
            continue;
          }
          const verdict = await verifyIdentity(
            client,
            target.uid,
            identities.get(target.uid),
            target.messageId,
            target.fallback,
          );
          if (verdict === 'absent') {
            report.deleted.push(target);
            report.gone.push(target);
          } else if (verdict === 'match') verified.push(target);
          else {
            log.warn('refusing to delete: server message is not the expected one', {
              folder: target.folder,
              uid: target.uid,
              verdict,
            });
            report.refused.push({ ref: target, reason: verdict });
          }
        }
        if (verified.length === 0) return;
        const uids = verified.map((t) => t.uid);
        try {
          await guardedExpunge(client, { accountId: first.accountId, folder: first.folder }, uids);
        } catch (error) {
          log.warn('expunge failed, verifying by search', { error: String(error) });
        }
        // The expunge result is never taken on trust: the server's own list decides.
        const remaining = await client.search({ uid: uidSet(uids) }, { uid: true });
        if (!Array.isArray(remaining)) {
          report.failed.push(...verified);
          return;
        }
        const still = new Set(remaining);
        for (const t of verified) (still.has(t.uid) ? report.failed : report.deleted).push(t);
      } finally {
        lock.release();
      }
    });
  }
  return report;
}
