// The graceful stop of main.ts, kept out of it so it is tested.

export type ShutdownParts = {
  /** Hard deadline: the process exits at this point at the latest. */
  forceExitMs: number;
  /** Timers and similar, stopped first (called synchronously). */
  stopTimers(): void;
  /** Drops what boot still has to do; called synchronously. Reads state that may be set after install. */
  cancelBoot(): void;
  closeSockets(): void;
  /**
   * Aborts the long requests the server would otherwise wait for (AI streams, up to the provider timeout of
   * 120 s), so they end now instead of eating the budget of closeServer. Called synchronously, before it.
   */
  abortStreams(): void;
  /**
   * Cancels the background search index build (a CREATE INDEX CONCURRENTLY can last minutes, and the pool
   * cannot end while it holds its client). Called at once with the synchronous steps; the promise, which
   * settles once the build let go of its connection, is awaited with the background drain.
   */
  stopIndexBuild(): Promise<void>;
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
  /** Background work still running (calendar first syncs, invitation catch-up), awaited before the pool closes. */
  drainBackground(): Promise<void>;
  closePool(): Promise<void>;
  exit(code: number): void;
  /** A step that threw or ran past its budget; the next steps still run. */
  stepFailed(step: string, err: unknown): void;
  now?: () => number;
};

/** The longest the mail routes' background work holds the stop before the engine closes. */
export const MAIL_DRAIN_MS = 5_000;

/**
 * The longest each closing step after the server may take (also bounded by the time left before the forced
 * exit). The server, which waits for requests in flight (a send without undo window, a bulk move), gets
 * the time left minus what the engine, the background drain and the pool keep for themselves: never less
 * than a request had before. The mail drain is optional: it only gets what is left over, up to its budget.
 */
export const STEP_BUDGET_MS = {
  drainMail: MAIL_DRAIN_MS,
  closeEngine: 10_000,
  drainBackground: 5_000,
  closePool: 2_000,
} as const;

/** Kept for the steps after the server and the mail drain. */
const RESERVED_MS = STEP_BUDGET_MS.closeEngine + STEP_BUDGET_MS.drainBackground + STEP_BUDGET_MS.closePool;

/**
 * A step given a budget ends by itself at that budget; its timer fires this much later, so a step that
 * respects its budget is never reported as hung. Below the 1 s kept before the forced exit.
 */
const GRACE_MS = 500;

export class StepTimeout extends Error {
  override name = 'StepTimeout';
}

/** Runs a step to its end, its failure or its budget, whichever comes first; true when it ran out. Never rejects. */
async function runStep(
  name: string,
  work: () => Promise<void>,
  budgetMs: number,
  failed: ShutdownParts['stepFailed'],
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(
      () => {
        timedOut = true;
        failed(name, new StepTimeout(`${name} did not finish within ${Math.max(0, budgetMs)} ms`));
        resolve();
      },
      Math.max(0, budgetMs),
    );
    // Not unref'd: a step hung on a promise no handle holds must still time out, be logged and let the
    // next steps run, instead of Node exiting 0 on an empty event loop. Cleared when the step ends.
  });
  const done = (async () => {
    try {
      await work();
    } catch (err) {
      failed(name, err);
    }
  })();
  await Promise.race([done, timeout]);
  clearTimeout(timer);
  return timedOut;
}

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
    const left = () => parts.forceExitMs - 1_000 - (now() - started);
    const step = async (name: string, work: () => Promise<void>, capMs = Number.POSITIVE_INFINITY) => {
      // A step that hangs makes the stop unclean: exit 1. A step that throws is only logged.
      if (await runStep(name, work, Math.min(capMs, left() + GRACE_MS), parts.stepFailed)) exitCode = 1;
    };
    // The forced exit means a step hung: never a clean exit.
    setTimeout(() => parts.exit(1), parts.forceExitMs).unref();
    let indexBuild: Promise<void> = Promise.resolve();
    for (const [name, sync] of [
      ['stopTimers', parts.stopTimers],
      ['cancelBoot', parts.cancelBoot],
      [
        'stopIndexBuild',
        () => {
          indexBuild = parts.stopIndexBuild().catch((err) => parts.stepFailed('stopIndexBuild', err));
        },
      ],
      ['closeSockets', parts.closeSockets],
      ['abortStreams', parts.abortStreams],
    ] as const) {
      try {
        sync();
      } catch (err) {
        parts.stepFailed(name, err);
      }
    }
    void (async () => {
      await step('flushSends', () => parts.flushSends());
      await step('closeServer', () => parts.closeServer(), Math.max(0, left() - RESERVED_MS));
      const held = Math.max(0, left());
      await step('flushHeld', () => parts.flushHeld(held), held + GRACE_MS);
      const mail = Math.max(0, Math.min(STEP_BUDGET_MS.drainMail, left() - RESERVED_MS));
      await step('drainMail', () => parts.drainMail(mail), mail + GRACE_MS);
      await step('closeEngine', () => parts.closeEngine(), STEP_BUDGET_MS.closeEngine);
      // The index build was cancelled at the start of the stop: it has long let go of its connection.
      await step(
        'drainBackground',
        async () => void (await Promise.all([parts.drainBackground(), indexBuild])),
        STEP_BUDGET_MS.drainBackground,
      );
      await step('closePool', () => parts.closePool(), STEP_BUDGET_MS.closePool);
      parts.exit(exitCode);
    })();
  };
}
