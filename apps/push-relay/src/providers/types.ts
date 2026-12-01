import type { Registration } from '../store.ts';

/** RFC 8030 §5.3. */
export type Urgency = 'very-low' | 'low' | 'normal' | 'high';

/** One Web Push message, still encrypted (aes128gcm, RFC 8291): the relay never holds the keys to open it. */
export type Delivery = { ciphertext: Buffer; ttl: number; urgency: Urgency; topic?: string };

export type DeliveryResult =
  | { ok: true }
  /** `gone`: the provider says the device token is dead; the relay deletes the registration and answers 410. */
  | { ok: false; gone: boolean; retryable: boolean; reason: string };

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

export const highPriority = (u: Urgency): boolean => u === 'normal' || u === 'high';
