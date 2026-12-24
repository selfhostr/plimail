import type { Logger } from '@plimail/core';
import {
  fanOutToDevices,
  type MobileFanoutDeps,
  mobileNewMailPayload,
  payloadBudget,
  type RetryOptions,
  readableSnippet,
} from './mobile.ts';
import { type AlertMessage, newMailPayload } from './payload.ts';
import { applyNotifyRules, inQuietHours, NO_RULES, type NotifyRules, type ThreadIds } from './rules.ts';
import { PushEndpointRefused, type PushSender } from './sender.ts';
import type { PushStore } from './store.ts';

/**
 * The user's open pages that show the notifications themselves, because Web Push does not work in their browser
 * (specs/api/push.md#without-web-push): `any` before the costlier reads, `send` the browser payload, answering how
 * many browsers it reached.
 */
export type LivePush = {
  any(userId: string): boolean;
  send(userId: string, payload: Record<string, unknown>): number;
};

export type NotifierDeps = {
  /**
   * `notifyRules` and `threadIds` apply the user's notification rules (important senders, muted threads,
   * quiet hours); without them no rule applies beyond the account mute and its folders. `folderSpecialUse`
   * keeps the important-sender override out of Junk and Trash.
   */
  store: Pick<PushStore, 'list' | 'removeIds' | 'accountState' | 'unreadCount'> &
    Partial<Pick<PushStore, 'notifyRules' | 'threadIds' | 'folderSpecialUse' | 'snippet'>>;
  /** Null without VAPID keys: no browser subscription is pushed to, only the open pages (`live`). */
  send: PushSender | null;
  live?: LivePush;
  log: Pick<Logger, 'warn' | 'error'>;
  /**
   * The native app installs (`push_devices`). They get the same pushes, after the same mute, folder and
   * dedup checks, with the minimal payload of `mobileNewMailPayload`, through the relay.
   */
  devices?: MobileFanoutDeps['devices'];
  /**
   * Unread chat messages of the user (`unreadTotal` of chat.me: the same rules, never a second version of
   * them). Without it, or when it fails, the push carries no `badgeCount` and a client keeps its icon as it is.
   */
  chatUnread?: (userId: string) => Promise<number>;
  /** Retries of a native app send (tests pass no delays). */
  retry?: RetryOptions;
  /** Retries of a browser push on 429 and 5xx (tests pass a sleep that returns at once). */
  browserRetry?: BrowserRetryOptions;
  /** How long a message id stays remembered so a re-listed message does not alert twice. Default 10 minutes. */
  dedupMs?: number;
  now?: () => number;
};

