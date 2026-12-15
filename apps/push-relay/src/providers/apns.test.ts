import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fakeApns, fakeCiphertext, jwtClaims } from '../../test/helpers.ts';
import type { Registration } from '../store.ts';
import { ApnsProvider } from './apns.ts';

const DEVICE = 'ab'.repeat(32);
const reg: Registration = {
  token: 't',
  platform: 'apns',
  deviceToken: DEVICE,
  serverKey: 'k',
  sandbox: false,
};
const NOW = 1_800_000_000_000;
let fake: Awaited<ReturnType<typeof fakeApns>>;
let provider: ApnsProvider;
let t = NOW;

beforeAll(async () => {
  fake = await fakeApns();
});
afterAll(() => fake.close());
beforeEach(() => {
  t = NOW;
  fake.state.calls.length = 0;
  fake.state.reply = { status: 200, body: '' };
  provider = new ApnsProvider(fake.config, () => t);
});
afterEach(() => provider.close());

describe('ApnsProvider', () => {
  it('posts a mutable alert carrying the ciphertext, with a token signed by the .p8 key', async () => {
    const ciphertext = fakeCiphertext(200);
    expect(await provider.send(reg, { ciphertext, ttl: 3600, urgency: 'normal', topic: 'inbox' })).toEqual({
      ok: true,
    });
    const call = fake.state.calls[0];
    expect(call?.server).toBe('production');
    expect(call?.headers[':path']).toBe(`/3/device/${DEVICE}`);
    expect(call?.headers['apns-topic']).toBe('sh.plimail.app');
    expect(call?.headers['apns-push-type']).toBe('alert');
    expect(call?.headers['apns-priority']).toBe('10');
    expect(call?.headers['apns-expiration']).toBe(String(NOW / 1000 + 3600));
    expect(call?.headers['apns-collapse-id']).toBe('inbox');
    expect(call?.body).toEqual({
      aps: { alert: { title: 'New mail' }, 'mutable-content': 1 },
      p: ciphertext.toString('base64url'),
    });
    const jwt = String(call?.headers.authorization).replace(/^bearer /, '');
    expect(jwtClaims(jwt, fake.publicKey, true)).toEqual({
      alg: 'ES256',
      kid: 'KEY1234567',
      iss: 'TEAM123456',
      iat: NOW / 1000,
    });
  });

  it('sends the sync topic as a silent background push at priority 5, never an alert', async () => {
    const ciphertext = fakeCiphertext(120);
    // Urgency normal would be priority 10 for an alert; Apple refuses that for a background push.
    await provider.send(reg, { ciphertext, ttl: 3600, urgency: 'normal', topic: 'sync' });
    const call = fake.state.calls[0];
    expect(call?.headers['apns-push-type']).toBe('background');
    expect(call?.headers['apns-priority']).toBe('5');
    expect(call?.headers['apns-collapse-id']).toBe('sync');
    expect(call?.body).toEqual({ aps: { 'content-available': 1 }, p: ciphertext.toString('base64url') });
  });

  it('uses priority 5 for low urgency, expiration 0 for TTL 0, and the sandbox gateway when asked', async () => {
    await provider.send(
      { ...reg, sandbox: true },
      { ciphertext: fakeCiphertext(200), ttl: 0, urgency: 'very-low' },
    );
    const call = fake.state.calls[0];
    expect(call?.server).toBe('sandbox');
    expect(call?.headers['apns-priority']).toBe('5');
    expect(call?.headers['apns-expiration']).toBe('0');
    expect(call?.headers['apns-collapse-id']).toBeUndefined();
  });

  it('keeps its provider token for 40 minutes, then signs a new one', async () => {
    const d = { ciphertext: fakeCiphertext(200), ttl: 60, urgency: 'normal' as const };
    await provider.send(reg, d);
    t += 39 * 60_000;
    await provider.send(reg, d);
    t += 2 * 60_000;
    await provider.send(reg, d);
    const auths = fake.state.calls.map((c) => c.headers.authorization);
    expect(auths[1]).toBe(auths[0]);
    expect(auths[2]).not.toBe(auths[0]);
  });

  it.each([
    [410, '{"reason":"Unregistered"}', true],
    [400, '{"reason":"BadDeviceToken"}', true],
    [400, '{"reason":"DeviceTokenNotForTopic"}', true],
    [400, '{"reason":"PayloadTooLarge"}', false],
    [429, '{"reason":"TooManyRequests"}', false],
  ])('HTTP %i %s: gone=%s', async (status, body, gone) => {
    fake.state.reply = { status, body };
    const r = await provider.send(reg, { ciphertext: fakeCiphertext(200), ttl: 60, urgency: 'normal' });
    expect(r).toMatchObject({ ok: false, gone });
  });

  it('keeps Apple reason words and drops anything else from the reason it logs', async () => {
    fake.state.reply = { status: 400, body: JSON.stringify({ reason: `bad token ${DEVICE}` }) };
    const r = await provider.send(reg, { ciphertext: fakeCiphertext(200), ttl: 60, urgency: 'normal' });
    expect(r).toEqual({ ok: false, gone: false, retryable: false, reason: 'APNs HTTP 400', status: 400 });
  });

  it('reports an unreachable gateway as retryable', async () => {
    const down = new ApnsProvider({ ...fake.config, productionUrl: 'http://127.0.0.1:1' });
    const r = await down.send(reg, { ciphertext: fakeCiphertext(200), ttl: 60, urgency: 'normal' });
    expect(r).toMatchObject({ ok: false, gone: false, retryable: true });
    down.close();
  });
});
