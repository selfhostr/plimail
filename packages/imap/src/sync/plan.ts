// The decision core of folder sync: pure functions over plain data, no network, no database.
//
// A sync runs in two steps:
//   1. planSyncQueries(cache, SELECT result, capabilities) says which IMAP commands to run.
//   2. planFolderSync(..., answers) turns their answers into a plan: rows to delete, flags to
//      update, UID batches whose headers to fetch, and the checkpoint to record afterwards.
//      When the answers cannot account for the server's message count it returns
//      'need-membership': run UID SEARCH ALL and call it again with `allUids`.
//
// The checkpoint in `next` is only true once every part of the plan has been applied. It must
// not be recorded after a partial run: a modseq watermark advanced past messages that were
// never fetched would make every later sync skip them.

import { membershipCheckDue } from './counts.ts';
import {
  batchNewestFirst,
  formatRanges,
  formatUidSet,
  normalizeRanges,
  parseUidSet,
  rangesFromUids,
  rangesHas,
  toRanges,
  type Uid,
  type UidRange,
} from './uidSet.ts';

export type CachedMessage = {
  readonly flags: readonly string[];
  readonly modseq: bigint | null;
  /** When the row was written. A row written at or after the sync's `now` is never pruned. */
  readonly writtenAt?: number;
};

export type CachedFolder = {
  /** Epoch the cached rows belong to; null when nothing was ever cached. */
  readonly uidValidity: number | null;
  /** UIDNEXT recorded by the last completed sync; null when no sync of this epoch completed. */
  readonly uidNext: number | null;
  /** HIGHESTMODSEQ recorded by the last completed sync, null without CONDSTORE. */
  readonly highestModSeq: bigint | null;
  /** When the UID set was last read in full and reconciled with the cache. */
  readonly lastMembershipCheckAt: number | null;
  readonly messages: ReadonlyMap<Uid, CachedMessage>;
};

/** SELECT (or STATUS) result. `exists` must be the count in force when the answers were read. */
export type ServerFolder = {
  uidValidity: number;
  uidNext: number;
  exists: number;
  /** null when the server does not report CONDSTORE HIGHESTMODSEQ. */
  highestModSeq: bigint | null;
};

export type ServerCapabilities = { condstore: boolean; qresync: boolean };

export type SyncOptions = {
  /** Headers fetched per UID FETCH, newest first. */
  batchSize: number;
  /** Without a usable modseq, flags of this many newest cached messages are re-read each sync. */
  flagWindow: number;
  /** ...and of the whole folder on a membership check, when it holds at most this many. */
  fullFlagScanMax: number;
  /**
   * Without a usable modseq, with a `FlagResyncState`: the newest this many cached messages are re-read
   * every `recentFlagEveryMs` (SPEC 42.8, the 5000-UID window), and the whole folder, this many at a
   * time from the newest down, one slice per sync, every `fullFlagEveryMs`.
   */
  flagSlice?: number;
  recentFlagEveryMs?: number;
  fullFlagEveryMs?: number;
};

export const FLAG_RESYNC_DEFAULTS = {
  flagSlice: 5000,
  recentFlagEveryMs: 10 * 60_000,
  fullFlagEveryMs: 6 * 60 * 60_000,
} as const;

export const DEFAULT_SYNC_OPTIONS: SyncOptions = {
  batchSize: 100,
  flagWindow: 50,
  fullFlagScanMax: 2000,
  ...FLAG_RESYNC_DEFAULTS,
};

/**
 * Where the flag resync of a folder without a usable modseq stands. Kept in memory by the caller and
 * replaced by `SyncQueries.flagResync` once a sync completes; lost on restart, which only starts over.
 */
export type FlagResyncState = {
  /** When the newest `flagSlice` messages were last re-read. */
  recentAt: number | null;
  /** A full pass in progress: the next slice holds the cached UIDs below this one. */
  fullBelow: Uid | null;
  /** When the last full pass started; null when none did. */
  fullAt: number | null;
};

