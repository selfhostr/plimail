import { newMailPayload } from '@plimail/push';
import { describe, expect, it } from 'vitest';
import { fakeCiphertext } from '../../test/helpers.ts';
import type { Registration } from '../store.ts';
import { apnsPayload } from './apns.ts';
import { fcmMessage } from './fcm.ts';
import { MAX_CIPHERTEXT } from './types.ts';

const reg: Registration = { token: 't', platform: 'fcm', deviceToken: 'd', serverKey: 'k', sandbox: false };
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
/** aes128gcm framing added by the sender: header (86 bytes), padding delimiter (1) and the GCM tag (16). */
const AES128GCM_OVERHEAD = 86 + 1 + 16;

describe('payload size', () => {
  it('the largest accepted ciphertext fits both providers’ 4096-byte limits', () => {
    const d = { ciphertext: fakeCiphertext(MAX_CIPHERTEXT), ttl: 86400, urgency: 'normal' as const };
    expect(bytes(apnsPayload(d))).toBeLessThanOrEqual(4096);
    // FCM counts the keys and values of the data map.
    const data = fcmMessage(reg, d).message.data;
    const dataBytes = Object.entries(data).reduce(
      (n, [k, v]) => n + Buffer.byteLength(k) + Buffer.byteLength(v),
      0,
    );
    expect(dataBytes).toBeLessThanOrEqual(4096);
  });

  it('a packages/push new-mail payload fits, even with a long sender name and subject', () => {
    const payload = newMailPayload(
      [
        {
          id: '0190f3c2-9a1b-7c3d-8e4f-5a6b7c8d9e0f',
          fromName: 'É'.repeat(100),
          fromEmail: 'x@y.z',
          subject: 'Ü'.repeat(500),
        },
      ],
      1,
    );
    const encrypted = bytes({ ...payload, unreadCount: 99999 }) + AES128GCM_OVERHEAD;
    expect(encrypted).toBeLessThanOrEqual(MAX_CIPHERTEXT);
  });
});
