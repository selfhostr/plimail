import type { MessageRef } from '@plimail/contract';
import type { ImapFlow } from 'imapflow';
import { guardedExpunge } from './expunge.ts';
import { type ExpectedFallback, normalizeMessageId, uidValidityChanged, verifyIdentity } from './identity.ts';
import {
  type ActionLogger,
  type FetchedIdentity,
  fetchIdentities,
  groupBy,
  hasCapability,
  silentLogger,
  uidSet,
  type WithClient,
} from './types.ts';

export type MoveTarget = MessageRef & { fallback?: ExpectedFallback };

export type MoveFailureReason =
  | 'mismatch'
  | 'unprovable'
  | 'uidvalidity_changed'
  | 'stale'
  | 'not_moved'
  | 'same_folder';

export type MoveOutcome = {
  moved: Array<{ from: MessageRef; newUid: number | null }>;
  failed: Array<{ ref: MessageRef; reason: MoveFailureReason }>;
  /** Source UIDs that no longer existed (the cache was stale): the caller should resync that folder. */
  staleUids: Array<{ folder: string; uid: number }>;
  /** Folders whose destination should be synced on demand because a new UID could not be determined. */
  warnings: string[];
};

/**
 * After a move command that failed or whose answer we cannot trust: which UIDs actually left the source?
 * `remaining` is the UID SEARCH of the source for the requested UIDs (null = the search itself failed: nobody is
 * reported moved, never "source empty").
 */
export function classifyMoveBySearch(input: {
  requested: readonly number[];
  remaining: readonly number[] | null;
  /** UIDs the pre-move FETCH saw. Without it only the arrival count can tell stale UIDs from moved ones. */
  presentBefore?: ReadonlySet<number>;
  /** Number of messages that arrived in the destination (only used without presentBefore). */
  arrived?: number;
}): { moved: number[]; failed: number[]; stale: number[] } {
  const { requested, remaining, presentBefore, arrived } = input;
  const failedAll = { moved: [], failed: [...requested], stale: [] };
  if (!Array.isArray(remaining)) return failedAll;
  const still = new Set(remaining);
  const gone = requested.filter((uid) => !still.has(uid));
  if (gone.length === 0) return failedAll;
  if (presentBefore) {
    const moved = gone.filter((uid) => presentBefore.has(uid));
    const stale = gone.filter((uid) => !presentBefore.has(uid));
    return { moved, stale, failed: [...requested.filter((uid) => still.has(uid)), ...stale] };
  }
  if ((arrived ?? 0) < gone.length) return failedAll;
  return { moved: gone, failed: requested.filter((uid) => still.has(uid)), stale: [] };
}

/** messageId, sender, subject, Date header and size: what identifies a message across folders without COPYUID. */
export function contentKey(identity: FetchedIdentity): string {
  const env = identity.envelope;
  const date = env?.date ? new Date(env.date).toISOString() : '';
  return JSON.stringify([
    normalizeMessageId(env?.messageId),
    env?.from?.[0]?.address?.toLowerCase() ?? '',
    env?.subject ?? '',
    date,
    identity.size ?? null,
  ]);
}

/**
 * Pairs moved messages with the UIDs that arrived in the destination by content. A message whose key is shared
 * with another moved message or another arrival stays unpaired (null): a later sync discovers it.
 */
export function pairByContent(
  moved: ReadonlyMap<number, FetchedIdentity>,
  arrivals: ReadonlyMap<number, FetchedIdentity>,
): Map<number, number | null> {
  const movedKeys = new Map<string, number[]>();
  for (const [uid, id] of moved)
    movedKeys.set(contentKey(id), [...(movedKeys.get(contentKey(id)) ?? []), uid]);
  const arrivalKeys = new Map<string, number[]>();
  for (const [uid, id] of arrivals)
    arrivalKeys.set(contentKey(id), [...(arrivalKeys.get(contentKey(id)) ?? []), uid]);
  const result = new Map<number, number | null>();
  for (const [uid, id] of moved) {
    const key = contentKey(id);
    const sameMoved = movedKeys.get(key) ?? [];
    const sameArrival = arrivalKeys.get(key) ?? [];
    result.set(uid, sameMoved.length === 1 && sameArrival.length === 1 ? (sameArrival[0] ?? null) : null);
  }
  return result;
}

async function arrivalsSince(
  client: ImapFlow,
  target: string,
  uidNext: number,
): Promise<Map<number, FetchedIdentity>> {
  const lock = await client.getMailboxLock(target);
  try {
    const found = await client.search({ uid: `${uidNext}:*` }, { uid: true });
    if (!Array.isArray(found)) return new Map();
    // `n:*` always includes the highest UID even when it is below n.
    return await fetchIdentities(
      client,
      found.filter((uid) => uid >= uidNext),
    );
  } finally {
    lock.release();
  }
}

type GroupResult = {
  moved: Array<{ ref: MoveTarget; identity: FetchedIdentity; newUid: number | null }>;
  uidNext: number | null;
};