export const NO_FLAG_RESYNC: FlagResyncState = { recentAt: null, fullBelow: null, fullAt: null };

export type ResetReason =
  | 'uidvalidity-changed'
  | 'uidvalidity-unknown'
  | 'modseq-regressed'
  | 'uidnext-regressed';

export type SyncQueries = {
  /** 'initial' while no sync of the current epoch has completed. */
  mode: 'initial' | 'incremental';
  /** Non-null: every cached row is void. Log it loudly; it should be rare. */
  resetReason: ResetReason | null;
  /** Whether the server's modseq is usable for this folder. */
  condstore: boolean;
  /** Run UID FETCH 1:* (FLAGS) (CHANGEDSINCE <n>), with the VANISHED modifier when `vanished`. */
  changedSince: bigint | null;
  vanished: boolean;
  /** Run UID SEARCH UID <lo>:<hi>: UIDs allocated since the last sync. Never an open `n:*`. */
  searchNew: UidRange | null;
  /** Run UID FETCH <set> (FLAGS) when no modseq baseline covers the flags. */
  flagScan: string | null;
  /** Run UID SEARCH ALL. */
  searchAll: boolean;
  /** The flag resync state to keep once this sync completes; null: nothing to record. */
  flagResync: FlagResyncState | null;
};

const EMPTY_CACHE: CachedFolder = {
  uidValidity: null,
  uidNext: null,
  highestModSeq: null,
  lastMembershipCheckAt: null,
  messages: new Map(),
};

function resetReason(cached: CachedFolder, server: ServerFolder): ResetReason | null {
  if (cached.uidValidity === null) return cached.messages.size > 0 ? 'uidvalidity-unknown' : null;
  if (cached.uidValidity !== server.uidValidity) return 'uidvalidity-changed';
  // Within one epoch both only ever grow. A server that goes back was restored or rebuilt
  // without bumping UIDVALIDITY, so nothing cached about it can be trusted.
  if (server.highestModSeq !== null) {
    if (cached.highestModSeq !== null && server.highestModSeq < cached.highestModSeq)
      return 'modseq-regressed';
    // A row can be newer than the watermark when a sync wrote it and stopped before its
    // checkpoint. The server going back below it is a regression all the same. This assumes
    // syncs of one folder are serialized, so no row is fetched after the SELECT it is held to.
    for (const m of cached.messages.values()) {
      if (m.modseq !== null && m.modseq > server.highestModSeq) return 'modseq-regressed';
    }
  }
  if (cached.uidNext !== null && server.uidNext < cached.uidNext) return 'uidnext-regressed';
  return null;
}

function effectiveCache(cached: CachedFolder, reason: ResetReason | null): CachedFolder {
  return reason === null ? cached : EMPTY_CACHE;
}

export function planSyncQueries(
  cached: CachedFolder,
  server: ServerFolder,
  caps: ServerCapabilities,
  now: number,
  options: SyncOptions = DEFAULT_SYNC_OPTIONS,
  /** Without it, only the newest `flagWindow` flags are re-read (and all on a small membership check). */
  flagState?: FlagResyncState,
): SyncQueries {
  const reason = resetReason(cached, server);
  const cache = effectiveCache(cached, reason);
  const complete = cache.uidNext !== null;
  const condstore = caps.condstore && server.highestModSeq !== null;
  const known = cache.messages.size;

  const usableModseq = condstore && complete && cache.highestModSeq !== null;
  const changedSince =
    usableModseq && (server.highestModSeq as bigint) > (cache.highestModSeq as bigint)
      ? cache.highestModSeq
      : null;

  // Asked even with CONDSTORE: new mail must not depend on the server honouring CHANGEDSINCE.
  const searchNew: UidRange | null =
    complete && server.uidNext > (cache.uidNext as number)
      ? [cache.uidNext as number, server.uidNext - 1]
      : null;

  const searchAll = complete
    ? membershipCheckDue(cache.lastMembershipCheckAt, now) || (known === 0 && server.exists > 0)
    : server.exists > 0 || known > 0;

  let flagScan: string | null = null;
  let flagResync: FlagResyncState | null = null;
  if (known > 0 && !usableModseq) {
    const uids = [...cache.messages.keys()].sort((a, b) => b - a);
    const all = searchAll && known <= options.fullFlagScanMax;
    if (all) {
      flagScan = formatUidSet(uids);
      if (flagState) flagResync = { recentAt: now, fullBelow: null, fullAt: now };
    } else if (flagState) {
      ({ flagScan, flagResync } = flagResyncScan(uids, flagState, now, options));
    } else {
      flagScan = formatUidSet(uids.slice(0, options.flagWindow));
    }
  }

  return {
    mode: complete ? 'incremental' : 'initial',
    resetReason: reason,
    condstore,
    changedSince,
    vanished: changedSince !== null && caps.qresync,
    searchNew,
    flagScan,
    searchAll,
    flagResync,
  };
}

