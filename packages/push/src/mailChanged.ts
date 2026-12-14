import type { Logger } from '@plimail/core';
import { fanOutToDevices, type MobileFanoutDeps } from './mobile.ts';
import type { PushSendOptions } from './sender.ts';

/** The relay's reserved Topic (apps/push-relay providers/types.ts): APNs gets a silent background push. */
export const SYNC_TOPIC = 'sync';

/** What the app reads of a silent push: nothing but its type; it looks at its own mail and decides. */
export const MAIL_CHANGED_BODY = JSON.stringify({ v: 1, type: 'mail_changed' });

/**
 * Silent pushes are throttled by Apple (a few an hour per app, more are dropped without notice), so they are
 * short-lived, low urgency, and the sync topic collapses a waiting one into the next.
 */
export const MAIL_CHANGED_SEND: PushSendOptions = { ttl: 3600, urgency: 'low', topic: SYNC_TOPIC };

/** A WebSocket event that says mail was read, moved, deleted or flagged: a notification for it may be stale. */
export function changesMailState(event: { type: string; changes?: Array<{ is_read?: boolean }> }): boolean {
  switch (event.type) {
    case 'message_flags':
      // Starring or labelling changes no notification; only a read does.
      return (event.changes ?? []).some((c) => c.is_read === true);
    case 'folder_updated': // a move, delete, archive or junk through the API
    case 'folder_emptied':
    case 'flags_synced': // read or starred elsewhere, seen by a sync
    case 'sync_complete': // rows inserted or removed, a delete made in another mail client
      return true;
    default:
      return false;
  }
}

export type MailChangedPusher = {
  /** Records that this user's mail changed; the push goes out once things settle. Never throws. */
  changed(userId: string): void;
  /** Cancels what is waiting (shutdown, tests). */
  stop(): void;
};

export type MailChangedDeps = {
  devices: MobileFanoutDeps['devices'];
  send: MobileFanoutDeps['send'];
  log: Pick<Logger, 'warn' | 'error'>;
  retry?: MobileFanoutDeps['retry'];
  /** Wait after the first change, so a burst (a bulk delete, a sync) makes one push. Default 4 s. */
  settleMs?: number;
  /** At least this long between two pushes to one user. Default 90 s: Apple drops the excess anyway. */
  minIntervalMs?: number;
  now?: () => number;
  /** Tests: replace setTimeout. */
  schedule?: (fn: () => void, ms: number) => { cancel(): void };
};

const USERS_CAP = 10_000;

/**
 * Tells the iPhone app to look at its notifications again once mail changed elsewhere. The push carries no
 * mail and no message id: the app asks the server what is still unread and removes only the notifications of
 * messages that are gone or read, so a new-mail notification is never removed by mistake.
 * Android installs and browsers get nothing.
 */
export function createMailChangedPusher(deps: MailChangedDeps): MailChangedPusher {
  const settleMs = deps.settleMs ?? 4_000;
  const minIntervalMs = deps.minIntervalMs ?? 90_000;
  const now = deps.now ?? Date.now;
  const schedule =
    deps.schedule ??
    ((fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return { cancel: () => clearTimeout(timer) };
    });
  const waiting = new Map<string, { cancel(): void }>();
  const lastSent = new Map<string, number>();

  async function fire(userId: string) {
    waiting.delete(userId);
    lastSent.delete(userId); // reinsert last, so the cap evicts the idlest user
    lastSent.set(userId, now());
    if (lastSent.size > USERS_CAP) lastSent.delete(lastSent.keys().next().value as string);
    await fanOutToDevices(
      { devices: deps.devices, send: deps.send, log: deps.log, ...(deps.retry ? { retry: deps.retry } : {}) },
      userId,
      () => MAIL_CHANGED_BODY,
      { platform: 'ios', send: MAIL_CHANGED_SEND },
    );
  }

  return {
    changed(userId) {
      if (waiting.has(userId) || waiting.size >= USERS_CAP) return;
      const last = lastSent.get(userId);
      const delay = Math.max(settleMs, last === undefined ? 0 : last + minIntervalMs - now());
      waiting.set(
        userId,
        schedule(() => {
          fire(userId).catch((err) => deps.log.error({ err, userId }, 'push: mail_changed failed'));
        }, delay),
      );
    },
    stop() {
      for (const t of waiting.values()) t.cancel();
      waiting.clear();
    },
  };
}
