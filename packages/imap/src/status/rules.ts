/** Pure rules of SPEC section 9. Nothing here touches IMAP or the database. */

import {
  folderAllowanceMs,
  folderNeedsSync as planNeedsSync,
  STATUS_FOLDER_BATCH,
  STATUS_INTERVAL_MS,
  type StatusCadence,
} from '../sync/counts.ts';

// The interval, batch, staleness and membership constants and the needs-sync decision live in
// sync/counts.ts; this file adapts the folder row to them and adds the cycle rules.
export const STATUS_TIMEOUT_MS = 10_000;
export const MAX_SYNCS_QUEUED_PER_CYCLE = 2;
export const FORCED_REFRESH_DELAY_MS = 5_000;
/**
 * A prompt refresh (new mail, a read or star change) waits this long, so a burst of changes shares one
 * STATUS round, and runs at most once per `PROMPT_MIN_GAP_MS` per account. It asks only INBOX and the
 * touched folders, so the unread counter follows within a second or two instead of 5 to 15.
 */
export const PROMPT_REFRESH_DELAY_MS = 150;
export const PROMPT_MIN_GAP_MS = 1_000;
const MAX_ACCOUNT_BACKOFF_MS = 600_000;
const MAX_FOLDER_BACKOFF_MS = 15 * 60_000;

/** What a valid STATUS answer carries. UIDs and modseq stay strings: they can exceed 2^53. */
export type StatusSample = {
  messages: number;
  unseen: number;
  uidNext: string;
  uidValidity: string;
  highestModseq: string | null;
};

/** The state of one folder row, as the status code needs it. */
export type FolderState = {
  id: string;
  path: string;
  cachedTotal: number | null;
  cachedUnread: number | null;
  attemptedAt: Date | null;
  /** Last sample taken from the server. Null until one was observed. */
  server: { total: number; unread: number; at: Date } | null;
  statusError: string | null;
  checkpoint: { uidNext: string | null; uidValidity: string | null; modseq: string | null; at: Date | null };
};

export const isInbox = (path: string): boolean => path.toUpperCase() === 'INBOX';

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const isUid = (n: unknown): n is number | bigint =>
  (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) || (typeof n === 'bigint' && n > 0n);

/** Rule 72: a STATUS answer that disagrees with itself is rejected, never stored as "empty". */
export function validateStatus(raw: {
  messages?: unknown;
  unseen?: unknown;
  uidNext?: unknown;
  uidValidity?: unknown;
  highestModseq?: unknown;
}): StatusSample | null {
  if (!isCount(raw.messages) || !isCount(raw.unseen) || raw.unseen > raw.messages) return null;
  if (!isUid(raw.uidNext) || !isUid(raw.uidValidity)) return null;
  const modseq = raw.highestModseq;
  return {
    messages: raw.messages,
    unseen: raw.unseen,
    uidNext: String(raw.uidNext),
    uidValidity: String(raw.uidValidity),
    highestModseq: typeof modseq === 'bigint' || typeof modseq === 'number' ? String(modseq) : null,
  };
}

/**
 * Rule 73. Equal counts prove nothing (an expunge and an arrival cancel out), and UIDNEXT cannot see
 * expunges or flag changes, so a checkpoint older than 15 minutes always asks for a re-check.
 */
export function folderRowNeedsSync(folder: FolderState, sample: StatusSample, now: Date): boolean {
  const c = folder.checkpoint;
  const at = c.at?.getTime() ?? null;
  return (
    planNeedsSync(
      {
        syncedAt: at,
        uidValidity: c.uidValidity === null ? null : Number(c.uidValidity),
        uidNext: c.uidNext === null ? null : Number(c.uidNext),
        highestModSeq: c.modseq === null ? null : BigInt(c.modseq),
        // The checkpoint is written only after a complete reconcile, so it is the membership check.
        lastMembershipCheckAt: at,
      },
      { total: folder.cachedTotal ?? -1, unread: folder.cachedUnread ?? -1 },
      {
        messages: sample.messages,
        unseen: sample.unseen,
        uidNext: Number(sample.uidNext),
        uidValidity: Number(sample.uidValidity),
        highestModSeq: sample.highestModseq === null ? null : BigInt(sample.highestModseq),
      },
      now.getTime(),
    ) !== null
  );
}

