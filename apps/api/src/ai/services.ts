// What the assistant routes reach outside the database: the operator's configuration, the way out
// (ai/http.ts) and the per-user limits. Absent from AppDeps (tests, an app built without it): the
// assistant is off, as with an empty `AI_PROVIDERS`.
import { MemoryRateLimiter, type RateLimiter } from '../auth/limits.ts';
import { type Outbound, systemOutbound } from '../mail/outbound.ts';
import { AiBudget } from './budget.ts';
import type { AiConfig } from './config.ts';
import { type AiHttp, createAiHttp } from './http.ts';
import { ModelCatalog } from './models.ts';

/**
 * The runs in flight, each by its abort controller. A streamed answer may last up to the provider timeout
 * (120 s): at shutdown `abortAll` ends them before the server waits for its connections to close.
 */
export class AiRuns {
  private readonly open = new Set<AbortController>();
  private stopping = false;

  get size(): number {
    return this.open.size;
  }

  /** Registers a run; the returned function forgets it. A run started after `abortAll` is aborted at once. */
  track(run: AbortController): () => void {
    if (this.stopping) {
      run.abort(new Error('the server is stopping'));
      return () => {};
    }
    this.open.add(run);
    return () => void this.open.delete(run);
  }

  abortAll(): void {
    this.stopping = true;
    for (const run of this.open) run.abort(new Error('the server is stopping'));
    this.open.clear();
  }
}

export type AiServices = {
  config: AiConfig;
  http: AiHttp;
  /** Runs per user per hour. */
  limiter: RateLimiter & { prune?(): void };
  /** What each person used of the instance's account today. */
  budget: AiBudget;
  /** Runs in flight, by user. */
  running: Map<string, number>;
  /** Abort handles of the runs in flight, aborted first at shutdown. */
  runs: AiRuns;
  /** What an admin may pick a model from. */
  models: ModelCatalog;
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
  const http =
    opts.http ??
    createAiHttp({
      outbound: opts.outbound ?? systemOutbound(),
      timeoutMs: config.timeoutMs,
      fetch: opts.fetch,
    });
  return {
    config,
    http,
    models: new ModelCatalog(http, now),
    limiter: new MemoryRateLimiter(now),
    budget: new AiBudget(now),
    running: new Map(),
    runs: new AiRuns(),
    now: () => new Date(now()),
  };
}
