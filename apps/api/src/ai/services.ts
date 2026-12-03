// What the assistant routes reach outside the database: the operator's configuration, the way out
// (ai/http.ts) and the per-user limits. Absent from AppDeps (tests, an app built without it): the
// assistant is off, as with an empty `AI_PROVIDERS`.
import { MemoryRateLimiter, type RateLimiter } from '../auth/limits.ts';
import { type Outbound, systemOutbound } from '../mail/outbound.ts';
import type { AiConfig } from './config.ts';
import { type AiHttp, createAiHttp } from './http.ts';

export type AiServices = {
  config: AiConfig;
  http: AiHttp;
  /** Runs per user per hour. */
  limiter: RateLimiter & { prune?(): void };
  /** Runs in flight, by user. */
  running: Map<string, number>;
  now: () => Date;
};

export type AiServicesOptions = {
  outbound?: Outbound;
  fetch?: typeof fetch;
  http?: AiHttp;
  now?: () => number;
};

export function createAiServices(config: AiConfig, opts: AiServicesOptions = {}): AiServices {
  const now = opts.now ?? Date.now;
  return {
    config,
    http:
      opts.http ??
      createAiHttp({
        outbound: opts.outbound ?? systemOutbound(),
        timeoutMs: config.timeoutMs,
        fetch: opts.fetch,
      }),
    limiter: new MemoryRateLimiter(now),
    running: new Map(),
    now: () => new Date(now()),
  };
}
