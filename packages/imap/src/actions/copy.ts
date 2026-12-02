import type { MessageRef, RefusalReason } from '@plimail/contract';
import type { ImapFlow } from 'imapflow';
import { type ExpectedFallback, uidValidityChanged, verifyIdentity } from './identity.ts';
import {
  ActionError,
  type ActionLogger,
  fetchIdentities,
  groupBy,
  silentLogger,
  uidSet,
  type WithClient,
} from './types.ts';

export type CopyTarget = MessageRef & { fallback?: ExpectedFallback };

/** `stale`: nothing at that UID any more. The others: the UID may name another message. */
export type CopyFailureReason = RefusalReason | 'stale';

export type CopyOutcome = {
  /** `newUid` is null when the server gave no COPYUID (the caller syncs the destination). */
  copied: Array<{ from: MessageRef; newUid: number | null }>;
  /** Never copied. */
  failed: Array<{ ref: MessageRef; reason: CopyFailureReason }>;
};

/**
 * UID COPY of the refs that still name their message, checked under the source folder's lock: UIDVALIDITY,
 * then Message-ID (or the fallback). Only a proven ref is copied: a wrong one would put another message in
 * the target and the caller would clone the source row onto it. As for flags, a message with no Message-ID
 * on either side is proven by a checked UIDVALIDITY. `false` from the server throws.
 */
export async function copyMessages(
  withClient: WithClient,
  refs: readonly CopyTarget[],
  target: string,
  log: ActionLogger = silentLogger,
): Promise<CopyOutcome> {
  const out: CopyOutcome = { copied: [], failed: [] };
  for (const group of groupBy(refs, (r) => `${r.accountId}\u0000${r.folder}`).values()) {
    const [first] = group;
    if (!first) continue;
    await withClient(first.accountId, async (client) => {
      const lock = await client.getMailboxLock(first.folder);
      try {
        const proven = await proveRefs(client, group, out, log);
        if (proven.length === 0) return;
        const res = await client.messageCopy(uidSet(proven.map((r) => r.uid)), target, { uid: true });
        if (!res) throw new ActionError('copy_failed', `COPY ${first.folder} to ${target} failed`);
        for (const from of proven) out.copied.push({ from, newUid: res.uidMap?.get(from.uid) ?? null });
      } finally {
        lock.release();
      }
    });
  }
  return out;
}

async function proveRefs(
  client: ImapFlow,
  group: readonly CopyTarget[],
  out: CopyOutcome,
  log: ActionLogger,
): Promise<CopyTarget[]> {
  const candidates: CopyTarget[] = [];
  for (const ref of group) {
    if (uidValidityChanged(client, ref)) out.failed.push({ ref, reason: 'uidvalidity_changed' });
    else candidates.push(ref);
  }
  const identities = await fetchIdentities(
    client,
    candidates.map((r) => r.uid),
  );
  const serverUidValidity = client.mailbox ? client.mailbox.uidValidity : undefined;
  const proven: CopyTarget[] = [];
  for (const ref of candidates) {
    const verdict = await verifyIdentity(
      client,
      ref.uid,
      identities.get(ref.uid),
      ref.messageId,
      ref.fallback,
    );
    if (verdict === 'match') proven.push(ref);
    // Nothing else proves it, but UID plus a checked UIDVALIDITY names it (RFC 3501), and a copy is not an expunge.
    else if (verdict === 'unprovable' && ref.uidValidity !== undefined && serverUidValidity != null)
      proven.push(ref);
    else if (verdict === 'absent') out.failed.push({ ref, reason: 'stale' });
    else {
      log.warn('refusing to copy: server message is not the expected one', {
        folder: ref.folder,
        uid: ref.uid,
        verdict,
      });
      out.failed.push({ ref, reason: verdict });
    }
  }
  return proven;
}
