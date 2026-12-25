import { isEncryptedSnippet } from '@plimail/contract';
import type { Logger } from '@plimail/core';
import type { MobilePlatform, PushDeviceStore, PushDeviceTarget } from './devices.ts';
import {
  AES128GCM_OVERHEAD,
  type AlertMessage,
  MAX_CIPHERTEXT_BYTES,
  MAX_PAYLOAD_JSON_BYTES,
  truncateGraphemes,
} from './payload.ts';
import { instanceRelayBudget, type RelayBudget } from './relayBudget.ts';
import { retryAfterMs } from './retryAfter.ts';
import type { PushSender, PushSendOptions } from './sender.ts';
import { sealXWing, XWING_FRAME_OVERHEAD } from './xwing.ts';

/**
 * What a native app gets (specs/api/push.md#payload). No mail content by default: the account, the folder,
 * how many and which message, so the app fetches the rest over its own authenticated connection. The
 * sender, the subject and the start of the text only when the install asked for previews.
 */
export type MobilePushPayload = {
  v: 1;
  type: 'new_mail';
  accountId: string;
  folder: string;
  count: number;
  /** The latest of the messages the push is about. */
  messageId: string;
  unreadCount?: number;
  /** What the app icon shows: unread mail plus unread chat messages; left out when either is unknown. */
  badgeCount?: number;
  /** Only with previews on. */
  from?: string;
  /** Only with previews on. */
  subject?: string;
  /** The start of the text, on one line: only with previews on, and when the message's snippet is known. */
  preview?: string;
};

const encoder = new TextEncoder();
const MAX_FROM_JSON_BYTES = 300;
/** A few lines under the subject on a lock screen, not the message. */
const MAX_PREVIEW_JSON_BYTES = 600;
/** Below this, a cut text says nothing: left out. */
const MIN_PREVIEW_JSON_BYTES = 24;

const jsonBytes = (text: string) => encoder.encode(JSON.stringify(text)).length - 2;

/** Largest JSON that still fits the relay's cap once sealed with X-Wing, then encrypted with RFC 8291. */
export const MAX_XWING_PAYLOAD_JSON_BYTES = MAX_CIPHERTEXT_BYTES - AES128GCM_OVERHEAD - XWING_FRAME_OVERHEAD;

/** How many bytes of JSON a push to this install may take: less with the X-Wing layer. */
export const payloadBudget = (device: Pick<PushDeviceTarget, 'xwing'>): number =>
  device.xwing ? MAX_XWING_PAYLOAD_JSON_BYTES : MAX_PAYLOAD_JSON_BYTES;

/** Install ids already warned about a failed X-Wing seal: one line per install, not one per push. */
const xwingWarned = new Set<string>();
const XWING_WARNED_CAP = 10_000;

/** The payload without what the previews add (sender, subject, start of the text). */
function withoutPreviews(json: string): string {
  const payload = JSON.parse(json) as Partial<MobilePushPayload>;
  delete payload.from;
  delete payload.subject;
  delete payload.preview;
  return JSON.stringify(payload);
}

/**
 * What goes to the install: the JSON sealed to its X-Wing key when it registered one, else the JSON as is
 * (RFC 8291 alone, as for Android and iOS before 26). Fails closed: when the seal fails, or the JSON is too
 * long for it, the previews (sender, subject, start of the text) are dropped and the rest is sealed again,
 * or sent with RFC 8291 only if that fails too. The push still goes out, without mail content the install
 * asked to be post-quantum protected. Logged once per install.
 */
export function deviceBody(
  device: PushDeviceTarget,
  json: string,
  log: Pick<Logger, 'warn'>,
  userId: string,
): string | Buffer {
  if (!device.xwing) return json;
  const seal = (text: string) => {
    const plain = encoder.encode(text);
    if (plain.length > MAX_XWING_PAYLOAD_JSON_BYTES) throw new Error('payload too long for the X-Wing layer');
    return sealXWing(Buffer.from(device.xwing as string, 'base64url'), plain);
  };
  try {
    return seal(json);
  } catch (err) {
    let bare: string;
    try {
      bare = withoutPreviews(json);
    } catch {
      bare = JSON.stringify({ v: 1, type: 'new_mail' });
    }
    let out: string | Buffer;
    let sealed = true;
    try {
      out = seal(bare);
    } catch {
      out = bare;
      sealed = false;
    }
    if (!xwingWarned.has(device.id)) {
      xwingWarned.add(device.id);
      if (xwingWarned.size > XWING_WARNED_CAP)
        xwingWarned.delete(xwingWarned.values().next().value as string);
      log.warn(
        { err, userId, device: device.id },
        sealed
          ? 'push: X-Wing encryption failed, sent sealed without previews'
          : 'push: X-Wing encryption failed, sent with RFC 8291 only and without previews',
      );
    }
    return out;
  }
}

const ENCRYPTED: Record<string, string> = {
  fr: 'Message chiffré',
  en: 'Encrypted message',
  de: 'Verschlüsselte Nachricht',
  it: 'Messaggio cifrato',
};

