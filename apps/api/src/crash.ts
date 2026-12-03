// Last-resort handlers for a stray rejected promise or a thrown error nobody caught. Without them Node
// kills the process at once, skipping the graceful stop: held "undo send" mails would be lost.

export type CrashLogger = { fatal(obj: object, msg: string): void };

type CrashProcess = {
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
  on(event: 'uncaughtException', listener: (err: Error, origin: string) => void): unknown;
};

/**
 * Logs the crash with its kind, then starts the graceful stop with exit code 1. `stop` is the
 * shutdown of main.ts (it runs once; a second crash during the stop is only logged).
 */
export function installCrashHandlers(
  proc: CrashProcess,
  log: CrashLogger,
  stop: (code: number) => void,
): void {
  const crash = (kind: string, err: unknown, origin?: string) => {
    try {
      log.fatal({ err, kind, origin }, `${kind}: stopping the process`);
    } catch {
      // A logger that throws must not keep the process from stopping.
    }
    stop(1);
  };
  proc.on('unhandledRejection', (reason) => crash('unhandledRejection', reason));
  proc.on('uncaughtException', (err, origin) => crash('uncaughtException', err, origin));
}

type SignalProcess = { on(event: 'SIGTERM' | 'SIGINT', listener: () => void): unknown };

/**
 * SIGTERM and SIGINT start the graceful stop. `on`, not `once`: a second signal (tini forwards each
 * `docker stop` retry, an impatient Ctrl-C) would otherwise find no listener and kill Node at once,
 * losing the held sends still being flushed. The stop itself runs once whatever the count.
 */
export function installSignalHandlers(proc: SignalProcess, stop: () => void): void {
  // Wrapped: Node passes the signal name, which is not an exit code.
  proc.on('SIGTERM', () => stop());
  proc.on('SIGINT', () => stop());
}