export function countsDisagree(folder: FolderState, sample: StatusSample): boolean {
  return folder.cachedTotal !== sample.messages || folder.cachedUnread !== sample.unseen;
}

/** Rule 73: 60s * 2^(n-1), exponent capped at 4, at most 15 minutes. */
export function folderRetryBackoffMs(failures: number): number {
  if (failures < 1) return 0;
  return Math.min(MAX_FOLDER_BACKOFF_MS, 60_000 * 2 ** Math.min(failures - 1, 4));
}

/** Rule 75: next check of an account after `failures` consecutive failed cycles. */
export function accountBackoffMs(failures: number): number {
  if (failures < 1) return STATUS_INTERVAL_MS;
  return Math.min(MAX_ACCOUNT_BACKOFF_MS, 60_000 * 2 ** Math.min(failures - 1, 4));
}

/** Rule 76, with the cadence the scheduler measured when there is one. */
export const staleAfterMs = (
  path: string,
  selectableCount: number,
  cadence: StatusCadence | null = null,
  now = Date.now(),
): number => folderAllowanceMs(isInbox(path) ? 'INBOX' : path, selectableCount, cadence, now);

export type PublicFolderCounts = {
  total_count: number | null;
  unread_count: number | null;
  counts_known: boolean;
  counts_stale: boolean;
  cached_total_count: number | null;
  cached_unread_count: number | null;
};

/**
 * Rule 76. `total_count`/`unread_count` are the SERVER numbers. The cached row counts are exposed
 * under their own names and are never used to fill in a missing server number.
 */
export function publicFolderCounts(
  folder: FolderState,
  selectableCount: number,
  now: Date,
  cadence: StatusCadence | null = null,
): PublicFolderCounts {
  const s = folder.server;
  const known = s !== null;
  const stale =
    !known ||
    folder.statusError !== null ||
    now.getTime() - s.at.getTime() > staleAfterMs(folder.path, selectableCount, cadence, now.getTime());
  return {
    total_count: s?.total ?? null,
    unread_count: s?.unread ?? null,
    counts_known: known,
    counts_stale: stale,
    cached_total_count: folder.cachedTotal,
    cached_unread_count: folder.cachedUnread,
  };
}

/**
 * Rule 71 order: INBOX, then the folders a change touched, then `batch - 1` folders of the rotation by
 * oldest attempt (never attempted first). The touched folders (at most `batch`) come on top of the
 * rotation instead of taking its slots: with steady activity they would otherwise fill every cycle and
 * the quiet folders would never be observed, well past the allowance of rule 76.
 */
export function pickCycleFolders(
  folders: FolderState[],
  changed: ReadonlySet<string>,
  batch = STATUS_FOLDER_BATCH,
  /** A prompt cycle: INBOX and the touched folders, no rotation. */
  narrow = false,
): FolderState[] {
  const inbox = folders.filter((f) => isInbox(f.path));
  const touched = folders.filter((f) => !isInbox(f.path) && changed.has(f.path)).slice(0, batch);
  if (narrow) return [...inbox, ...touched];
  const taken = new Set(touched.map((f) => f.path));
  const rest = folders
    .filter((f) => !isInbox(f.path) && !taken.has(f.path))
    .sort((a, b) => (a.attemptedAt?.getTime() ?? -Infinity) - (b.attemptedAt?.getTime() ?? -Infinity))
    .slice(0, Math.max(0, batch - 1));
  return [...inbox, ...touched, ...rest];
}

/** Rule 73: folders whose cached counts disagree first, then least recently attempted. */
export function orderSyncCandidates(
  candidates: { folder: FolderState; sample: StatusSample }[],
): { folder: FolderState; sample: StatusSample }[] {
  return [...candidates].sort((a, b) => {
    const da = countsDisagree(a.folder, a.sample) ? 0 : 1;
    const db = countsDisagree(b.folder, b.sample) ? 0 : 1;
    if (da !== db) return da - db;
    return (a.folder.attemptedAt?.getTime() ?? -Infinity) - (b.folder.attemptedAt?.getTime() ?? -Infinity);
  });
}
