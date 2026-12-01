import type { EngineEvent } from '@plimail/contract';
import type { EventBus, Logger } from '@plimail/core';
import type { NewMailNotifier } from '@plimail/push';
import { pushDisabled } from './guard.ts';

export type BusPushDeps = {
  bus: Pick<EventBus, 'subscribe'>;
  /** `createNewMailNotifier(...)` of `@plimail/push`: mute, subscriptions, payload and pruning live there. */
  notifier: NewMailNotifier;
  log: Pick<Logger, 'warn' | 'error'>;
  env?: NodeJS.ProcessEnv;
  /** Pushes allowed per user in each window. Default 10 per minute: a burst is dropped, not queued. */
  maxPerWindow?: number;
  windowMs?: number;
  now?: () => number;
};

const USERS_CAP = 10_000;

/**
 * Sends a Web Push for new INBOX mail announced on the bus. Nothing goes out while `pushDisabled`
 * (read on every event). Returns the unsubscribe function. Never throws into the bus.
 */
export function startBusPush(deps: BusPushDeps): () => void {
  const { notifier, log } = deps;
  const env = deps.env ?? process.env;
  const max = deps.maxPerWindow ?? 10;
  const windowMs = deps.windowMs ?? 60_000;
  const now = deps.now ?? Date.now;
  const hits = new Map<string, number[]>();
  const warnedAt = new Map<string, number>();

  function allowed(userId: string): boolean {
    const t = now();
    const recent = (hits.get(userId) ?? []).filter((at) => t - at < windowMs);
    if (recent.length >= max) {
      hits.set(userId, recent);
      const last = warnedAt.get(userId);
      if (last === undefined || t - last >= windowMs) {
        warnedAt.set(userId, t);
        log.warn({ userId, max, windowMs }, 'push: rate limit reached, notifications dropped');
      }
      return false;
    }
    recent.push(t);
    hits.delete(userId); // reinsert last, so the cap evicts the idlest user
    hits.set(userId, recent);
    if (hits.size > USERS_CAP) {
      const oldest = hits.keys().next().value as string;
      hits.delete(oldest);
      warnedAt.delete(oldest);
    }
    return true;
  }

  return deps.bus.subscribe((userId: string, event: EngineEvent) => {
    if (event.type !== 'new_messages') return;
    if (event.folder !== 'INBOX' || event.alertMessages.length === 0) return;
    if (pushDisabled(env)) return;
    if (!allowed(userId)) return;
    notifier
      .notifyNewMail(userId, event.accountId, event.alertMessages, event.alertCount)
      .catch((err) => log.error({ err, userId }, 'push: notification failed'));
  });
}
