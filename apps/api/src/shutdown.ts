// The graceful stop of main.ts, kept out of it so it is tested.

/** The longest the mail routes' background work holds the stop before the engine closes. */
export const MAIL_DRAIN_MS = 5_000;
/** Kept for the engine, the last background settle and the pool after the mail drain. */
const AFTER_DRAIN_MS = 4_000;

export type ShutdownParts = {
  /** Hard deadline: the process exits at this point at the latest. */
  forceExitMs: number;
  /** Timers and similar, stopped first (called synchronously). */
  stopTimers(): void;
  /** Drops what boot still has to do; called synchronously. Reads state that may be set after install. */
  cancelBoot(): void;
  closeSockets(): void;
  /** Held and scheduled sends go out. */
  flushSends(): Promise<void>;
  closeServer(): Promise<void>;
  /** Sends held by requests made while the server closed; gets the budget left in ms. */
  flushHeld(budgetMs: number): Promise<void>;
  /**
   * Background work of the mail routes (empty folder, flag pushes, syncs) still running: it gets to end
   * while the engine runs. Gets the budget in ms (at most MAIL_DRAIN_MS, never the time the next steps need).
   */
  drainMail(budgetMs: number): Promise<void>;
  closeEngine(): Promise<void>;
  closePool(): Promise<void>;
  exit(code: number): void;
  now?: () => number;
};

/**
 * Builds the shutdown function. main.ts installs it on SIGTERM/SIGINT before its first top-level await
 * after the senders exist, so a signal during the boot start still flushes held and scheduled sends.
 * The returned function takes the exit code (0 for a signal, 1 for a crash); the highest one received wins.
 */
export function createShutdown(parts: ShutdownParts): (code?: number) => void {
  const now = parts.now ?? Date.now;
  let stopping = false;
  // A crash (code 1) keeps the exit non-zero even when it arrives during a stop started by a signal.
  let exitCode = 0;
  return (code = 0) => {
    exitCode = Math.max(exitCode, code);
    if (stopping) return;
    stopping = true;
    const started = now();
    setTimeout(() => parts.exit(0), parts.forceExitMs).unref();
    parts.stopTimers();
    parts.cancelBoot();
    parts.closeSockets();
    void (async () => {
      await parts.flushSends();
      await parts.closeServer();
      await parts.flushHeld(parts.forceExitMs - 1_000 - (now() - started));
      const left = parts.forceExitMs - AFTER_DRAIN_MS - (now() - started);
      await parts.drainMail(Math.max(0, Math.min(MAIL_DRAIN_MS, left)));
      await parts.closeEngine();
      await parts.closePool();
      parts.exit(exitCode);
    })();
  };
}
