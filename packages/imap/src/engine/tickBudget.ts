// A tick has a wall clock (55 s, 60 s for the first one and for poll-only ticks) and running past it costs
// the persistent connection. The first sync of a 50 000-message INBOX takes twenty minutes at the generic
// pacing, so the folder work of a tick is held to a budget below that clock: on the persistent connection
// what is left goes on in the background on pool clients; on a poll-only tick, whose client closes with
// the tick, it stops cleanly at a batch boundary and the next tick resumes from the rows already written.

/** The folder syncs of a tick: under the 55 s tick wall clock, with room for the folder list and STATUS. */
export const TICK_SYNC_BUDGET_MS = 40_000;
/**
 * A poll-only tick's INBOX sync, within that budget: a filling INBOX leaves the rest to STATUS and the other
 * folders, which would otherwise wait for the whole fill (an INBOX sync with nothing to fetch takes a second).
 */
export const POLL_INBOX_BUDGET_MS = TICK_SYNC_BUDGET_MS / 2;
/**
 * A refresh (`MailEngine.syncFolder`) stops at a batch boundary past this: newest first, the new mail is in by
 * then, and the rest of a fill is the ticks' and the walk's. The user is not held for a twenty-minute fill.
 */
export const ON_DEMAND_BUDGET_MS = 20_000;
/**
 * How long a refresh or a requested INBOX sync waits for the INBOX sync under way before it syncs only the new
 * mail beside it: a short sync is waited for, as before, a first fill is not.
 */
export const NEW_MAIL_PATIENCE_MS = 5_000;
/** An INBOX sync that outlived its tick and wrote no batch for this long is called stalled. */
export const INBOX_STALL_MS = 3 * 60_000;

export type Settled<T> = { done: true; value: T } | { done: false };

/** Waits for `work` until `deadline` (epoch ms). A rejection before the deadline is thrown. */
export async function settleBy<T>(work: Promise<T>, deadline: number): Promise<Settled<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Settled<T>>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([work.then((value): Settled<T> => ({ done: true, value })), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A signal that aborts after `ms`; `clear` drops the timer once the work is over. */
export function budgetSignal(ms: number): { signal: AbortSignal; clear: () => void } {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ms);
  (timer as { unref?: () => void }).unref?.();
  return { signal: abort.signal, clear: () => clearTimeout(timer) };
}

export class InboxStalledError extends Error {
  constructor(ms: number) {
    super(`INBOX sync wrote nothing for ${Math.round(ms / 1000)} s`);
    this.name = 'InboxStalledError';
  }
}

type Run = { progressAt: number; abort: AbortController; done: Promise<void>; outlived: boolean };

/**
 * The INBOX syncs that went on past their tick, one per account. A tick that finds one running leaves
 * INBOX to it rather than queue a second sync behind it; one that finds it stalled aborts it and fails,
 * which drops and reconnects the session like any failed tick.
 */
export class InboxRuns {
  private readonly runs = new Map<string, Run>();
  private readonly now: () => number;
  private readonly stallMs: number;

  constructor(opts: { now?: () => number; stallMs?: number } = {}) {
    this.now = opts.now ?? Date.now;
    this.stallMs = opts.stallMs ?? INBOX_STALL_MS;
  }

  /** True when a run is going on and moving; throws InboxStalledError (after aborting it) when it is not. */
  running(accountId: string): boolean {
    const run = this.runs.get(accountId);
    if (!run) return false;
    const quiet = this.now() - run.progressAt;
    if (quiet <= this.stallMs) return true;
    run.abort.abort();
    this.runs.delete(accountId);
    throw new InboxStalledError(quiet);
  }

  /** Settles (never rejects) when the account's INBOX sync under way ends; null when none is. */
  current(accountId: string): Promise<void> | null {
    return this.runs.get(accountId)?.done ?? null;
  }

  /** A run went on past its tick and is still going. */
  outlived(accountId: string): boolean {
    return this.runs.get(accountId)?.outlived === true;
  }

  /** The tick returned and left the account's run going. */
  leave(accountId: string): void {
    const run = this.runs.get(accountId);
    if (run) run.outlived = true;
  }

  /** Starts `sync` as the account's run; it stays registered until it settles. */
  track<T>(accountId: string, sync: (signal: AbortSignal, progress: () => void) => Promise<T>): Promise<T> {
    let settle = () => {};
    const done = new Promise<void>((r) => {
      settle = r;
    });
    const run: Run = { progressAt: this.now(), abort: new AbortController(), done, outlived: false };
    this.runs.set(accountId, run);
    const progress = () => {
      run.progressAt = this.now();
    };
    return sync(run.abort.signal, progress).finally(() => {
      if (this.runs.get(accountId) === run) this.runs.delete(accountId);
      settle();
    });
  }

  /** The account stopped: its run ends at the next batch boundary. */
  forget(accountId: string): void {
    this.runs.get(accountId)?.abort.abort();
    this.runs.delete(accountId);
  }
}
