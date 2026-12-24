// What the mail routes share: the database, the engine adapter, the per-user WebSocket sender, the
// in-flight guards, and the background work started after an answer (awaitable in tests).
import type { EngineEvent, WsServerEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { REPAIR_RETRY_MS } from './body.ts';
import type { MailOps } from './engine.ts';
import { ImageProxyState } from './imageProxy.ts';
import type { Outbound } from './outbound.ts';
import { SEARCH_TIMEOUT_MS, SearchLimiter, WindowSearches } from './search.ts';

export type MailContext = {
  db: Database;
  ops: MailOps;
  log: Logger;
  notify(userId: string, event: WsServerEvent): void;
  /**
   * Engine events as they reach the user (the bus the engine publishes on, directly or through
   * bridgeEngineToBus), until the returned function is called. Nothing arrives from an engine that is
   * not on the bus (the fake engine of main.ts in phase 1).
   */
  listen(userId: string, fn: (event: EngineEvent) => void): () => void;
  runtime: MailRuntime;
  /** HTTPS to third parties named by an email (image proxy, one-click unsubscribe). */
  outbound: Outbound;
};

/** Failed body repairs remembered at most (each holds a message id and a time). */
export const REPAIR_FAILED_MAX = 10_000;

/** After the engine closed (which fails the IMAP work still running), how long those tasks get to settle. */
export const BACKGROUND_CLOSE_MS = 2_000;

/** State that lives as long as the app: guards, the search limiter, background tasks. */
export class MailRuntime {
  /** `user:message` of deletes in flight (INV-03). */
  readonly deleting = new Set<string>();
  /** `account:folder` of folders being emptied (INV-03). */
  readonly emptying = new Set<string>();
  readonly searchLimiter: SearchLimiter;
  readonly windowSearches = new WindowSearches();
  /** Postgres timeout of one message search; tests lower it. */
  searchTimeoutMs = SEARCH_TIMEOUT_MS;
  /** Remote image proxy: reference lists, images, failures, per-user limiter. */
  readonly images: ImageProxyState;
  /** Message id to the time a body repair last failed: not tried again for REPAIR_RETRY_MS. */
  private readonly repairFailed = new Map<string, number>();
  readonly now: () => number;
  private readonly pending = new Set<Promise<unknown>>();
  private closed = false;

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.searchLimiter = new SearchLimiter(now);
    this.images = new ImageProxyState(now);
  }

  /** A body repair of the message failed less than REPAIR_RETRY_MS ago. */
  repairFailedRecently(messageId: string): boolean {
    const at = this.repairFailed.get(messageId);
    if (at === undefined) return false;
    if (this.now() - at < REPAIR_RETRY_MS) return true;
    this.repairFailed.delete(messageId);
    return false;
  }

  /**
   * Remembers a failed body repair. Entries past REPAIR_RETRY_MS are dropped as new ones arrive, and at
   * most REPAIR_FAILED_MAX are kept (oldest first out), so a mailbox of broken messages read over weeks
   * does not grow the map for the life of the process.
   */
  noteRepairFailed(messageId: string): void {
    const t = this.now();
    this.repairFailed.delete(messageId);
    for (const [id, at] of this.repairFailed) {
      if (t - at < REPAIR_RETRY_MS) break;
      this.repairFailed.delete(id);
    }
    this.repairFailed.set(messageId, t);
    if (this.repairFailed.size > REPAIR_FAILED_MAX)
      this.repairFailed.delete(this.repairFailed.keys().next().value as string);
  }

  /** Failed repairs remembered now (tests). */
  get repairFailedCount(): number {
    return this.repairFailed.size;
  }

  /** Runs `task` after the answer; a failure is logged, never thrown. Refused (and logged) once closed. */
  background(log: Logger, what: string, task: () => Promise<unknown>): void {
    if (this.closed) {
      log.warn({ task: what }, `${what} not started: the server is shutting down`);
      return;
    }
    const p = Promise.resolve()
      .then(task)
      .catch((err: unknown) => log.warn({ err }, `${what} failed`))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Background tasks running now. */
  get pendingCount(): number {
    return this.pending.size;
  }

  /** Resolves once every background task, including those they start, has ended (tests). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  /**
   * Shutdown, first step (the HTTP server is closed, the engine still runs): waits up to `timeoutMs` for the
   * running tasks and those they start. True when none is left.
   */
  drain(timeoutMs: number): Promise<boolean> {
    return this.settle(timeoutMs);
  }

  /**
   * Shutdown, last step before the database pool closes (the engine is down, so IMAP work still running
   * fails): refuses new tasks, then waits up to `timeoutMs` for the running ones to settle. True when none is left.
   */
  close(timeoutMs: number): Promise<boolean> {
    this.closed = true;
    return this.settle(timeoutMs);
  }

  private async settle(timeoutMs: number): Promise<boolean> {
    if (this.pending.size === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
    });
    try {
      return await Promise.race([this.idle().then(() => true), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