export async function moveMessages(
  withClient: WithClient,
  refs: readonly MoveTarget[],
  target: string,
  log: ActionLogger = silentLogger,
): Promise<MoveOutcome> {
  const out: MoveOutcome = { moved: [], failed: [], staleUids: [], warnings: [] };
  for (const group of groupBy(refs, (r) => `${r.accountId}\u0000${r.folder}`).values()) {
    const [first] = group;
    if (!first) continue;
    if (first.folder === target) {
      for (const ref of group) out.failed.push({ ref, reason: 'same_folder' });
      continue;
    }
    await withClient(first.accountId, async (client) => {
      const result = await moveGroup(client, group, target, out, log);
      // Resolved outside the source lock: imapflow holds one selected mailbox at a time.
      const unpaired = result.moved.filter((m) => m.newUid === null);
      if (unpaired.length > 0 && result.uidNext !== null) {
        try {
          const arrivals = await arrivalsSince(client, target, result.uidNext);
          const paired = pairByContent(new Map(unpaired.map((m) => [m.ref.uid, m.identity])), arrivals);
          for (const m of unpaired) m.newUid = paired.get(m.ref.uid) ?? null;
        } catch (error) {
          log.warn('could not pair moved messages with their new UIDs', { error: String(error) });
        }
      }
      for (const m of result.moved) {
        out.moved.push({ from: m.ref, newUid: m.newUid });
        if (m.newUid === null)
          out.warnings.push(`new UID of ${m.ref.folder}:${m.ref.uid} unknown, sync ${target}`);
      }
    });
  }
  return out;
}

async function moveGroup(
  client: ImapFlow,
  group: readonly MoveTarget[],
  target: string,
  out: MoveOutcome,
  log: ActionLogger,
): Promise<GroupResult> {
  const [first] = group;
  const result: GroupResult = { moved: [], uidNext: null };
  if (!first) return result;
  const lock = await client.getMailboxLock(first.folder);
  try {
    const identities = await fetchIdentities(
      client,
      group.map((r) => r.uid),
    );
    const verified: MoveTarget[] = [];
    for (const ref of group) {
      if (uidValidityChanged(client, ref)) {
        out.failed.push({ ref, reason: 'uidvalidity_changed' });
        continue;
      }
      const verdict = await verifyIdentity(
        client,
        ref.uid,
        identities.get(ref.uid),
        ref.messageId,
        ref.fallback,
      );
      if (verdict === 'match') verified.push(ref);
      else if (verdict === 'absent') {
        out.failed.push({ ref, reason: 'stale' });
        out.staleUids.push({ folder: ref.folder, uid: ref.uid });
      } else {
        log.warn('refusing to move: server message is not the expected one', {
          folder: ref.folder,
          uid: ref.uid,
          verdict,
        });
        out.failed.push({ ref, reason: verdict });
      }
    }
    if (verified.length === 0) return result;
    const uids = verified.map((r) => r.uid);
    const identityOf = (ref: MoveTarget) => identities.get(ref.uid) as FetchedIdentity;

    // Without COPYUID the destination's UIDNEXT, taken before the move, is the only anchor for pairing.
    if (!hasCapability(client, 'UIDPLUS')) {
      const status = await client.status(target, { uidNext: true }).catch(() => false);
      result.uidNext = status && status !== true ? (status.uidNext ?? null) : null;
    }

    let uidMap: Map<number, number> | undefined;
    /** The server's answer alone does not prove which UIDs left the source: ask it by UID SEARCH. */
    let verifyBySearch = false;
    /** MOVE or COPY returned success: whatever is still in the source may also be in the destination. */
    let landed = false;
    try {
      let response: Awaited<ReturnType<ImapFlow['messageMove']>>;
      if (hasCapability(client, 'MOVE') || hasCapability(client, 'IMAP4rev2')) {
        response = await client.messageMove(uidSet(uids), target, { uid: true });
        if (!response) throw new Error('server refused MOVE');
        landed = true;
      } else {
        // imapflow's own emulation expunges even when COPY failed: do the two steps by hand.
        response = await client.messageCopy(uidSet(uids), target, { uid: true });
        if (!response) throw new Error('server refused COPY');
        landed = true;
        verifyBySearch = true;
        try {
          await guardedExpunge(client, { accountId: first.accountId, folder: first.folder }, uids);
        } catch (error) {
          log.warn('copy succeeded but the source copies were not removed', { error: String(error) });
        }
      }
      uidMap = response.uidMap;
      if (!uidMap || uids.some((uid) => !uidMap?.has(uid))) verifyBySearch = true;
    } catch (error) {
      log.warn('move failed, classifying by search', { error: String(error) });
      verifyBySearch = true;
      uidMap = undefined;
    }
    let movedUids: number[] = uids;
    if (verifyBySearch) {
      const remaining = await client.search({ uid: uidSet(uids) }, { uid: true }).catch(() => null);
      movedUids = classifyMoveBySearch({
        requested: uids,
        remaining: Array.isArray(remaining) ? remaining : null,
        presentBefore: new Set(uids),
      }).moved;
      const left = uids.length - movedUids.length;
      if (left > 0 && landed)
        out.warnings.push(
          `${left} message(s) copied to ${target} but still in ${first.folder}: possibly in both folders, sync ${target}`,
        );
    }
    const movedSet = new Set(movedUids);
    for (const ref of verified) {
      if (movedSet.has(ref.uid))
        result.moved.push({ ref, identity: identityOf(ref), newUid: uidMap?.get(ref.uid) ?? null });
      else out.failed.push({ ref, reason: 'not_moved' });
    }
    return result;
  } finally {
    lock.release();
  }
}