/** What a push is about, once the account and the user's rules let it through. */
export type PushSelection = {
  messages: AlertMessage[];
  count: number;
  /** The devices of the account's choice; absent: all. */
  places?: 'all' | 'computer' | 'phone';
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
  /**
   * The messages that would push, after the account (mute, disabled, owner) and the user's rules: muted
   * threads dropped, then only important senders when the folder is not notified or quiet hours are on
   * (never in Junk or Trash).
   * Null when nothing pushes, also on a database error of the account read. Never throws.
   */
  select(
    userId: string,
    accountId: string,
    messages: AlertMessage[],
    alertCount: number | undefined,
    folder: string,
  ): Promise<PushSelection | null>;
  /** Sends a selection from `select` to every device of the user (dedup, payload, pruning). Never throws. */
  deliver(userId: string, accountId: string, folder: string, selection: PushSelection): Promise<void>;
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

export type BrowserRetryOptions = {
  /** Delays before each retry, in ms; a longer `Retry-After` of the push service wins. Default 1 s, then 5 s. */
  delays?: number[];
  /** The longest `Retry-After` honoured: past it the send is given up rather than held. Default 30 s. */
  maxRetryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * What a browser push service answers when the subscription itself is gone: 404 and 410 (RFC 8030). Only
 * these delete it. 400, 403 and 413 may come from our side (a payload we built too big, a misconfigured
 * VAPID key signing every push), and an endpoint the sender refuses may be a resolver or policy hiccup:
 * deleting on those could silently erase every subscription, so they are logged once and kept.
 */
const GONE_STATUSES = new Set([404, 410]);
const KEPT_REFUSALS = new Set([400, 403, 413]);

export function isDeadSubscription(err: unknown): boolean {
  return GONE_STATUSES.has((err as { statusCode?: number })?.statusCode as number);
}

/** A refusal that a retry will not fix but that does not prove the subscription dead: logged once, kept. */
export function isKeptRefusal(err: unknown): boolean {
  if (err instanceof PushEndpointRefused) return true;
  const e = err as { statusCode?: number; code?: string };
  return e?.code === 'ERR_PUSH_ENDPOINT_REFUSED' || KEPT_REFUSALS.has(e?.statusCode as number);
}

/** 429 or 5xx: the push service is busy or failing, the subscription may well be fine. */
const isRetryable = (status: number | undefined) =>
  status !== undefined && (status === 429 || (status >= 500 && status <= 599));

/** `Retry-After` of a web-push error (delta-seconds or an HTTP date), in ms; null when absent or unreadable. */
export function retryAfterMs(err: unknown, nowMs: number): number | null {
  const headers = (err as { headers?: Record<string, unknown> })?.headers;
  if (!headers || typeof headers !== 'object') return null;
  const raw = Object.entries(headers).find(([k]) => k.toLowerCase() === 'retry-after')?.[1];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs);
}

/**
 * A browser push with a bounded number of retries on 429 and 5xx, each after the larger of its delay and
 * the service's `Retry-After`. A `Retry-After` past `maxRetryAfterMs` ends the retries: the push is not held
 * longer than that. The last error is rethrown.
 */
export async function sendBrowserWithRetry(
  send: PushSender,
  target: Parameters<PushSender>[0],
  body: string,
  options: BrowserRetryOptions = {},
): Promise<void> {
  const delays = options.delays ?? [1_000, 5_000];
  const maxRetryAfter = options.maxRetryAfterMs ?? 30_000;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  for (let attempt = 0; ; attempt++) {
    try {
      await send(target, body);
      return;
    } catch (err) {
      const delay = delays[attempt];
      if (delay === undefined || !isRetryable((err as { statusCode?: number })?.statusCode)) throw err;
      const after = retryAfterMs(err, now());
      if (after !== null && after > maxRetryAfter) throw err;
      await sleep(Math.max(delay, after ?? 0));
    }
  }
}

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
  /** Message ids pushed to at least one device, with when. */
  const seen = new Map<string, number>();
  /** Message ids a delivery is sending right now: a concurrent delivery of the same mail skips them. */
  const inflight = new Set<string>();
  /** Subscription refusals already logged (`id:status`), bounded like the dedup. */
  const refusalsLogged = new Set<string>();

  /** The messages not pushed yet and not being pushed, claimed until `settle`. */
  function claim(messages: AlertMessage[]): AlertMessage[] {
    const t = now();
    for (const [id, at] of seen) {
      if (t - at <= dedupMs) break; // insertion order is time order
      seen.delete(id);
    }
    const out = messages.filter((m) => !seen.has(m.id) && !inflight.has(m.id));
    for (const m of out) inflight.add(m.id);
    return out;
  }

  /**
   * Ends a claim. Only a push that reached a device remembers its messages: when every send failed, the
   * next listing of the same mail tries again instead of being deduplicated for `dedupMs`.
   */
  function settle(messages: AlertMessage[], delivered: boolean): void {
    const t = now();
    for (const m of messages) {
      inflight.delete(m.id);
      if (!delivered) continue;
      seen.delete(m.id);
      seen.set(m.id, t);
      if (seen.size > DEDUP_CAP) seen.delete(seen.keys().next().value as string);
    }
  }

  async function rulesOf(userId: string): Promise<NotifyRules> {
    if (!store.notifyRules) return NO_RULES;
    try {
      return await store.notifyRules(userId);
    } catch (err) {
      // A push is never dropped because the rules could not be read: they only narrow it.
      log.warn({ err, userId }, 'push: notification rules unavailable, pushing without them');
      return NO_RULES;
    }
  }

  /**
   * The folder's special use, for the important-sender override. Fails closed: on a database error the
   * folder counts as Junk unless it is INBOX, so a spoofed important sender in spam never pushes because
   * of a read error.
   */
  async function specialUseOf(accountId: string, folder: string): Promise<string | null> {
    if (folder === 'INBOX' || !store.folderSpecialUse) return null;
    try {
      return await store.folderSpecialUse(accountId, folder);
    } catch (err) {
      log.warn({ err, accountId }, 'push: folder special use unavailable, no important-sender override');
      return '\\Junk';
    }
  }

  async function threadsOf(
    userId: string,
    rules: NotifyRules,
    messages: AlertMessage[],
  ): Promise<Map<string, ThreadIds> | undefined> {
    if (rules.mutedThreads.size === 0 || !store.threadIds) return undefined;
    try {
      return await store.threadIds(messages.map((m) => m.id));
    } catch (err) {
      log.warn({ err, userId }, 'push: thread ids unavailable, muted threads not applied');
      return undefined;
    }
  }

  async function select(
    userId: string,
    accountId: string,
    messages: AlertMessage[],
    alertCount: number | undefined,
    folder: string,
  ): Promise<PushSelection | null> {
    try {
      if (messages.length === 0) return null;
      // The account decides, read fresh: a muted or disabled account never pushes, and a mismatched owner never leaks.
      const state = await store.accountState(accountId);
      if (!state || state.userId !== userId || state.muted || !state.enabled) return null;
      const folderNotified = state.folders.includes(folder);
      const rules = await rulesOf(userId);
      // A folder that is not notified pushes only for important senders: none, no further read.
      if (!folderNotified && rules.vips.size === 0) return null;
      const at = new Date(now());
      const vipOnly = rules.vips.size > 0 && (!folderNotified || inQuietHours(rules.quietHours, at));
      const selection = applyNotifyRules({
        rules,
        messages,
        count: alertCount ?? messages.length,
        folderNotified,
        // Read only when the important-sender override decides.
        folderSpecialUse: vipOnly ? await specialUseOf(accountId, folder) : null,
        now: at,
        threads: await threadsOf(userId, rules, messages),
      });
      return selection && { ...selection, ...(state.places ? { places: state.places } : {}) };
    } catch (err) {
      log.error({ err, userId, accountId }, 'push: notification check failed');
      return null;
    }
  }

  async function deliver(userId: string, accountId: string, folder: string, selection: PushSelection) {
    let list: AlertMessage[] = [];
    let delivered = false;
    try {
      const { messages, places = 'all' } = selection;
      if (messages.length === 0) return;
      const onComputer = places !== 'phone';
      const subs = send && onComputer ? await store.list(userId) : [];
      // A user without a browser subscription or an app install costs no unread count and no dedup entry.
      const devices =
        send && places !== 'computer' && deps.devices && (await deps.devices.any(userId))
          ? deps.devices
          : null;
      const live = onComputer && deps.live?.any(userId) ? deps.live : null;
      if (subs.length === 0 && !devices && !live) return;

      const total = selection.count;
      list = claim(messages);
      if (list.length === 0) return;
      const count = Math.max(list.length, total - (messages.length - list.length));
      const payload = newMailPayload(list, count);
      // Without the unread count the push still goes out: a notification is never dropped for a badge.
      // Both counts are read once per user and send, together; a failing one leaves its field out.
      const [mail, chat] = await Promise.all([
        store.unreadCount(userId).then(
          (n) => n,
          (err) => {
            log.warn({ err, userId }, 'push: unread count unavailable, sending without badge');
            return null;
          },
        ),
        deps.chatUnread
          ? deps.chatUnread(userId).then(
              (n) => n,
              (err) => {
                log.warn(
                  { err, userId },
                  'push: chat unread count unavailable, sending without the icon count',
                );
                return null;
              },
            )
          : Promise.resolve(null),
      ]);
      if (mail !== null) payload.unreadCount = mail;
      if (mail !== null && chat !== null) payload.badgeCount = mail + chat;
      const body = JSON.stringify(payload);
      // The start of the text, for the apps that show previews; the push goes out without it on an error.
      const snippet =
        devices && store.snippet
          ? await store.snippet(list[list.length - 1]?.id ?? '').catch((err) => {
              log.warn({ err, userId }, 'push: snippet unavailable, sending without the start of the text');
              return null;
            })
          : null;

      const dead: number[] = [];
      let reached = live?.send(userId, payload) ?? 0;
      const browsers = Promise.allSettled(
        subs.map(async (s) => {
          if (!send) return;
          try {
            await sendBrowserWithRetry(send, s, body, deps.browserRetry);
            reached++;
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            if (isDeadSubscription(err)) dead.push(s.id);
            else if (isKeptRefusal(err)) {
              // Once per subscription and kind of refusal per process, so a refusal on every push stays one line.
              const key = `${s.id}:${status ?? 'refused'}`;
              if (refusalsLogged.has(key)) return;
              if (refusalsLogged.size >= DEDUP_CAP) refusalsLogged.clear();
              refusalsLogged.add(key);
              log.warn(
                { err, userId, endpoint: originOf(s.endpoint), status },
                'push: send refused, subscription kept',
              );
            } else log.warn({ err, userId, endpoint: originOf(s.endpoint), status }, 'push: send failed');
          }
        }),
      );
      const claimed = list;
      const apps =
        send && devices
          ? fanOutToDevices(
              { devices, send, log, ...(deps.retry ? { retry: deps.retry } : {}) },
              userId,
              (d) =>
                JSON.stringify(
                  mobileNewMailPayload(
                    accountId,
                    folder,
                    claimed,
                    count,
                    d.previews,
                    payload.unreadCount,
                    readableSnippet(snippet, d.locale),
                    payloadBudget(d),
                    payload.badgeCount,
                  ),
                ),
            )
          : Promise.resolve(0);
      const [, appsReached] = await Promise.all([browsers, apps]);
      delivered = reached + appsReached > 0;
      if (dead.length > 0) {
        await store
          .removeIds(dead)
          .catch((err) => log.error({ err, userId }, 'push: could not prune dead subscriptions'));
      }
    } catch (err) {
      log.error({ err, userId, accountId }, 'push: delivery failed');
    } finally {
      settle(list, delivered);
    }
  }

  async function notifyNewMail(
    userId: string,
    accountId: string,
    messages: AlertMessage[],
    alertCount?: number,
    folder = 'INBOX',
  ) {
    const selection = await select(userId, accountId, messages, alertCount, folder);
    if (selection) await deliver(userId, accountId, folder, selection);
  }

  async function wants(accountId: string, folder: string) {
    try {
      const state = await store.accountState(accountId);
      return !!state && !state.muted && state.enabled && state.folders.includes(folder);
    } catch {
      return false;
    }
  }

  return { notifyNewMail, wants, select, deliver };
}
