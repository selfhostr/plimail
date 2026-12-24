import { type LogFn, type Logger, type LoggerOptions, pino } from 'pino';
import { ServerBusyError } from './budget.ts';
import type { Config } from './config.ts';

export type { Logger };

export function createLogger(
  config: Pick<Config, 'logLevel'>,
  destination?: { write(s: string): void },
): Logger {
  const options: LoggerOptions = {
    level: config.logLevel,
    base: { service: 'plimail' },
    // Plain-text level names keep the JSON greppable.
    formatters: { level: (label: string) => ({ level: label }) },
    hooks: {
      // Whatever a route says of its failure (`search failed`, `thread fetch failed`), a busy server is no error of
      // its own: the answer logs it once.
      logMethod(args: Parameters<LogFn>, method: LogFn) {
        const [first] = args as unknown[];
        const err = (first as { err?: unknown } | null)?.err ?? first;
        if (!(err instanceof ServerBusyError)) method.apply(this, args);
      },
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
