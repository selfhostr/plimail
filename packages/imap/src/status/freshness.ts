// The folder STATUS freshness check (specs/api/system.md#systemhealth): every folder of an account must have
// a successful STATUS younger than the bound its measured cadence allows. Counts that nothing refreshes any
// more look fine in the UI while new mail goes unseen, so this is asserted, logged and shown in /api/health.
import type { Logger } from '@plimail/core';
import { folderStaleMs, STATUS_STALE_MS, type StatusCadence } from '../sync/counts.ts';
import { type FolderState, isInbox } from './rules.ts';

/** How often the check runs. */
export const FRESHNESS_CHECK_MS = 60_000;
/** Nothing is judged before this long after the watch started (or the bound, when longer). */
export const FRESHNESS_GRACE_MS = 10 * 60_000;
/** INBOX is asked every cycle: three measured cycles. */
export const INBOX_BOUND_CYCLES = 3;
/** Another folder is asked once per rotation: two measured rotations. */
export const ROTATION_BOUND_ROTATIONS = 2;

export type StatusFreshness = {
  folders: number;
  stale: number;
  neverObserved: number;
  /** Age of the oldest last successful STATUS; null when no folder has one. */
  oldestAgeMs: number | null;
  /** The bound of the rotating folders. */
  boundMs: number;
};

/**
 * How old a folder's last successful STATUS may be on a healthy account. Unlike the counts' allowance (rule 76)
 * it does not shrink when the rotation stalls: it says how long a working scheduler takes to come back to the
 * folder, and a stalled one shows here as folders going past it.
 */
export function statusBoundMs(
  path: string,
  selectableFolders: number,
  cadence: StatusCadence | null,
): number {
  if (isInbox(path))
    return cadence ? Math.max(STATUS_STALE_MS, INBOX_BOUND_CYCLES * cadence.cycleMs) : STATUS_STALE_MS;
  const fixed = folderStaleMs(selectableFolders);
  return cadence ? Math.max(fixed, ROTATION_BOUND_ROTATIONS * cadence.rotationMs) : fixed;
}

/**
 * One account's freshness. A folder is judged from `since` (when the watch started, or first saw the folder,
 * whichever is later), so samples from before a restart and a folder just created are not stale yet.
 */
export function statusFreshness(
  folders: FolderState[],
  cadence: StatusCadence | null,
  since: (folder: FolderState) => number,
  now: number,
): StatusFreshness {
  let stale = 0;
  let neverObserved = 0;
  let oldest: number | null = null;
  for (const f of folders) {
    const at = f.server ? f.server.at.getTime() : null;
    if (at === null) neverObserved++;
    else if (oldest === null || at < oldest) oldest = at;
    const judgedFrom = Math.max(at ?? Number.NEGATIVE_INFINITY, since(f));
    if (now - judgedFrom > statusBoundMs(f.path, folders.length, cadence)) stale++;
  }
  return {
    folders: folders.length,
    stale,
    neverObserved,
    oldestAgeMs: oldest === null ? null : Math.max(0, now - oldest),
    boundMs: Math.round(statusBoundMs('', folders.length, cadence)),
  };
}

export type FreshnessWatchDeps = {
  accounts: () => Iterable<string>;
  /** The selectable folders the account syncs (those the user left out are not asked STATUS). */
  folders: (accountId: string) => Promise<FolderState[]>;
  cadence: (accountId: string) => StatusCadence | null;
  log: Pick<Logger, 'warn' | 'info'>;
  intervalMs?: number;
  now?: () => number;
};

type Watched = {
  since: number;
  /** When each folder (by id) was first seen. */
  seen: Map<string, number>;
  last: StatusFreshness | null;
};

export class StatusFreshnessWatch {
  private readonly deps: FreshnessWatchDeps;
  private readonly now: () => number;
  private readonly watched = new Map<string, Watched>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;

  constructor(deps: FreshnessWatchDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.checkAll(), this.deps.intervalMs ?? FRESHNESS_CHECK_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** The last check of the account; undefined before the first one. */
  freshness(accountId: string): StatusFreshness | undefined {
    const last = this.watched.get(accountId)?.last;
    return last ? { ...last } : undefined;
  }

  forget(accountId: string): void {
    this.watched.delete(accountId);
  }

  /** One pass over every running account; a pass still running is joined, never doubled. */
  checkAll(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      const ids = new Set(this.deps.accounts());
      for (const id of [...this.watched.keys()]) if (!ids.has(id)) this.watched.delete(id);
      for (const id of ids) await this.check(id);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async check(accountId: string): Promise<void> {
    const now = this.now();
    let w = this.watched.get(accountId);
    if (!w) {
      w = { since: now, seen: new Map(), last: null };
      this.watched.set(accountId, w);
    }
    let folders: FolderState[];
    try {
      folders = await this.deps.folders(accountId);
    } catch (err) {
      this.deps.log.warn({ err, accountId }, 'folder status freshness: cannot read the folders');
      return;
    }
    // the account was stopped while its folders were read
    if (this.watched.get(accountId) !== w) return;
    const ids = new Set(folders.map((f) => f.id));
    for (const id of [...w.seen.keys()]) if (!ids.has(id)) w.seen.delete(id);
    for (const f of folders) if (!w.seen.has(f.id)) w.seen.set(f.id, now);
    const cadence = this.deps.cadence(accountId);
    const graceEnd = w.since + FRESHNESS_GRACE_MS;
    const result = statusFreshness(
      folders,
      cadence,
      // inside the grace every folder is judged from its end at the earliest: nothing is stale yet
      (f) => Math.max(w.seen.get(f.id) ?? now, now < graceEnd ? now : w.since),
      now,
    );
    const before = w.last?.stale ?? 0;
    w.last = result;
    if (result.stale > 0 && before === 0) {
      this.deps.log.warn(
        { accountId, ...result, cadence, signal: 'status_stale' },
        'folder status: folders without a recent successful STATUS',
      );
    } else if (result.stale === 0 && before > 0) {
      this.deps.log.info({ accountId }, 'folder status: every folder has a recent successful STATUS again');
    }
  }
}