/** The range from the lowest to the highest of `uids` (newest first): short on the wire however sparse. */
function spanOf(uids: readonly Uid[]): UidRange {
  return [uids[uids.length - 1] as Uid, uids[0] as Uid];
}

/**
 * Flags without a usable modseq: the newest `flagWindow` every sync; the newest `flagSlice` every
 * `recentFlagEveryMs`; and every `fullFlagEveryMs` a full pass, one slice per sync from the newest down.
 * Each slice is a UID range, so a scan never names thousands of UIDs one by one.
 */
function flagResyncScan(
  uids: readonly Uid[],
  state: FlagResyncState,
  now: number,
  options: SyncOptions,
): { flagScan: string; flagResync: FlagResyncState } {
  const { flagSlice, recentFlagEveryMs, fullFlagEveryMs } = { ...FLAG_RESYNC_DEFAULTS, ...options };
  const slice = Math.max(options.flagWindow, flagSlice);
  // a clock gone back counts as due, rather than waiting for it to catch up
  const fullDue = state.fullAt === null || now - state.fullAt >= fullFlagEveryMs || now < state.fullAt;
  if (state.fullBelow !== null || fullDue) {
    const below = state.fullBelow;
    const rest = below === null ? uids : uids.filter((u) => u < below);
    if (rest.length > 0) {
      const part = rest.slice(0, slice);
      const done = part.length === rest.length;
      const newest = uids.slice(0, options.flagWindow);
      // the newest stay fresh while a pass walks down the folder
      const scan = formatRanges(
        normalizeRanges(below === null ? [spanOf(part)] : [spanOf(part), spanOf(newest)]),
      );
      return {
        flagScan: scan,
        flagResync: {
          recentAt: below === null ? now : state.recentAt,
          fullBelow: done ? null : (part[part.length - 1] as Uid),
          fullAt: below === null ? now : state.fullAt,
        },
      };
    }
    // the rows below the cursor are gone: the pass is over
    state = { ...state, fullBelow: null };
  }
  const recentDue =
    state.recentAt === null || now - state.recentAt >= recentFlagEveryMs || now < state.recentAt;
  if (recentDue)
    return {
      flagScan: formatRanges([spanOf(uids.slice(0, slice))]),
      flagResync: { ...state, recentAt: now },
    };
  return { flagScan: formatUidSet(uids.slice(0, options.flagWindow)), flagResync: state };
}

export type ServerMessage = { uid: Uid; flags: readonly string[]; modseq: bigint | null };

export type SyncAnswers = {
  /** Answer to `changedSince`. */
  changed?: readonly ServerMessage[];
  /** VANISHED (EARLIER) set, answer to `vanished`. May name UIDs never cached. */
  vanished?: string | readonly Uid[];
  /** Answer to `searchNew`. */
  newUids?: readonly Uid[];
  /** Answer to `flagScan`. */
  flags?: readonly ServerMessage[];
  /** UID SEARCH ALL, read while `server.exists` was in force. */
  allUids?: readonly Uid[];
};

