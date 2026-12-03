// Folder counts and the "does this folder need a sync" decision, driven by a STATUS poll.
// Counts derived from our own cached rows are a cache: they are shown as a fallback, never
// as proof that the folder is in sync. Equal counts cannot prove equal UID sets.

export const STATUS_INTERVAL_MS = 60_000;
/** INBOX plus (batch - 1) rotating folders are polled per cycle. */
export const STATUS_FOLDER_BATCH = 6;
/** Freshness allowance for a folder polled every cycle (INBOX): three cycles. */
export const STATUS_STALE_MS = 180_000;
/** How often the UID set is re-read even when everything else agrees. */
export const MEMBERSHIP_CHECK_INTERVAL_MS = 15 * 60_000;

export type FolderStatus = {
  messages: number;
  unseen: number;
  uidNext: number;
  uidValidity: number;
  /** null when the server does not support CONDSTORE. */
  highestModSeq: bigint | null;
};

/** What the last completed sync of the folder recorded. */
export type SyncCheckpoint = {
  syncedAt: number | null;
  uidValidity: number | null;
  uidNext: number | null;
  highestModSeq: bigint | null;
  /** When the UID set was last read in full and reconciled with the cache. */
  lastMembershipCheckAt: number | null;
};

export type CachedCounts = { total: number; unread: number };

function isCount(n: unknown): n is number {
  return Number.isSafeInteger(n) && (n as number) >= 0;
}

/** A partial STATUS answer must never be read as an empty folder. */
export function isValidFolderStatus(s: unknown): s is FolderStatus {
  if (typeof s !== 'object' || s === null) return false;
  const v = s as Record<string, unknown>;
  return (
    isCount(v.messages) &&
    isCount(v.unseen) &&
    (v.unseen as number) <= (v.messages as number) &&
    Number.isSafeInteger(v.uidNext) &&
    (v.uidNext as number) > 0 &&
    Number.isSafeInteger(v.uidValidity) &&
    (v.uidValidity as number) > 0 &&
    (v.highestModSeq === null || typeof v.highestModSeq === 'bigint')
  );
}

export function membershipCheckDue(lastCheckAt: number | null, now: number): boolean {
  return lastCheckAt === null || now - lastCheckAt >= MEMBERSHIP_CHECK_INTERVAL_MS;
}

export type NeedsSyncReason =
  | 'never-synced'
  | 'uidvalidity-changed'
  | 'uidnext-changed'
  | 'counts-differ'
  | 'modseq-changed'
  | 'membership-check-due';

/** Why a sync should be queued after a STATUS poll, or null when none is needed yet. */
export function folderNeedsSync(
  checkpoint: SyncCheckpoint,
  cached: CachedCounts,
  status: FolderStatus,
  now: number,
): NeedsSyncReason | null {
  if (checkpoint.syncedAt === null) return 'never-synced';
  if (checkpoint.uidValidity !== status.uidValidity) return 'uidvalidity-changed';
  if (checkpoint.uidNext !== status.uidNext) return 'uidnext-changed';
  if (cached.total !== status.messages || cached.unread !== status.unseen) return 'counts-differ';
  if (status.highestModSeq !== null && checkpoint.highestModSeq !== status.highestModSeq)
    return 'modseq-changed';
  // UIDNEXT cannot see expunges, and equal counts cannot prove equal UID sets: an expunge
  // plus an arrival leaves both unchanged. Re-read the membership periodically, CONDSTORE or not.
  return membershipCheckDue(checkpoint.lastMembershipCheckAt, now) ? 'membership-check-due' : null;
}

/**
 * Staleness allowance for a folder outside INBOX. Those are visited once per rotation, so a
 * fixed allowance would mark healthy folders stale as soon as an account has more folders
 * than one batch. Derived from the rotation, with 50% slack for a slow cycle.
 */