/** The start of the text as a person reads it: an encrypted message has none, and says so in the app's language. */
export function readableSnippet(snippet: string | null, locale: string | undefined): string | null {
  if (!isEncryptedSnippet(snippet)) return snippet;
  return ENCRYPTED[(locale ?? '').slice(0, 2).toLowerCase()] ?? (ENCRYPTED.en as string);
}

export function mobileNewMailPayload(
  accountId: string,
  folder: string,
  messages: AlertMessage[],
  count: number,
  previews: boolean,
  unreadCount?: number,
  /** The latest message's snippet (`messages.snippet`), when the sync read it. */
  snippet?: string | null,
  /** payloadBudget of the install. */
  maxJsonBytes: number = MAX_PAYLOAD_JSON_BYTES,
  badgeCount?: number,
): MobilePushPayload {
  const latest = messages[messages.length - 1];
  if (!latest) throw new Error('mobileNewMailPayload needs at least one message');
  const payload: MobilePushPayload = {
    v: 1,
    type: 'new_mail',
    accountId,
    folder,
    count,
    messageId: latest.id,
  };
  if (unreadCount !== undefined) payload.unreadCount = unreadCount;
  if (badgeCount !== undefined) payload.badgeCount = badgeCount;
  if (!previews) return payload;
  // The folder is a path of any length too, but the app needs it whole: previews give way first, the text
  // before the subject, the subject before the sender.
  const room =
    maxJsonBytes - encoder.encode(JSON.stringify({ ...payload, from: '', subject: '', preview: '' })).length;
  if (room <= 16) return payload;
  const from = truncateGraphemes(
    latest.fromName || latest.fromEmail || '',
    Math.min(MAX_FROM_JSON_BYTES, Math.floor(room / 2)),
  );
  const subject = truncateGraphemes(latest.subject ?? '', room - jsonBytes(from));
  const left = Math.min(MAX_PREVIEW_JSON_BYTES, room - jsonBytes(from) - jsonBytes(subject));
  const text = (snippet ?? '').replace(/\s+/g, ' ').trim();
  const preview = left >= MIN_PREVIEW_JSON_BYTES ? truncateGraphemes(text, left) : '';
  if (from) payload.from = from;
  if (subject) payload.subject = subject;
  if (preview) payload.preview = preview;
  return payload;
}

export type RetryOptions = {
  /**
   * Delays before each retry, in ms. Default one retry after 2 s: the relay already backs off on FCM and
   * APNs, and a retry after a socket timeout may deliver twice.
   */
  delays?: number[];
  sleep?: (ms: number) => Promise<void>;
  /** 0 to 1, spreads what waited for the same minute. Default Math.random. */
  random?: () => number;
  /** Asked after a wait: whether the push is still worth sending. Absent, or a failure: it is. */
  wanted?: () => Promise<boolean>;
};

/** Longest a real message waits for a limit to pass: later than that it is no longer a notification. */
export const LIMIT_WAIT_MS = 30_000;
/** Pushes that may wait at once in this process; one more is dropped as before. */
const MAX_WAITING = 1_000;
let waiting = 0;

/**
 * Waits once for a limit (429, or the instance's own minute) to pass, a few seconds at most, so that a real message
 * is late rather than lost. False when it cannot: a silent push, or too many waiting already.
 */
async function waitForLimit(ms: number, urgency: PushSendOptions['urgency'], options: RetryOptions) {
  if (urgency === 'low' || urgency === 'very-low' || waiting >= MAX_WAITING) return false;
  const spread = (options.random ?? Math.random)() * 2_000;
  waiting++;
  try {
    await (options.sleep ?? defaultSleep)(Math.min(LIMIT_WAIT_MS, Math.max(1_000, ms)) + spread);
  } finally {
    waiting--;
  }
  return true;
}

