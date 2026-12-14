import type { Registration } from '../store.ts';

/** RFC 8030 §5.3. */
export type Urgency = 'very-low' | 'low' | 'normal' | 'high';

/** One Web Push message, still encrypted (aes128gcm, RFC 8291): the relay never holds the keys to open it. */
export type Delivery = { ciphertext: Buffer; ttl: number; urgency: Urgency; topic?: string };

/**
 * The Topic header that marks a silent "something changed, look again" push (the instance sends it when mail was
 * read, moved or deleted elsewhere, so the app can take the notifications of that mail off the screen). APNs gets
 * it as a background push; it is also the collapse id, so a waiting one is replaced by the next.
 */
export const SYNC_TOPIC = 'sync';

export const isBackground = (d: Delivery): boolean => d.topic === SYNC_TOPIC;

export type DeliveryResult =
  | { ok: true }
  /** `gone`: the provider says the device token is dead; the relay deletes the registration and answers 410. */
  | {
      ok: false;
      gone: boolean;
      /** 429, 5xx, network: worth another try after a wait (backoff.ts). */
      retryable: boolean;
      /** Free text for the log: never the device token nor the payload. */
      reason: string;
      /** The provider's HTTP status, when it answered. */
      status?: number;
      /** The provider's Retry-After, when it sent one. */
      retryAfterMs?: number;
    };

export interface Provider {
  send(reg: Registration, delivery: Delivery): Promise<DeliveryResult>;
  close?(): void;
}

/** The key under which the base64url ciphertext travels, in the FCM data map and the APNs payload. */
export const CIPHERTEXT_KEY = 'p';

/**
 * Largest ciphertext the relay accepts. FCM caps the data map and APNs the whole JSON payload at 4096 bytes,
 * and base64 grows the ciphertext by 4/3: 3000 bytes encode to 4000 characters, which leaves room for the
 * APNs envelope (checked in providers.size.test.ts). Web Push itself allows 4096-byte bodies, so a larger one
 * is answered 413 (RFC 8030 §7.2). 3000 bytes of aes128gcm hold 2897 bytes of JSON.
 */
export const MAX_CIPHERTEXT = 3000;

/** Retry-After in seconds or as an HTTP date (RFC 9110 §10.2.3), in milliseconds from `now`. */
export function parseRetryAfter(value: string | null | undefined, now: number): number | undefined {
  if (!value) return undefined;
  if (/^\d{1,9}$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

export const highPriority = (u: Urgency): boolean => u === 'normal' || u === 'high';
