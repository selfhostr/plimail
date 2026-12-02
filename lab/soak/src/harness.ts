// The real engine, wired the way apps/api wires it: createMailEngine reads the accounts from Postgres,
// owns the connections, the sync ticks, the status scheduler, the body warm and the flag push queue.
// The soak only starts accounts, listens to the events and reads health, so what it exercises is what
// production runs.
import { ENGINE_EVENT_TYPES, type EngineEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { createMailEngine, type ImapMailEngine } from '@plimail/imap';
import type { HealthView } from './checks.ts';

export type HarnessStats = {
  /** Engine events by type. */
  events: Record<string, number>;
};

export type ErrorEvent = { at: number; accountId: string; code: string; error: string };

export type Harness = {
  engine: ImapMailEngine;
  stats: HarnessStats;
  /** Every `account_error` the engine published, in order. */
  errors: ErrorEvent[];
  health(accountId: string): HealthView;
  start(accountIds: string[]): Promise<void>;
  stop(): Promise<void>;
};

export function createHarness(opts: {
  db: Database;
  log: Logger;
  encryptionKey: string;
  maxPersistentPerHost: number;
}): Harness {
  const stats: HarnessStats = { events: {} };
  const errors: ErrorEvent[] = [];
  const engine = createMailEngine({
    db: opts.db,
    config: { encryptionKey: opts.encryptionKey },
    log: opts.log,
    // The soak Dovecot serves plain text on a private address, which the admin policy must allow.
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    env: { IMAP_MAX_PERSISTENT_PER_HOST: String(opts.maxPersistentPerHost) },
  });
  for (const type of ENGINE_EVENT_TYPES) {
    engine.on(type, (e: EngineEvent) => {
      stats.events[e.type] = (stats.events[e.type] ?? 0) + 1;
      if (e.type === 'account_error')
        errors.push({ at: Date.now(), accountId: e.accountId, code: e.code, error: e.error });
    });
  }

  return {
    engine,
    stats,
    errors,
    health(accountId) {
      const h = engine.health(accountId);
      // The engine's view has no "stopped" and no "idle expected": a connected account is idle or poll
      // mode, and every account of the soak stack is IDLE-capable.
      return {
        mode: h.mode === 'poll' ? 'poll-only' : 'persistent',
        connected: h.connected,
        idling: h.idling,
        idleExpected: h.mode === 'idle',
        lastSyncAt: h.lastSyncAt,
        lastError: h.lastError,
        cooldownUntil: h.cooldownUntil ?? null,
      };
    },
    async start(accountIds) {
      await Promise.allSettled(accountIds.map((id) => engine.start(id)));
    },
    async stop() {
      await engine.shutdown();
    },
  };
}