/** After a wait: false when the person has read, meanwhile and elsewhere, what the push announces. */
const stillWanted = async (options: RetryOptions): Promise<boolean> =>
  (await options.wanted?.().catch(() => true)) ?? true;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Errors of the connection itself (Node's codes), and web-push's own socket timeout. */
const NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE']);

/**
 * Worth another try: the connection to the relay failed, or the relay is unavailable (503) or timed out
 * (504). Not 429 (a limit: `sendWithRetry` waits for it apart), never 502 (the relay already retried
 * the provider), never any other refusal, and never an error that is not a network one (a bad key, a bug).
 */
export function isTransient(err: unknown): boolean {
  const e = err as { statusCode?: number; code?: string; message?: string };
  if (e?.statusCode !== undefined) return e.statusCode === 503 || e.statusCode === 504;
  return (typeof e?.code === 'string' && NETWORK_CODES.has(e.code)) || e?.message === 'Socket timeout';
}

/**
 * `send` with a bounded number of retries on transient failures, and one more after a 429 (`waitForLimit`); the last
 * error is rethrown. False when the push was given up after a wait, no longer wanted (`RetryOptions.wanted`).
 */
export async function sendWithRetry(
  send: PushSender,
  target: PushDeviceTarget,
  body: string | Buffer,
  options: RetryOptions = {},
  sendOptions?: PushSendOptions,
): Promise<boolean> {
  const delays = options.delays ?? [2_000];
  const sleep = options.sleep ?? defaultSleep;
  let waited = false;
  for (let attempt = 0; ; attempt++) {
    try {
      await (sendOptions ? send(target, body, sendOptions) : send(target, body));
      return true;
    } catch (err) {
      if ((err as { statusCode?: number })?.statusCode === 429 && !waited) {
        waited = true;
        const after = retryAfterMs(err, Date.now()) ?? LIMIT_WAIT_MS;
        if (!(await waitForLimit(after, sendOptions?.urgency, options))) throw err;
        if (!(await stillWanted(options))) return false;
        attempt--;
        continue;
      }
      const delay = delays[attempt];
      if (delay === undefined || !isTransient(err)) throw err;
      await sleep(delay);
      if (!(await stillWanted(options))) return false;
    }
  }
}

export type MobileFanoutDeps = {
  devices: Pick<PushDeviceStore, 'any' | 'targets' | 'removeIds' | 'touch'>;
  send: PushSender;
  log: Pick<Logger, 'warn' | 'error'>;
  retry?: RetryOptions;
  /** The instance's budget at the relay. Default: the one every fan-out of this process shares. */
  budget?: RelayBudget;
};

/** When each user's dropped sends were last logged: one line a minute. */
const droppedLogged = new Map<string, number>();
const DROPPED_CAP = 10_000;

function logDropped(log: Pick<Logger, 'warn'>, userId: string, dropped: number) {
  const t = Date.now();
  const last = droppedLogged.get(userId);
  if (last !== undefined && t >= last && t - last < 60_000) return;
  droppedLogged.delete(userId);
  droppedLogged.set(userId, t);
  if (droppedLogged.size > DROPPED_CAP) droppedLogged.delete(droppedLogged.keys().next().value as string);
  log.warn({ userId, dropped }, "push: native app sends dropped, the relay's limit is reached");
}

/**
 * Sends `bodyOf(device)`, a JSON payload within `payloadBudget(device)`, to every install of the user,
 * through `deviceBody`. 404/410 (the relay, or APNs/FCM through it, says
 * the device is gone) drops the install; other failures are logged with the install id only (the
 * endpoint is a capability). When the instance's minute at the relay is spent, a real message waits a few seconds
 * and tries once more; a silent one, or one of a user far ahead of the others, is dropped (relayBudget.ts).
 * Resolves to the number of installs the push reached. Never throws.
 */
export async function fanOutToDevices(
  deps: MobileFanoutDeps,
  userId: string,
  bodyOf: (device: PushDeviceTarget) => string,
  /**
   * `platform`: only the installs of that app; `feature`: only the installs that declared it (`features` of their
   * registration); `send`: TTL, urgency and topic of the push; `wanted`: see RetryOptions.
   */
  options: {
    platform?: MobilePlatform;
    feature?: string;
    send?: PushSendOptions;
    wanted?: () => Promise<boolean>;
  } = {},
): Promise<number> {
  const { devices, send, log } = deps;
  try {
    const targets = (await devices.targets(userId)).filter(
      (d) =>
        (!options.platform || d.platform === options.platform) &&
        (!options.feature || (d.features ?? []).includes(options.feature)),
    );
    const budget = deps.budget ?? instanceRelayBudget;
    let dropped = 0;
    const retry: RetryOptions = { ...deps.retry, ...(options.wanted ? { wanted: options.wanted } : {}) };
    const urgency = options.send?.urgency;
    /** Whether the push may go out now, or after a short wait when only the minute is spent. */
    const admitted = async (): Promise<boolean> => {
      const refusal = budget.take(userId, urgency);
      if (!refusal) return true;
      if (refusal.reason === 'full' && (await waitForLimit(refusal.waitMs, urgency, retry))) {
        if (!(await stillWanted(retry))) return false;
        if (!budget.take(userId, urgency)) return true;
      }
      dropped++;
      return false;
    };
    const gone: string[] = [];
    const delivered: string[] = [];
    await Promise.allSettled(
      targets.map(async (d) => {
        try {
          if (!(await admitted())) return;
          const body = deviceBody(d, bodyOf(d), log, userId);
          if (await sendWithRetry(send, d, body, retry, options.send)) delivered.push(d.id);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) gone.push(d.id);
          else log.warn({ err, userId, device: d.id, status }, 'push: native app send failed');
        }
      }),
    );
    if (dropped > 0) logDropped(log, userId, dropped);
    if (gone.length > 0) {
      await devices
        .removeIds(gone)
        .catch((err) => log.error({ err, userId }, 'push: could not drop gone native app installs'));
    }
    if (delivered.length > 0) {
      await devices
        .touch(delivered)
        .catch((err) => log.warn({ err, userId }, 'push: last_push_at not saved'));
    }
    return delivered.length;
  } catch (err) {
    log.error({ err, userId }, 'push: native app push failed');
    return 0;
  }
}
