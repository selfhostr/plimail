// Schedules the snippet indexer: after a backfill, then every SNIPPET_SWEEP_MS while an account
// still has rows it never tried. A provider refusal backs the whole host off (not just the account),
// because every account on it shares the provider's connection limits.

import type { Database, Logger } from '@plimail/core';
import { hasSnippetBacklog, indexSnippets, type SnippetRunResult } from '../readmodel/index.ts';
import type { WithClient } from '../status/index.ts';

export const SNIPPET_SWEEP_MS = 10 * 60_000;
export const SNIPPET_BACKOFF_MIN_MS = 10 * 60_000;
export const SNIPPET_BACKOFF_MAX_MS = 2 * 60 * 60_000;

export type SnippetSchedulerDeps = {
  db: Database;
  log: Logger;
  withClient: WithClient;
  lastUserActivity: () => number;
  /** The account's host when its provider profile enables the indexer, otherwise null. */
  hostOf: (accountId: string) => string | null;
  index?: typeof indexSnippets;
  backlog?: typeof hasSnippetBacklog;
  now?: () => number;
  sweepMs?: number;
};

export class SnippetScheduler {
  private readonly deps: SnippetSchedulerDeps;
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly aborts = new Map<string, AbortController>();
  private readonly backoff = new Map<string, { until: number; delay: number }>();

  constructor(deps: SnippetSchedulerDeps) {
    this.deps = deps;
  }

  /** Starts the periodic sweep of an account (idempotent). */
  start(accountId: string): void {
    if (this.timers.has(accountId)) return;
    const timer = setInterval(() => void this.sweep(accountId), this.deps.sweepMs ?? SNIPPET_SWEEP_MS);
    timer.unref?.();
    this.timers.set(accountId, timer);
  }

  /** Stops the sweep and aborts a run in flight; resolves once it has ended. */
  async stop(accountId: string): Promise<void> {
    const timer = this.timers.get(accountId);
    if (timer) clearInterval(timer);
    this.timers.delete(accountId);
    this.aborts.get(accountId)?.abort();
    await this.running.get(accountId);
  }

  async stopAll(): Promise<void> {
    await Promise.all(
      [...new Set([...this.timers.keys(), ...this.running.keys()])].map((id) => this.stop(id)),
    );
  }

  /** Runs now unless a run is in flight, the host is backing off or has no indexer. After a backfill. */
  kick(accountId: string): Promise<void> {
    return this.run(accountId, false);
  }

  private sweep(accountId: string): Promise<void> {
    return this.run(accountId, true);
  }

  private run(accountId: string, checkBacklog: boolean): Promise<void> {
    const running = this.running.get(accountId);
    if (running) return running;
    const host = this.deps.hostOf(accountId);
    if (host === null) return Promise.resolve();
    const now = (this.deps.now ?? Date.now)();
    if (now < (this.backoff.get(host)?.until ?? 0)) return Promise.resolve();

    const abort = new AbortController();
    this.aborts.set(accountId, abort);
    const task = (async () => {
      try {
        if (checkBacklog && !(await (this.deps.backlog ?? hasSnippetBacklog)(this.deps.db, accountId)))
          return;
        const result = await (this.deps.index ?? indexSnippets)(
          {
            db: this.deps.db,
            withClient: this.deps.withClient,
            log: this.deps.log,
            lastUserActivity: this.deps.lastUserActivity,
          },
          accountId,
          { signal: abort.signal },
        );
        this.settle(host, result, now);
      } catch (err) {
        this.deps.log.warn({ err, accountId }, 'snippet indexer run failed');
      }
    })().finally(() => {
      this.running.delete(accountId);
      this.aborts.delete(accountId);
    });
    this.running.set(accountId, task);
    return task;
  }

  private settle(host: string, result: SnippetRunResult, now: number): void {
    if (result.stopped !== 'refusal') {
      this.backoff.delete(host);
      return;
    }
    const prev = this.backoff.get(host)?.delay;
    const delay = prev === undefined ? SNIPPET_BACKOFF_MIN_MS : Math.min(prev * 2, SNIPPET_BACKOFF_MAX_MS);
    this.backoff.set(host, { until: now + delay, delay });
    this.deps.log.warn({ host, backoffMs: delay }, 'snippet indexer: host backed off after a refusal');
  }
}
