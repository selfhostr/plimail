import type { Logger } from '@plimail/core';
import { fanOutToDevices, type MobileFanoutDeps, mobileNewMailPayload, type RetryOptions } from './mobile.ts';
import { type AlertMessage, newMailPayload } from './payload.ts';
import type { PushSender } from './sender.ts';
import type { PushStore } from './store.ts';

export type NotifierDeps = {
  store: Pick<PushStore, 'list' | 'removeIds' | 'accountState' | 'unreadCount'>;
  send: PushSender;
  log: Pick<Logger, 'warn' | 'error'>;
  /**
   * The native app installs (`push_devices`). They get the same pushes, after the same mute, folder and
   * dedup checks, with the minimal payload of `mobileNewMailPayload`, through the relay.
   */
  devices?: MobileFanoutDeps['devices'];
  /** Retries of a native app send (tests pass no delays). */
  retry?: RetryOptions;
  /** How long a message id stays remembered so a re-listed message does not alert twice. Default 10 minutes. */
  dedupMs?: number;
  now?: () => number;
};

export type NewMailNotifier = {
  /**
   * Pushes new INBOX mail to every device of the user. `alertCount` is the number of alerting messages
   * (`messages` carries at most the last few); defaults to `messages.length`. Never throws: one bad
   * device or a database error is logged and must not block the sync that called it.
   */
  notifyNewMail(
    userId: string,
    accountId: string,
    messages: AlertMessage[],
    alertCount?: number,
    /** IMAP path the mail arrived in. Default INBOX. The push goes out only when the account notifies for it. */
    folder?: string,
  ): Promise<void>;
  /** Whether the account is set to push for `folder` (and is not muted or disabled); false on any error. */
  wants(accountId: string, folder: string): Promise<boolean>;
};

type NewMessagesLike = {
  folder: string;
  messages: AlertMessage[];
  count: number;
  alertMessages: AlertMessage[];
  alertCount: number;
};

/**
 * What a `new_messages` event pushes. INBOX: the alerts, which the engine already filtered (rules, mute,
 * INV-23). Any other folder: the engine alerts for none (toasts and sounds are INBOX only), so a folder the
 * user chose to be notified about pushes its new unread mail, `messages`, which is new to the database
 * and unread only (a first sync or backfill lists none). Null when there is nothing to push.
 */
export function pushableOf(e: NewMessagesLike): { messages: AlertMessage[]; count: number } | null {
  const inbox = e.folder === 'INBOX';
  const messages = inbox ? e.alertMessages : e.messages;
  if (messages.length === 0) return null;
  return { messages, count: inbox ? e.alertCount : e.count };
}

const DEDUP_CAP = 5000;

/** An endpoint's path is a capability (anyone holding it can push to the device): logs get the host only. */
function originOf(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return 'invalid';
  }
}

export function createNewMailNotifier(deps: NotifierDeps): NewMailNotifier {
  const { store, send, log } = deps;
  const dedupMs = deps.dedupMs ?? 10 * 60_000;
  const now = deps.now ?? Date.now;
  const seen = new Map<string, number>();

  function fresh(messages: AlertMessage[]): AlertMessage[] {
    const t = now();
    for (const [id, at] of seen) {
      if (t - at <= dedupMs) break; // insertion order is time order
      seen.delete(id);
    }
    const out = messages.filter((m) => !seen.has(m.id));
    for (const m of out) {
      seen.set(m.id, t);
      if (seen.size > DEDUP_CAP) seen.delete(seen.keys().next().value as string);
    }
    return out;
  }

  async function notifyNewMail(
    userId: string,
    accountId: string,
    messages: AlertMessage[],
    alertCount?: number,
    folder = 'INBOX',
  ) {
    try {
      if (messages.length === 0) return;
      // The account decides, read fresh: a muted or disabled account never pushes, and a mismatched owner never leaks.
      const state = await store.accountState(accountId);
      if (!state || state.userId !== userId || state.muted || !state.enabled) return;
      if (!state.folders.includes(folder)) return;

      const subs = await store.list(userId);
      // A user without a browser subscription or an app install costs no unread count and no dedup entry.
      const devices = deps.devices && (await deps.devices.any(userId)) ? deps.devices : null;
      if (subs.length === 0 && !devices) return;

      const total = alertCount ?? messages.length;
      const list = fresh(messages);
      if (list.length === 0) return;
      const count = Math.max(list.length, total - (messages.length - list.length));

      const payload = newMailPayload(list, count);
      // Without the unread count the push still goes out: a notification is never dropped for a badge.
      try {
        payload.unreadCount = await store.unreadCount(userId);
      } catch (err) {
        log.warn({ err, userId }, 'push: unread count unavailable, sending without badge');
      }
      const body = JSON.stringify(payload);

      const stale: number[] = [];
      const browsers = Promise.allSettled(
        subs.map(async (s) => {
          try {
            await send(s, body);
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) stale.push(s.id);
            else log.warn({ err, userId, endpoint: originOf(s.endpoint) }, 'push: send failed');
          }
        }),
      );
      const apps = devices
        ? fanOutToDevices({ devices, send, log, ...(deps.retry ? { retry: deps.retry } : {}) }, userId, (d) =>
            JSON.stringify(
              mobileNewMailPayload(accountId, folder, list, count, d.previews, payload.unreadCount),
            ),
          )
        : Promise.resolve();
      await Promise.all([browsers, apps]);
      if (stale.length > 0) {
        await store
          .removeIds(stale)
          .catch((err) => log.error({ err, userId }, 'push: could not prune expired subscriptions'));
      }
    } catch (err) {
      log.error({ err, userId, accountId }, 'push: notifyNewMail failed');
    }
  }

  async function wants(accountId: string, folder: string) {
    try {
      const state = await store.accountState(accountId);
      return !!state && !state.muted && state.enabled && state.folders.includes(folder);
    } catch {
      return false;
    }
  }

  return { notifyNewMail, wants };
}