export type FlagUpdate = { uid: Uid; flags: readonly string[]; modseq: bigint | null };

export type SyncCheckpointState = Omit<CachedFolder, 'messages'> & { uidValidity: number; uidNext: number };

export type SyncPlan = {
  kind: 'plan';
  mode: 'initial' | 'incremental';
  /** Drop every cached row of the folder before anything else. */
  resetCache: boolean;
  resetReason: ResetReason | null;
  /** Cached rows the server no longer holds, ascending. */
  deleteUids: Uid[];
  flagUpdates: FlagUpdate[];
  /** UID FETCH batches for headers, flags and modseq, newest first. */
  fetchBatches: Array<{ set: string; uids: Uid[] }>;
  /** True only when the full UID set was read and reconciled. Equal counts never set it. */
  membershipVerified: boolean;
  /** Checkpoint to record once the whole plan has been applied. */
  next: SyncCheckpointState;
};

export type PlanResult =
  | SyncPlan
  | { kind: 'need-membership'; reason: 'count-mismatch' | 'flag-scan-missing-uids' }
  | { kind: 'retry'; reason: 'membership-inconsistent' };

function sameFlags(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((f, i) => f === y[i]);
}

function assertUid(uid: Uid, what: string): void {
  if (!Number.isInteger(uid) || uid < 1 || uid > 0xffffffff)
    throw new Error(`Invalid UID in ${what}: ${uid}`);
}

function requireAnswer<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`Sync answer missing: ${name}`);
  return value;
}

