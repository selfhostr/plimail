/** Pure rules of SPEC section 9. Nothing here touches IMAP or the database. */

export const STATUS_INTERVAL_MS = 60_000;
export const STATUS_FOLDER_BATCH = 6;
export const STATUS_TIMEOUT_MS = 10_000;
export const STATUS_STALE_MS = 180_000;
export const MEMBERSHIP_RECHECK_MS = 15 * 60_000;
export const MAX_SYNCS_QUEUED_PER_CYCLE = 2;
export const FORCED_REFRESH_DELAY_MS = 5_000;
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
export function folderNeedsSync(folder: FolderState, sample: StatusSample, now: Date): boolean {
  const c = folder.checkpoint;
  if (!c.at) return true;
  if (c.uidValidity !== sample.uidValidity) return true;
  if (c.uidNext !== sample.uidNext) return true;
  if (countsDisagree(folder, sample)) return true;
  if (sample.highestModseq !== null && c.modseq !== sample.highestModseq) return true;
  return now.getTime() - c.at.getTime() >= MEMBERSHIP_RECHECK_MS;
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

/** Rule 76: the rotation covers 5 non-INBOX folders a cycle, so a big account needs a longer allowance. */
export function staleAfterMs(path: string, selectableCount: number): number {
  if (isInbox(path)) return STATUS_STALE_MS;
  return Math.max(STATUS_STALE_MS, Math.ceil((selectableCount - 1) / 5) * 60_000 * 1.5);
}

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
): PublicFolderCounts {
  const s = folder.server;
  const known = s !== null;
  const stale =
    !known ||
    folder.statusError !== null ||
    now.getTime() - s.at.getTime() > staleAfterMs(folder.path, selectableCount);
  return {
    total_count: s?.total ?? null,
    unread_count: s?.unread ?? null,
    counts_known: known,
    counts_stale: stale,
    cached_total_count: folder.cachedTotal,
    cached_unread_count: folder.cachedUnread,
  };
}

/** Rule 71 order: INBOX, then the folders a change touched, then the rest by oldest attempt (never first). */
export function pickCycleFolders(
  folders: FolderState[],
  changed: ReadonlySet<string>,
  batch = STATUS_FOLDER_BATCH,
): FolderState[] {
  const inbox = folders.filter((f) => isInbox(f.path));
  const touched = folders.filter((f) => !isInbox(f.path) && changed.has(f.path));
  const rest = folders
    .filter((f) => !isInbox(f.path) && !changed.has(f.path))
    .sort((a, b) => (a.attemptedAt?.getTime() ?? -Infinity) - (b.attemptedAt?.getTime() ?? -Infinity));
  return [...inbox, ...touched, ...rest].slice(0, batch);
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
