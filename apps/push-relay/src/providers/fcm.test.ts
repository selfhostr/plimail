import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fakeCiphertext, fakeFcm } from '../../test/helpers.ts';
import type { Registration } from '../store.ts';
import { FcmProvider, fcmConfigFromServiceAccount } from './fcm.ts';

const reg: Registration = {
  token: 't',
  platform: 'fcm',
  deviceToken: 'device-1',
  serverKey: 'k',
  sandbox: false,
};
let fake: Awaited<ReturnType<typeof fakeFcm>>;

beforeAll(async () => {
  fake = await fakeFcm();
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.state.sends.length = 0;
  fake.state.tokenCalls = 0;
  fake.state.reply = { status: 200, body: '{}' };
});

const provider = (now = () => 1_800_000_000_000) =>
  new FcmProvider(fcmConfigFromServiceAccount(fake.serviceAccount, fake.url), now);

describe('FcmProvider', () => {
  it('sends a data-only message carrying the base64url ciphertext, with priority, ttl and collapse key', async () => {
    const ciphertext = fakeCiphertext(200);
    const r = await provider().send(reg, { ciphertext, ttl: 120, urgency: 'high', topic: 'inbox' });
    expect(r).toEqual({ ok: true });
    expect(fake.state.sends[0]?.body).toEqual({
      message: {
        token: 'device-1',
        data: { p: ciphertext.toString('base64url') },
        android: { priority: 'high', ttl: '120s', collapse_key: 'inbox' },
      },
    });
    expect(fake.state.sends[0]?.body.message).not.toHaveProperty('notification');
  });

  it('maps low urgency to normal priority and leaves the collapse key out without a topic', async () => {
    await provider().send(reg, { ciphertext: fakeCiphertext(200), ttl: 0, urgency: 'low' });
    expect(fake.state.sends[0]?.body.message.android).toEqual({ priority: 'normal', ttl: '0s' });
  });

  it('reuses the OAuth access token until it nears expiry', async () => {
    let t = 1_800_000_000_000;
    const p = provider(() => t);
    const d = { ciphertext: fakeCiphertext(200), ttl: 60, urgency: 'normal' as const };
    await p.send(reg, d);
    await p.send(reg, d);
    expect(fake.state.tokenCalls).toBe(1);
    t += 3600_000;
    await p.send(reg, d);
    expect(fake.state.tokenCalls).toBe(2);
    expect(fake.state.sends[2]?.headers.authorization).toBe('Bearer at-2');
  });

  it('reports an UNREGISTERED token as gone', async () => {
    fake.state.reply = {
      status: 404,
      body: '{"error":{"code":404,"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}',
    };
    const r = await provider().send(reg, { ciphertext: fakeCiphertext(200), ttl: 60, urgency: 'normal' });
    expect(r).toMatchObject({ ok: false, gone: true });
  });

  it('reports a server error as retryable, not gone', async () => {
    fake.state.reply = { status: 503, body: '{"error":{"status":"UNAVAILABLE"}}' };
    const r = await provider().send(reg, { ciphertext: fakeCiphertext(200), ttl: 60, urgency: 'normal' });
    expect(r).toEqual({ ok: false, gone: false, retryable: true, reason: 'FCM HTTP 503', status: 503 });
  });

  it('passes on a throttling Retry-After and keeps only the error code of the body', async () => {
    fake.state.queue.push({
      status: 429,
      body: `{"error":{"message":"quota for ${reg.deviceToken}","details":[{"errorCode":"QUOTA_EXCEEDED"}]}}`,
      headers: { 'retry-after': '30' },
    });
    const r = await provider().send(reg, { ciphertext: fakeCiphertext(200), ttl: 60, urgency: 'normal' });
    expect(r).toEqual({
      ok: false,
      gone: false,
      retryable: true,
      reason: 'FCM HTTP 429 QUOTA_EXCEEDED',
      status: 429,
      retryAfterMs: 30_000,
    });
  });
});
