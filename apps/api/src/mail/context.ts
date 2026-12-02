// What the mail routes share: the database, the engine adapter, the per-user WebSocket sender, the
// in-flight guards, and the background work started after an answer (awaitable in tests).
import type { EngineEvent, WsServerEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { SEARCH_TIMEOUT_MS } from '@plimail/imap';
import type { MailOps } from './engine.ts';
import { ImageProxyState } from './imageProxy.ts';
import type { Outbound } from './outbound.ts';
import { SearchLimiter } from './search.ts';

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

/** State that lives as long as the app: guards, the search limiter, background tasks. */
export class MailRuntime {
  /** `user:message` of deletes in flight (INV-03). */
  readonly deleting = new Set<string>();
  /** `account:folder` of folders being emptied (INV-03). */
  readonly emptying = new Set<string>();
  readonly searchLimiter: SearchLimiter;
  /** How long Postgres may take on one message search before it is cancelled (a 503). */
  searchTimeoutMs = SEARCH_TIMEOUT_MS;
  /** Remote image proxy: reference lists, images, failures, per-user limiter. */
  readonly images: ImageProxyState;
  /** Message id to the time a body repair last failed: not tried again for REPAIR_RETRY_MS. */
  readonly repairFailed = new Map<string, number>();
  readonly now: () => number;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.searchLimiter = new SearchLimiter(now);
    this.images = new ImageProxyState(now);
  }

  /** Runs `task` after the answer; a failure is logged, never thrown. */
  background(log: Logger, what: string, task: () => Promise<unknown>): void {
    const p = Promise.resolve()
      .then(task)
      .catch((err: unknown) => log.warn({ err }, `${what} failed`))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Resolves once every background task, including those they start, has ended (tests). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
}
