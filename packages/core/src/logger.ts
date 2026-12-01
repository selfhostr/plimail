import { type Logger, pino } from 'pino';
import type { Config } from './config.ts';

export type { Logger };

export function createLogger(
  config: Pick<Config, 'logLevel'>,
  destination?: { write(s: string): void },
): Logger {
  const options = {
    level: config.logLevel,
    base: { service: 'plimail' },
    // Plain-text level names keep the JSON greppable.
    formatters: { level: (label: string) => ({ level: label }) },
  };
  return destination ? pino(options, destination) : pino(options);
}
