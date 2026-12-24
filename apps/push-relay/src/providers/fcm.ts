import { sign } from 'node:crypto';
import type { Registration } from '../store.ts';
import {
  CIPHERTEXT_KEY,
  type Delivery,
  type DeliveryResult,
  highPriority,
  type Provider,
  parseRetryAfter,
} from './types.ts';

export type FcmConfig = {
  projectId: string;
  clientEmail: string;
  /** PEM, from the service account JSON. */
  privateKey: string;
  tokenUri: string;
  /** https://fcm.googleapis.com; tests point it at a fake. */
  baseUrl: string;
};

/** Reads a Google service account JSON (the file Firebase hands out). */
export function fcmConfigFromServiceAccount(json: string, baseUrl = 'https://fcm.googleapis.com'): FcmConfig {
  const sa = JSON.parse(json) as Record<string, unknown>;
  const str = (k: string) => {
    const v = sa[k];
    if (typeof v !== 'string' || !v) throw new Error(`FCM service account: missing ${k}`);
    return v;
  };
  return {
    projectId: str('project_id'),
    clientEmail: str('client_email'),
    privateKey: str('private_key'),
    tokenUri: typeof sa.token_uri === 'string' ? sa.token_uri : 'https://oauth2.googleapis.com/token',
    baseUrl,
  };
}

/** A data-only message: Android wakes the app's FirebaseMessagingService, which decrypts and shows it. */
export function fcmMessage(reg: Registration, d: Delivery) {
  const android: Record<string, unknown> = {
    priority: highPriority(d.urgency) ? 'high' : 'normal',
    ttl: `${d.ttl}s`,
  };
  if (d.topic) android.collapse_key = d.topic;
  return {
    message: {
      token: reg.deviceToken,
      data: { [CIPHERTEXT_KEY]: d.ciphertext.toString('base64url') },
      android,
    },
  };
}

/**
 * A 400 about the token itself: FCM never issued it, so it will never work. Any other 400 is about the message, which
 * is the relay's doing: it must not cost a device its registration.
 */
function refusesToken(text: string): boolean {
  let error: { message?: unknown; details?: unknown } | undefined;
  try {
    error = (JSON.parse(text) as { error?: typeof error } | null)?.error;
  } catch {
    return false;
  }
  const details = Array.isArray(error?.details)
    ? (error.details as Array<Record<string, unknown> | null>)
    : [];
  const fields = details.flatMap((d) => (Array.isArray(d?.fieldViolations) ? d.fieldViolations : []));
  if (fields.length > 0)
    return fields.every((f) => (f as { field?: unknown } | null)?.field === 'message.token');
  return error?.message === 'The registration token is not a valid FCM registration token';
}

const b64json = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

export class FcmProvider implements Provider {
  private access: { token: string; until: number } | null = null;
  private readonly config: FcmConfig;
  private readonly now: () => number;

  constructor(config: FcmConfig, now: () => number = Date.now) {
    this.config = config;
    this.now = now;
  }

  /** OAuth 2 JWT bearer grant (RFC 7523) with the service account key, cached until a minute before expiry. */
  private async accessToken(): Promise<string> {
    if (this.access && this.access.until > this.now()) return this.access.token;
    const iat = Math.floor(this.now() / 1000);
    const unsigned = `${b64json({ alg: 'RS256', typ: 'JWT' })}.${b64json({
      iss: this.config.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: this.config.tokenUri,
      iat,
      exp: iat + 3600,
    })}`;
    const assertion = `${unsigned}.${sign('sha256', Buffer.from(unsigned), this.config.privateKey).toString('base64url')}`;
    const res = await fetch(this.config.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`FCM OAuth token: HTTP ${res.status}`);
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error('FCM OAuth token: no access_token');
    this.access = { token: body.access_token, until: this.now() + ((body.expires_in ?? 3600) - 60) * 1000 };
    return body.access_token;
  }

  async send(reg: Registration, d: Delivery): Promise<DeliveryResult> {
    let token: string;
    try {
      token = await this.accessToken();
    } catch (err) {
      return { ok: false, gone: false, retryable: true, reason: (err as Error).message };
    }
    const res = await fetch(`${this.config.baseUrl}/v1/projects/${this.config.projectId}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(fcmMessage(reg, d)),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      await res.body?.cancel();
      return { ok: true };
    }
    const text = await res.text();
    if (res.status === 401) this.access = null;
    // UNREGISTERED comes as 404 (and sometimes 400 with that errorCode): the app was uninstalled or the token rotated.
    const code = /"errorCode"\s*:\s*"([A-Z_]{1,40})"/.exec(text)?.[1];
    const gone = res.status === 404 || code === 'UNREGISTERED' || (res.status === 400 && refusesToken(text));
    const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'), this.now());
    return {
      ok: false,
      gone,
      retryable: res.status === 429 || res.status >= 500 || res.status === 401,
      // The error body may echo the message, so only its error code is kept.
      reason: `FCM HTTP ${res.status}${code ? ` ${code}` : ''}`,
      status: res.status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
}
