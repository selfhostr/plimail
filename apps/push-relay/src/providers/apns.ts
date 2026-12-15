import { createPrivateKey, type KeyObject, sign } from 'node:crypto';
import { type ClientHttp2Session, connect, constants } from 'node:http2';
import type { Registration } from '../store.ts';
import {
  CIPHERTEXT_KEY,
  type Delivery,
  type DeliveryResult,
  highPriority,
  isBackground,
  type Provider,
} from './types.ts';

export type ApnsConfig = {
  teamId: string;
  keyId: string;
  /** The .p8 key, PEM. */
  privateKey: string;
  /** The app's bundle id, sent as apns-topic. */
  bundleId: string;
  productionUrl: string;
  sandboxUrl: string;
};

export const APNS_PRODUCTION = 'https://api.push.apple.com';
export const APNS_SANDBOX = 'https://api.sandbox.push.apple.com';

/** Apple refuses tokens older than an hour and throttles ones renewed more often than every 20 minutes. */
const TOKEN_REFRESH_MS = 40 * 60 * 1000;

/**
 * A visible alert with mutable-content, so iOS runs the app's Notification Service Extension, which decrypts
 * the ciphertext and rewrites the notification. The placeholder title is what shows if the extension fails.
 */
export function apnsPayload(d: Delivery) {
  // A silent push: no alert, so no extension runs; iOS wakes the app (UIBackgroundModes: remote-notification).
  if (isBackground(d))
    return { aps: { 'content-available': 1 }, [CIPHERTEXT_KEY]: d.ciphertext.toString('base64url') };
  return {
    aps: { alert: { title: 'New mail' }, 'mutable-content': 1 },
    [CIPHERTEXT_KEY]: d.ciphertext.toString('base64url'),
  };
}

/** Reasons for which the device token will never work again (the app is gone or the token belongs elsewhere). */
const GONE_REASONS = new Set(['Unregistered', 'BadDeviceToken', 'DeviceTokenNotForTopic']);

export class ApnsProvider implements Provider {
  private readonly config: ApnsConfig;
  private readonly key: KeyObject;
  private readonly now: () => number;
  private jwt: { token: string; at: number } | null = null;
  private readonly sessions = new Map<string, ClientHttp2Session>();

  constructor(config: ApnsConfig, now: () => number = Date.now) {
    this.config = config;
    this.key = createPrivateKey(config.privateKey);
    this.now = now;
  }

  private bearer(): string {
    if (this.jwt && this.now() - this.jwt.at < TOKEN_REFRESH_MS) return this.jwt.token;
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const unsigned = `${enc({ alg: 'ES256', kid: this.config.keyId })}.${enc({
      iss: this.config.teamId,
      iat: Math.floor(this.now() / 1000),
    })}`;
    const sig = sign('sha256', Buffer.from(unsigned), { key: this.key, dsaEncoding: 'ieee-p1363' });
    this.jwt = { token: `${unsigned}.${sig.toString('base64url')}`, at: this.now() };
    return this.jwt.token;
  }

  /** One long-lived HTTP/2 connection per gateway, as Apple asks; dropped on error so the next push reconnects. */
  private session(origin: string): ClientHttp2Session {
    const open = this.sessions.get(origin);
    if (open && !open.closed && !open.destroyed) return open;
    const s = connect(origin);
    const drop = () => {
      if (this.sessions.get(origin) === s) this.sessions.delete(origin);
    };
    s.on('error', drop);
    s.on('goaway', drop);
    s.on('close', drop);
    s.unref();
    this.sessions.set(origin, s);
    return s;
  }

  send(reg: Registration, d: Delivery): Promise<DeliveryResult> {
    const origin = reg.sandbox ? this.config.sandboxUrl : this.config.productionUrl;
    const headers: Record<string, string> = {
      [constants.HTTP2_HEADER_METHOD]: 'POST',
      [constants.HTTP2_HEADER_PATH]: `/3/device/${encodeURIComponent(reg.deviceToken)}`,
      authorization: `bearer ${this.bearer()}`,
      'apns-topic': this.config.bundleId,
      // Apple requires priority 5 for a background push (10 is refused) and throttles them: a few an hour.
      'apns-push-type': isBackground(d) ? 'background' : 'alert',
      'apns-priority': !isBackground(d) && highPriority(d.urgency) ? '10' : '5',
      // 0 means deliver now or never, which is what TTL: 0 asks for.
      'apns-expiration': d.ttl === 0 ? '0' : String(Math.floor(this.now() / 1000) + d.ttl),
      'content-type': 'application/json',
    };
    if (d.topic) headers['apns-collapse-id'] = d.topic;
    const body = JSON.stringify(apnsPayload(d));

    return new Promise((resolve) => {
      let req: ReturnType<ClientHttp2Session['request']>;
      try {
        req = this.session(origin).request(headers);
      } catch (err) {
        resolve({ ok: false, gone: false, retryable: true, reason: `APNs: ${(err as Error).message}` });
        return;
      }
      req.setTimeout(10_000, () => req.close(constants.NGHTTP2_CANCEL));
      let status = 0;
      let text = '';
      req.setEncoding('utf8');
      req.on('response', (h) => {
        status = Number(h[constants.HTTP2_HEADER_STATUS]);
      });
      req.on('data', (chunk: string) => {
        text += chunk;
      });
      req.on('error', (err) =>
        resolve({ ok: false, gone: false, retryable: true, reason: `APNs: ${err.message}` }),
      );
      req.on('close', () => {
        if (status === 200) return resolve({ ok: true });
        if (status === 0)
          return resolve({ ok: false, gone: false, retryable: true, reason: 'APNs: no response' });
        let reason = '';
        try {
          reason = String((JSON.parse(text) as { reason?: unknown }).reason ?? '');
        } catch {}
        // Apple's reasons are single words; anything else is not echoed into the log.
        if (!/^[A-Za-z]{1,40}$/.test(reason)) reason = '';
        if (reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken') this.jwt = null;
        resolve({
          ok: false,
          gone: status === 410 || GONE_REASONS.has(reason),
          retryable: status === 429 || status >= 500 || reason === 'ExpiredProviderToken',
          reason: `APNs HTTP ${status} ${reason}`.trim(),
          status,
        });
      });
      req.end(body);
    });
  }

  close(): void {
    for (const s of this.sessions.values()) s.close();
    this.sessions.clear();
  }
}
