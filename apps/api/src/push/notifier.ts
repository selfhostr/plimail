import type { EngineEvent } from '@plimail/contract';
import type { EventBus, Logger } from '@plimail/core';
import { type NewMailNotifier, pushableOf } from '@plimail/push';
import type { VerificationMails } from '../accounts/verificationMails.ts';
import { pushDisabled } from './guard.ts';

export type BusPushDeps = {
  bus: Pick<EventBus, 'subscribe'>;
  /** `createNewMailNotifier(...)` of `@plimail/push`: mute, subscriptions, payload and pruning live there. */
  notifier: NewMailNotifier;
  log: Pick<Logger, 'warn' | 'error'>;
  /** The verification mails Plimail reads and deletes itself: they push nothing. Read at each event. */
  verificationMails?: () => VerificationMails;
  env?: NodeJS.ProcessEnv;
  /** Pushes allowed per user in each window. Default 10 per minute: a burst is dropped, not queued. */
  maxPerWindow?: number;
  windowMs?: number;
  now?: () => number;
};

const USERS_CAP = 10_000;

/**
 * Sends a Web Push for new INBOX mail announced on the bus, for the other folders the account notifies about, and
 * for important senders in any folder, after the user's notification rules (`select`). Nothing goes out while `pushDisabled`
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

  function push(userId: string, event: Extract<EngineEvent, { type: 'new_messages' }>) {
    const what = pushableOf(event);
    if (!what) return;
    // The account and the user's rules (muted threads, important senders, quiet hours, folders) decide
    // first, so a message that will not push never uses the user's rate budget.
    notifier
      .select(userId, event.accountId, what.messages, what.count, event.folder)
      .then((selection) => {
        if (!selection || !allowed(userId)) return;
        return notifier.deliver(userId, event.accountId, event.folder, selection);
      })
      .catch((err) => log.error({ err, userId }, 'push: notification failed'));
  }

  return deps.bus.subscribe((userId: string, event: EngineEvent) => {
    if (event.type !== 'new_messages') return;
    if (pushDisabled(env)) return;
    push(userId, deps.verificationMails?.().quiet(event, { pushes: true }) ?? event);
  });
}
