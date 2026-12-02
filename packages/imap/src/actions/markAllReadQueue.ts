import { MessageMismatchError } from '../engine/errors.ts';
import { FLAG_PUSH_MAX_ATTEMPTS, LOCAL_WINS_WINDOW_MS } from './flagPush.ts';
import type { MarkAllReadResult } from './markAllRead.ts';
import type { PendingJournal, PendingRow, PendingWrite } from './pendingJournal.ts';
import { type ActionLogger, silentLogger } from './types.ts';

/** Under the local-wins window (30 s), so a held row never sees its window lapse between two ticks. */
export const MARK_ALL_READ_TICK_MS = 10_000;

export type MarkAllReadOp = {
  accountId: string;
  folder: string;
  uidCeiling: number;
  uidValidity?: number;
  /** Rows whose read marker is older than this are not the click's and are not held. */
  since: Date;
  /** The caller's bracket: begun when the op is held, ended once the server took it or it was given up. */
  marker?: { begin(): void; end(): void };
};

export type MarkAllReadQueueHooks = {
  /** Account has a live connection (or a running poll tick) right now. */
  isConnected(accountId: string): boolean;
  /** One pass on the server, no retries of its own. Throws on failure. */
  run(op: MarkAllReadOp): Promise<MarkAllReadResult>;
  /** Restarts the local-wins window of the rows the op holds read, so no sync reverts them meanwhile. */
  hold(op: MarkAllReadOp): Promise<void>;
};

const keyOf = (op: Pick<MarkAllReadOp, 'accountId' | 'folder'>) => `${op.accountId}\u0000${op.folder}`;

/** The journal keeps the click's time: `since` is that minus the local-wins window, as `markAllRead` sets it. */
function pendingRow(op: MarkAllReadOp, attempts: number): PendingWrite {
  return {
    accountId: op.accountId,
    folder: op.folder,
    uid: null,
    uidValidity: op.uidValidity ?? null,
    messageId: null,
    addFlags: ['\\Seen'],
    removeFlags: [],
    uidCeiling: op.uidCeiling,
    attempts,
    createdAt: new Date(op.since.getTime() + LOCAL_WINS_WINDOW_MS),
  };
}

/** The op a journal row stands for (a row with a `uidCeiling`). */
export function markAllReadOpOf(row: PendingRow & { uidCeiling: number }): MarkAllReadOp {
  return {
    accountId: row.accountId,
    folder: row.folder,
    uidCeiling: row.uidCeiling,
    since: new Date(row.createdAt.getTime() - LOCAL_WINS_WINDOW_MS),
    ...(row.uidValidity === null ? {} : { uidValidity: row.uidValidity }),
  };
}

/**
 * Mark all read operations the server has not confirmed yet. While one is held its rows are kept read in
 * the cache (their marker is re-bumped every tick); a queued one runs again on every tick its account is
 * connected, with its first ceiling and UIDVALIDITY, until it sticks. Given up after FLAG_PUSH_MAX_ATTEMPTS
 * connected tries or on a renumbered folder: the hold ends and the next sync takes the server's state,
 * with a warning. One queued op per folder: a later click replaces an earlier one. With a journal, a queued
 * op is also kept in the database until it is settled, and `restore` takes it back after a restart.
 */
export class MarkAllReadQueue {
  private readonly holds = new Set<MarkAllReadOp>();
  private readonly ops = new Map<string, { op: MarkAllReadOp; attempts: number }>();
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  private readonly hooks: MarkAllReadQueueHooks;
  private readonly log: ActionLogger;
  private readonly journal: PendingJournal | undefined;

  constructor(hooks: MarkAllReadQueueHooks, log: ActionLogger = silentLogger, journal?: PendingJournal) {
    this.hooks = hooks;
    this.log = log;
    this.journal = journal;
  }

  get size(): number {
    return this.ops.size;
  }

  /** Keeps the op's rows read in the cache until `release`. */
  hold(op: MarkAllReadOp): void {
    if (this.holds.has(op)) return;
    this.holds.add(op);
    op.marker?.begin();
  }

  release(op: MarkAllReadOp): void {
    if (!this.holds.delete(op)) return;
    op.marker?.end();
  }

  /** Takes over a held op the retries did not get to the server. */
  enqueue(op: MarkAllReadOp): void {
    this.hold(op);
    const key = keyOf(op);
    const previous = this.ops.get(key)?.op;
    if (previous && previous !== op) {
      // same numbering: the earlier click's range must not be lost to a lower ceiling
      if (previous.uidValidity === op.uidValidity)
        op.uidCeiling = Math.max(op.uidCeiling, previous.uidCeiling);
      if (previous.since < op.since) op.since = previous.since;
      this.release(previous);
    }
    this.ops.set(key, { op, attempts: 0 });
    this.journal?.save(key, pendingRow(op, 0));
  }

  /** An op loaded from the journal after a restart, held from now on. False when its folder has one queued. */
  restore(op: MarkAllReadOp, attempts: number, journalId: string): boolean {
    const key = keyOf(op);
    if (this.ops.has(key)) return false;
    this.hold(op);
    this.ops.set(key, { op, attempts });
    this.journal?.adopt(key, journalId);
    return true;
  }

  /**
   * The account was stopped or removed: its queued ops go, and their rows are no longer held. Their journal
   * rows stay for the account's next start (a removed account's rows go with it).
   */
  forget(accountId: string): void {
    for (const [key, { op }] of this.ops)
      if (op.accountId === accountId) {
        this.ops.delete(key);
        this.release(op);
      }
  }

  start(everyMs = MARK_ALL_READ_TICK_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    // held rows first and always, even while a slow pass is still running
    for (const op of [...this.holds])
      await this.hooks.hold(op).catch((error) => {
        this.log.warn('mark all read: could not keep rows read', { folder: op.folder, error: String(error) });
      });
    await this.reconcile();
  }

  /** Runs every queued op whose account is connected. Not reentrant. */
  async reconcile(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const [key, entry] of [...this.ops]) {
        const { op } = entry;
        if (!this.hooks.isConnected(op.accountId)) continue;
        entry.attempts++;
        try {
          const result = await this.hooks.run(op);
          this.settle(key, entry);
          this.log.warn('mark all read reached the server after a failure', {
            folder: op.folder,
            marked: result.marked,
            attempts: entry.attempts,
          });
        } catch (error) {
          if (error instanceof MessageMismatchError || entry.attempts >= FLAG_PUSH_MAX_ATTEMPTS) {
            this.settle(key, entry);
            this.log.warn('mark all read abandoned, reverting to server truth', {
              folder: op.folder,
              attempts: entry.attempts,
              error: String(error),
            });
          } else {
            this.log.warn('mark all read failed, will retry', {
              folder: op.folder,
              attempts: entry.attempts,
              error: String(error),
            });
            if (this.ops.get(key) === entry) this.journal?.save(key, pendingRow(op, entry.attempts));
          }
        }
      }
    } finally {
      this.running = false;
    }
  }

  private settle(key: string, entry: { op: MarkAllReadOp }): void {
    // a later click may have replaced it while it ran: that one stays, and so does its journal row
    if (this.ops.get(key) === entry) {
      this.ops.delete(key);
      this.journal?.drop(key);
    }
    this.release(entry.op);
  }
}
