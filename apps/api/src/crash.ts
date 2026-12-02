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
