import type { PendingJournal, PendingWrite } from './pendingJournal.ts';
import type { ActionLogger } from './types.ts';
import { silentLogger } from './types.ts';

/** A server value must not overwrite a local read/star change younger than this. */
export const LOCAL_WINS_WINDOW_MS = 30_000;
export const FLAG_PUSH_RECONCILE_MS = 15_000;
export const FLAG_PUSH_PER_CYCLE = 30;
export const FLAG_PUSH_MAX_ATTEMPTS = 40;

export type LocalFlag = 'read' | 'star';

export const IMAP_FLAG: Record<LocalFlag, string> = { read: '\\Seen', star: '\\Flagged' };

/** Is the server's value allowed to replace the local one, given when the user last changed it locally? */
export function serverMayOverwrite(changedAt: number | Date | null | undefined, now: number): boolean {
  if (changedAt === null || changedAt === undefined) return true;
  const at = typeof changedAt === 'number' ? changedAt : changedAt.getTime();
  return now - at >= LOCAL_WINS_WINDOW_MS;
}

/** Where the message was when the user changed it, and what it was: checked again before every push. */
export type FlagPushTarget = {
  folder: string;
  uid: number;
  uidValidity: number | null;
  /** The Message-ID header. */
  messageId: string | null;
};

export type FlagPushOp = {
  accountId: string;
  /** The message row's id. */
  messageId: string;
  flag: LocalFlag;
  value: boolean;
  attempts: number;
  /** Without it the op is kept in memory only. */
  at?: FlagPushTarget;
  createdAt?: Date;
};

const keyOf = (op: Pick<FlagPushOp, 'accountId' | 'messageId' | 'flag'>) =>
  `${op.accountId}\u0000${op.messageId}\u0000${op.flag}`;

function pendingRow(op: FlagPushOp, at: FlagPushTarget): PendingWrite {
  const flag = IMAP_FLAG[op.flag];
  return {
    accountId: op.accountId,
    folder: at.folder,
    uid: at.uid,
    uidValidity: at.uidValidity,
    messageId: at.messageId,
    addFlags: op.value ? [flag] : [],
    removeFlags: op.value ? [] : [flag],
    uidCeiling: null,
    attempts: op.attempts,
    createdAt: op.createdAt ?? new Date(),
  };
}

/** What the queue needs from the rest of the engine. */
export type FlagPushHooks = {
  /** Account has a live connection right now. */
  isConnected(accountId: string): boolean;
  /** Pushes to IMAP. Resolves true when applied, false when the message no longer exists, throws on failure. */
  push(op: FlagPushOp): Promise<boolean>;
  /** Restarts the local-wins window of the message's `*_changed_at` marker. */
  bumpMarker(op: FlagPushOp): Promise<void>;
  /** Removes the marker: the server value is allowed to win again. */
  clearMarker(op: FlagPushOp): Promise<void>;
};

/**
 * Failed flag pushes, retried until they stick. While an op waits its marker is re-bumped each cycle so the
 * local-wins window never lapses (otherwise the next sync would revert the user's click). After
 * FLAG_PUSH_MAX_ATTEMPTS the marker is cleared and the op dropped: an honest revert to server truth, logged.
 * One op per (account, message, flag): the latest value wins. With a journal, every op that names its
 * target is also kept in the database until it is settled, and `restore` takes it back after a restart.
 */
export class FlagPushQueue {
  private readonly ops = new Map<string, FlagPushOp>();
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  private readonly hooks: FlagPushHooks;
  private readonly log: ActionLogger;
  private readonly journal: PendingJournal | undefined;

  constructor(hooks: FlagPushHooks, log: ActionLogger = silentLogger, journal?: PendingJournal) {
    this.hooks = hooks;
    this.log = log;
    this.journal = journal;
  }

  get size(): number {
    return this.ops.size;
  }

  enqueue(op: Omit<FlagPushOp, 'attempts'>): void {
    const queued: FlagPushOp = { ...op, attempts: 0, createdAt: op.createdAt ?? new Date() };
    const key = keyOf(queued);
    this.ops.set(key, queued);
    this.save(key, queued);
  }

  /** An op loaded from the journal after a restart. False when one for the same flag is queued already. */
  restore(op: FlagPushOp, journalId: string): boolean {
    const key = keyOf(op);
    if (this.ops.has(key)) return false;
    this.ops.set(key, op);
    this.journal?.adopt(key, journalId);
    return true;
  }

  start(everyMs = FLAG_PUSH_RECONCILE_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.reconcile(), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One reconcile cycle. Not reentrant. */
  async reconcile(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const op of this.ops.values()) await this.hooks.bumpMarker(op).catch(() => {});
      let budget = FLAG_PUSH_PER_CYCLE;
      for (const [key, op] of [...this.ops]) {
        if (budget === 0) break;
        if (!this.hooks.isConnected(op.accountId)) continue;
        budget--;
        op.attempts++;
        try {
          await this.hooks.push(op);
          // true: applied; false: the message is gone. Either way nothing is left to push.
          if (this.settle(key, op)) await this.hooks.clearMarker(op).catch(() => {});
        } catch (error) {
          if (op.attempts >= FLAG_PUSH_MAX_ATTEMPTS) {
            this.log.warn('flag push abandoned, reverting to server truth', {
              messageId: op.messageId,
              flag: op.flag,
            });
            if (this.settle(key, op)) await this.hooks.clearMarker(op).catch(() => {});
          } else {
            this.log.warn('flag push failed, will retry', { attempts: op.attempts, error: String(error) });
            if (this.ops.get(key) === op) this.save(key, op);
          }
        }
      }
    } finally {
      this.running = false;
    }
  }

  private save(key: string, op: FlagPushOp): void {
    if (this.journal && op.at) this.journal.save(key, pendingRow(op, op.at));
  }

  /** False when a later click replaced the op while it was pushed: that one stays, with its marker and row. */
  private settle(key: string, op: FlagPushOp): boolean {
    if (this.ops.get(key) !== op) return false;
    this.ops.delete(key);
    this.journal?.drop(key);
    return true;
  }
}
