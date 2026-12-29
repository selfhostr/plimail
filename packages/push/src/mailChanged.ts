import type { Logger } from '@plimail/core';
import { fanOutToDevices, type MobileFanoutDeps } from './mobile.ts';
import { PUSH_TTL_SECONDS, type PushSendOptions } from './sender.ts';

/** The relay's reserved Topic (apps/push-relay/src/apns.rs): APNs gets a silent background push. */
export const SYNC_TOPIC = 'sync';

/** What the app reads of a silent push: nothing but its type; it looks at its own mail and decides. */
export const MAIL_CHANGED_BODY = JSON.stringify({ v: 1, type: 'mail_changed' });

/**
 * Silent pushes are throttled by Apple (a few an hour per app, more are dropped without notice), so they are
 * short-lived, low urgency, and the sync topic collapses a waiting one into the next.
 */
export const MAIL_CHANGED_SEND: PushSendOptions = { ttl: 3600, urgency: 'low', topic: SYNC_TOPIC };

/**
 * The same push once nothing is unread at all: it also asks the relay to put the icon at 0. Apple shows a badge at
 * once, on a phone in low power or whose app was force-quit too, and does not count it as a silent push. Only the
 * zero is ever said outside the encryption: a count would tell the relay and Apple how much mail waits.
 * It is kept for a day, as a new mail is: a phone that was off gets it when it comes back.
 */
export const CLEAR_BADGE_SEND: PushSendOptions = {
  ttl: PUSH_TTL_SECONDS,
  urgency: 'normal',
  topic: SYNC_TOPIC,
  clearBadge: true,
};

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

/** The user read a chat conversation, on any device. */
export const readsChat = (event: { type: string; kind?: string }): boolean =>
  event.type === 'chat' && event.kind === 'read';

export type MailChangedPusher = {
  /** Records that this user's mail changed; the push goes out once things settle. Never throws. */
  changed(userId: string): void;
  /** A conversation was read: only the icon may have to follow (chat/push.ts takes the notification off). */
  chatRead(userId: string): void;
  /**
   * New mail, or a chat message pushed to their phones, may have put a number on the icon: the next time nothing is
   * unread, it is cleared at once again. Not a chat message they read on the computer as it comes, or each would push.
   */
  arrived(userId: string): void;
  /** Cancels what is waiting (shutdown, tests). */
  stop(): void;
};

export type MailChangedDeps = {
  devices: MobileFanoutDeps['devices'];
  send: MobileFanoutDeps['send'];
  log: Pick<Logger, 'warn' | 'error'>;
  retry?: MobileFanoutDeps['retry'];
  /** What the app icon should show: unread mail plus unread chat. Absent, or a failure: the icon is left to the app. */
  badge?: (userId: string) => Promise<number>;
  /** Wait after the first change, so a burst (a bulk delete, a sync) makes one push. Default 4 s. */
  settleMs?: number;
  /** At least this long between two silent pushes to one user. Default 90 s: Apple drops the excess anyway. */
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
 * Once nothing is unread, the push itself puts the icon at 0 (CLEAR_BADGE_SEND), whether the app wakes or not.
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
  /** `mail`: mail changed, not only a chat read. `held`: settled, waiting for the interval. */
  const waiting = new Map<string, { cancel(): void; mail: boolean; held: boolean }>();
  const lastSent = new Map<string, number>();
  /** The users whose icon was put at 0, with nothing new since. */
  const cleared = new Set<string>();

  function wait(userId: string, ms: number, mail: boolean, held: boolean) {
    const timer = schedule(() => {
      waiting.delete(userId);
      settled(userId, mail).catch((err) => deps.log.error({ err, userId }, 'push: mail_changed failed'));
    }, ms);
    waiting.set(userId, { ...timer, mail, held });
  }

  function note(userId: string, mail: boolean) {
    const before = waiting.get(userId);
    if (before && !before.held && (before.mail || !mail)) return;
    if (!before && waiting.size >= USERS_CAP) return;
    before?.cancel();
    wait(userId, settleMs, mail || before?.mail === true, false);
  }

  async function nothingUnread(userId: string): Promise<boolean> {
    if (!deps.badge) return false;
    try {
      return (await deps.badge(userId)) === 0;
    } catch (err) {
      deps.log.warn({ err, userId }, 'push: icon count unavailable');
      return false;
    }
  }

  async function settled(userId: string, mail: boolean) {
    // Nobody to tell: nothing is counted.
    if (!(await deps.devices.any(userId))) return;
    const zero = await nothingUnread(userId);
    if (!zero) cleared.delete(userId);
    if (zero && !cleared.has(userId)) {
      // Before the send: a mail that arrives meanwhile takes it off again.
      cleared.add(userId);
      if (cleared.size > USERS_CAP) cleared.delete(cleared.values().next().value as string);
      if ((await push(userId, CLEAR_BADGE_SEND)) === 0) cleared.delete(userId);
      return;
    }
    if (!mail) return;
    const last = lastSent.get(userId);
    const left = last === undefined ? 0 : last + minIntervalMs - now();
    if (left > 0) {
      // A change noted meanwhile has its own wait.
      if (!waiting.has(userId)) wait(userId, left, true, true);
      return;
    }
    // Apple holds one push per app for a phone that is off, the last: it must still say 0.
    await push(userId, zero ? { ...CLEAR_BADGE_SEND, urgency: 'low' } : MAIL_CHANGED_SEND);
  }

  function push(userId: string, send: PushSendOptions): Promise<number> {
    lastSent.delete(userId); // reinsert last, so the cap evicts the idlest user
    lastSent.set(userId, now());
    if (lastSent.size > USERS_CAP) lastSent.delete(lastSent.keys().next().value as string);
    return fanOutToDevices(
      { devices: deps.devices, send: deps.send, log: deps.log, ...(deps.retry ? { retry: deps.retry } : {}) },
      userId,
      () => MAIL_CHANGED_BODY,
      // A 0 that had to wait is not sent once something is unread again.
      { platform: 'ios', send, ...(send.clearBadge ? { wanted: () => nothingUnread(userId) } : {}) },
    );
  }

  return {
    changed: (userId) => note(userId, true),
    chatRead: (userId) => note(userId, false),
    arrived: (userId) => void cleared.delete(userId),
    stop() {
      for (const t of waiting.values()) t.cancel();
      waiting.clear();
    },
  };
}