export function planFolderSync(input: {
  cached: CachedFolder;
  server: ServerFolder;
  queries: SyncQueries;
  answers: SyncAnswers;
  /** Taken after the SELECT and before UID SEARCH ALL. */
  now: number;
  options?: SyncOptions;
}): PlanResult {
  const { server, queries, answers, now } = input;
  const options = input.options ?? DEFAULT_SYNC_OPTIONS;
  const cache = effectiveCache(input.cached, queries.resetReason);
  const known = cache.messages;

  // A missing answer is a caller bug. Treating it as "nothing changed" would hide mail.
  const changed = queries.changedSince !== null ? requireAnswer(answers.changed, 'changed') : [];
  // VANISHED is an explicit statement from the server, trusted whenever it is given (a QRESYNC
  // SELECT can carry one). It is not required: the count check catches expunges it would report.
  const vanished = answers.vanished !== undefined ? toRanges(answers.vanished) : [];
  const newUids = queries.searchNew ? requireAnswer(answers.newUids, 'newUids') : [];
  const scanned = queries.flagScan !== null ? requireAnswer(answers.flags, 'flags') : [];
  if (queries.searchAll) requireAnswer(answers.allUids, 'allUids');

  let membership: Set<Uid> | null = null;
  if (answers.allUids !== undefined) {
    membership = new Set(answers.allUids);
    for (const uid of membership) assertUid(uid, 'UID SEARCH ALL');
    // The set must describe the same mailbox as `exists` and `uidNext`. Pruning against a set
    // read while the mailbox moved would delete rows for mail that is still there.
    const tooHigh = [...membership].some((uid) => uid >= server.uidNext);
    if (membership.size !== answers.allUids.length || membership.size !== server.exists || tooHigh) {
      return { kind: 'retry', reason: 'membership-inconsistent' };
    }
  }

  const gone = (uid: Uid): boolean =>
    rangesHas(vanished, uid) || (membership !== null && !membership.has(uid));

  // A row written while this sync ran (a message moved in by the user) is newer than the UID
  // set and is kept. Older rows missing from the set are gone, including rows at or above
  // UIDNEXT left behind by an interrupted sync on a server that has since gone back.
  const deleteUids: Uid[] = [];
  for (const [uid, m] of known) {
    const olderThanSet = m.writtenAt === undefined || m.writtenAt < now;
    if (rangesHas(vanished, uid) || (gone(uid) && olderThanSet)) {
      deleteUids.push(uid);
    }
  }
  deleteUids.sort((a, b) => a - b);
  const deleted = new Set(deleteUids);

  const fetch = new Set<Uid>();
  const flagUpdates = new Map<Uid, FlagUpdate>();
  const consider = (msg: ServerMessage, what: string): void => {
    assertUid(msg.uid, what);
    if (gone(msg.uid)) return;
    const mine = deleted.has(msg.uid) ? undefined : known.get(msg.uid);
    if (!mine) {
      fetch.add(msg.uid);
      return;
    }
    // A late answer must not overwrite newer state: modseq orders changes within an epoch.
    if (msg.modseq !== null && mine.modseq !== null && msg.modseq <= mine.modseq) return;
    if (!sameFlags(mine.flags, msg.flags))
      flagUpdates.set(msg.uid, { uid: msg.uid, flags: msg.flags, modseq: msg.modseq });
  };
  for (const msg of changed) consider(msg, 'CHANGEDSINCE answer');
  for (const msg of scanned) consider(msg, 'flag scan');

  for (const uid of newUids) {
    assertUid(uid, 'UID SEARCH answer');
    if (!known.has(uid) && !gone(uid)) fetch.add(uid);
  }
  if (membership) for (const uid of membership) if (!known.has(uid)) fetch.add(uid);

  if (!membership) {
    // A cached UID inside the scanned set that the server did not return is probably gone,
    // but one FETCH is not enough to delete on: confirm with the full UID set.
    if (queries.flagScan !== null) {
      const scanRanges = parseUidSet(queries.flagScan);
      const returned = rangesFromUids(scanned.map((m) => m.uid));
      for (const uid of known.keys()) {
        if (!deleted.has(uid) && rangesHas(scanRanges, uid) && !rangesHas(returned, uid)) {
          return { kind: 'need-membership', reason: 'flag-scan-missing-uids' };
        }
      }
    }
    // Only a disagreement is conclusive. Agreement is not proof: an expunge plus an arrival
    // leaves the count unchanged, which is why the full set is also re-read periodically.
    const expected = known.size - deleted.size + fetch.size;
    if (expected !== server.exists) return { kind: 'need-membership', reason: 'count-mismatch' };
  }

  const verified = membership !== null || server.exists === 0;
  return {
    kind: 'plan',
    mode: queries.mode,
    resetCache: queries.resetReason !== null,
    resetReason: queries.resetReason,
    deleteUids,
    flagUpdates: [...flagUpdates.values()].sort((a, b) => a.uid - b.uid),
    fetchBatches: batchNewestFirst(fetch, options.batchSize).map((uids) => ({
      set: formatUidSet(uids),
      uids,
    })),
    membershipVerified: verified,
    next: {
      uidValidity: server.uidValidity,
      uidNext: server.uidNext,
      highestModSeq: queries.condstore ? server.highestModSeq : null,
      lastMembershipCheckAt: verified ? now : cache.lastMembershipCheckAt,
    },
  };
}

/**
 * Applies a plan to an in-memory cache. `fetched` holds what the header FETCHes returned;
 * a UID the server no longer had by then is simply absent. The engine does the same against
 * the database; this is the reference it is tested against.
 */
export function applySyncPlan(
  cached: CachedFolder,
  plan: SyncPlan,
  fetched: ReadonlyMap<Uid, CachedMessage>,
): CachedFolder {
  const messages = new Map(plan.resetCache ? [] : cached.messages);
  for (const uid of plan.deleteUids) messages.delete(uid);
  for (const u of plan.flagUpdates) {
    const mine = messages.get(u.uid);
    if (mine) messages.set(u.uid, { flags: u.flags, modseq: u.modseq ?? mine.modseq });
  }
  for (const batch of plan.fetchBatches) {
    for (const uid of batch.uids) {
      const msg = fetched.get(uid);
      if (msg) messages.set(uid, msg);
    }
  }
  return { ...plan.next, messages };
}