export function folderStaleMs(selectableFolders: number): number {
  const rotating = Math.max(1, STATUS_FOLDER_BATCH - 1);
  const others = Math.max(0, (Number.isFinite(selectableFolders) ? selectableFolders : 0) - 1);
  const cycles = Math.max(1, Math.ceil(others / rotating));
  return Math.max(STATUS_STALE_MS, cycles * STATUS_INTERVAL_MS * 1.5);
}

/**
 * The STATUS cadence the scheduler measured for one account (`StatusScheduler.cadence`): a poll-only account
 * runs its cycles on its sync tick, a slow server stretches them, so the 60 s of `STATUS_INTERVAL_MS` is only
 * a floor. Null until two rotation cycles were seen (the fixed allowances apply meanwhile).
 */
export type StatusCadence = {
  /** Smoothed time between the starts of two rotation cycles. */
  cycleMs: number;
  /** Time to visit every non-INBOX folder once at that pace. */
  rotationMs: number;
  /** End of the last rotation cycle that observed at least one folder. */
  lastCycleAt: number;
};

/** A healthy rotation may take this many times its measured period before a folder is called stale. */
export const ROTATION_SLACK = 2;
/** The rotation counts as stalled after this many measured cycles without one observing a folder. */
export const STALL_CYCLES = 3;

/** INBOX's allowance, or the one of a rotation that stalled: three measured cycles, at least 180 s. */
const cyclesAllowanceMs = (cadence: StatusCadence): number =>
  Math.max(STATUS_STALE_MS, STALL_CYCLES * cadence.cycleMs);

/** No rotation cycle observed a folder for `STALL_CYCLES` measured cycles: nothing refreshes the counts. */
export function rotationStalled(cadence: StatusCadence, now: number): boolean {
  return now - cadence.lastCycleAt > cyclesAllowanceMs(cadence);
}

/**
 * Rule 76 with the measured cadence. Without one: the fixed allowances (`STATUS_STALE_MS`, `folderStaleMs`).
 * With one, while the rotation goes on: INBOX (asked every cycle) gets three measured cycles, other folders
 * `ROTATION_SLACK` measured rotations, never less than the fixed allowance. Once the rotation stalls, every
 * folder gets only the three cycles: counts that nothing refreshes any more turn stale within minutes,
 * instead of after the long allowance a healthy 24-folder rotation needs.
 */
export function folderAllowanceMs(
  path: string,
  selectableFolders: number,
  cadence: StatusCadence | null,
  now: number,
): number {
  const inbox = path.toUpperCase() === 'INBOX';
  const fixed = inbox ? STATUS_STALE_MS : folderStaleMs(selectableFolders);
  if (!cadence) return fixed;
  if (inbox || rotationStalled(cadence, now)) return cyclesAllowanceMs(cadence);
  return Math.max(fixed, ROTATION_SLACK * cadence.rotationMs);
}

/** The last good STATUS sample. A failed attempt keeps it and records `lastError`. */
export type ServerCountsSample = { total: number; unread: number; observedAt: number };

export type ServedCounts = {
  /** Server numbers, or null when no STATUS sample exists: never our own row count. */
  total: number | null;
  unread: number | null;
  cachedTotal: number;
  cachedUnread: number;
  countsKnown: boolean;
  countsStale: boolean;
};

export function servedFolderCounts(
  input: {
    path: string;
    server: ServerCountsSample | null;
    lastError: string | null;
    cached: CachedCounts;
    selectableFolders: number;
    cadence?: StatusCadence | null;
  },
  now: number,
): ServedCounts {
  const { server } = input;
  const staleMs = folderAllowanceMs(input.path, input.selectableFolders, input.cadence ?? null, now);
  return {
    total: server ? server.total : null,
    unread: server ? server.unread : null,
    cachedTotal: input.cached.total,
    cachedUnread: input.cached.unread,
    countsKnown: server !== null,
    countsStale: server === null || input.lastError !== null || now - server.observedAt > staleMs,
  };
}
