import type { Logger } from '@plimail/core';
import type { PushDeviceStore, PushDeviceTarget } from './devices.ts';
import { type AlertMessage, MAX_PAYLOAD_JSON_BYTES, truncateGraphemes } from './payload.ts';
import type { PushSender } from './sender.ts';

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

export function mobileNewMailPayload(
  accountId: string,
  folder: string,
  messages: AlertMessage[],
  count: number,
  previews: boolean,
  unreadCount?: number,
  /** The latest message's snippet (`messages.snippet`), when the sync read it. */
  snippet?: string | null,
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
  if (!previews) return payload;
  // The folder is a path of any length too, but the app needs it whole: previews give way first, the text
  // before the subject, the subject before the sender.
  const room =
    MAX_PAYLOAD_JSON_BYTES -
    encoder.encode(JSON.stringify({ ...payload, from: '', subject: '', preview: '' })).length;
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
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Errors of the connection itself (Node's codes), and web-push's own socket timeout. */
const NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE']);

/**
 * Worth another try: the connection to the relay failed, or the relay is unavailable (503) or timed out
 * (504). Never 429 (a relay limit, retrying spends it for everyone), never 502 (the relay already retried
 * the provider), never any other refusal, and never an error that is not a network one (a bad key, a bug).
 */
export function isTransient(err: unknown): boolean {
  const e = err as { statusCode?: number; code?: string; message?: string };
  if (e?.statusCode !== undefined) return e.statusCode === 503 || e.statusCode === 504;
  return (typeof e?.code === 'string' && NETWORK_CODES.has(e.code)) || e?.message === 'Socket timeout';
}

/** `send` with a bounded number of retries on transient failures; the last error is rethrown. */
export async function sendWithRetry(
  send: PushSender,
  target: PushDeviceTarget,
  body: string,
  options: RetryOptions = {},
): Promise<void> {
  const delays = options.delays ?? [2_000];
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    try {
      await send(target, body);
      return;
    } catch (err) {
      const delay = delays[attempt];
      if (delay === undefined || !isTransient(err)) throw err;
      await sleep(delay);
    }
  }
}

export type MobileFanoutDeps = {
  devices: Pick<PushDeviceStore, 'any' | 'targets' | 'removeIds' | 'touch'>;
  send: PushSender;
  log: Pick<Logger, 'warn' | 'error'>;
  retry?: RetryOptions;
};

/**
 * Sends `bodyOf(device)` to every install of the user. 404/410 (the relay, or APNs/FCM through it, says
 * the device is gone) drops the install; other failures are logged with the install id only (the
 * endpoint is a capability). Never throws.
 */
export async function fanOutToDevices(
  deps: MobileFanoutDeps,
  userId: string,
  bodyOf: (device: PushDeviceTarget) => string,
): Promise<void> {
  const { devices, send, log } = deps;
  try {
    const targets = await devices.targets(userId);
    if (targets.length === 0) return;
    const gone: string[] = [];
    const delivered: string[] = [];
    await Promise.allSettled(
      targets.map(async (d) => {
        try {
          await sendWithRetry(send, d, bodyOf(d), deps.retry);
          delivered.push(d.id);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) gone.push(d.id);
          else log.warn({ err, userId, device: d.id, status }, 'push: native app send failed');
        }
      }),
    );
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
  } catch (err) {
    log.error({ err, userId }, 'push: native app push failed');
  }
}
