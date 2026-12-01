import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeCiphertext, vapidHeader, vapidKeys } from '../test/helpers.ts';
import { createRelay, DEFAULT_LIMITS, type Limits } from './app.ts';
import type { Delivery, DeliveryResult, Provider } from './providers/types.ts';
import { type Registration, RegistrationStore } from './store.ts';

const ORIGIN = 'https://push.example.org';
const FCM_TOKEN = 'fcm-device-token-0123456789:abcdef';
const APNS_TOKEN = 'a'.repeat(64);

class FakeProvider implements Provider {
  sent: { reg: Registration; delivery: Delivery }[] = [];
  next: DeliveryResult = { ok: true };
  async send(reg: Registration, delivery: Delivery) {
    this.sent.push({ reg, delivery });
    return this.next;
  }
}

let now = 1_800_000_000_000;
let store: RegistrationStore;
let fcm: FakeProvider;
const keys = vapidKeys();

function relay(limits: Limits = DEFAULT_LIMITS, providers: Record<string, Provider> = { fcm }) {
  return createRelay({ store, providers, publicUrl: ORIGIN, limits, now: () => now });
}

const post = (app: ReturnType<typeof relay>, path: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

async function register(app: ReturnType<typeof relay>, over: Record<string, unknown> = {}) {
  const res = await post(app, '/register', {
    platform: 'fcm',
    deviceToken: FCM_TOKEN,
    applicationServerKey: keys.publicKey,
    ...over,
  });
  return { res, json: (await res.json()) as { endpoint: string; token: string; error?: string } };
}

const auth = (k = keys, claims: Record<string, unknown> = {}) =>
  vapidHeader(k, { aud: ORIGIN, exp: Math.floor(now / 1000) + 3600, sub: 'mailto:a@b.c', ...claims });

function push(
  app: ReturnType<typeof relay>,
  token: string,
  headers: Record<string, string> = {},
  body = fakeCiphertext(300),
) {
  return app.request(`/push/${token}`, {
    method: 'POST',
    body,
    headers: { authorization: auth(), ttl: '86400', 'content-encoding': 'aes128gcm', ...headers },
  });
}

beforeEach(() => {
  store = new RegistrationStore(':memory:');
  fcm = new FakeProvider();
});
afterEach(() => store.close());

describe('POST /register', () => {
  it('returns an endpoint on the relay origin, the same one when the device registers again', async () => {
    const app = relay();
    const first = await register(app);
    expect(first.res.status).toBe(201);
    expect(first.json.endpoint).toBe(`${ORIGIN}/push/${first.json.token}`);
    expect(first.json.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect((await register(app)).json.token).toBe(first.json.token);
    // Another instance (another VAPID key) gets another endpoint for the same device.
    expect((await register(app, { applicationServerKey: vapidKeys().publicKey })).json.token).not.toBe(
      first.json.token,
    );
  });

  it.each([
    ['an unknown platform', { platform: 'wns' }, 'platform must be apns or fcm'],
    [
      'a platform this relay has no credentials for',
      { platform: 'apns', deviceToken: APNS_TOKEN },
      'apns is not enabled on this relay',
    ],
    ['a malformed device token', { deviceToken: 'x y' }, 'invalid deviceToken'],
    [
      'a key that is not a P-256 point',
      { applicationServerKey: 'AAAA' },
      'applicationServerKey must be an uncompressed P-256 key, base64url',
    ],
    ['sandbox outside APNs', { sandbox: true }, 'sandbox applies to apns only'],
  ])('refuses %s', async (_name, over, error) => {
    const { res, json } = await register(relay(), over);
    expect(res.status).toBe(400);
    expect(json.error).toBe(error);
  });

  it('refuses a body that is not JSON', async () => {
    expect((await relay().request('/register', { method: 'POST', body: 'nope' })).status).toBe(400);
  });

  it('rate limits registrations per client address', async () => {
    const app = relay({ ...DEFAULT_LIMITS, registerPerMinute: 2 });
    expect((await register(app)).res.status).toBe(201);
    expect((await register(app)).res.status).toBe(201);
    expect((await register(app)).res.status).toBe(429);
    now += 60_000;
    expect((await register(app)).res.status).toBe(201);
  });
});

describe('DELETE /register/:token', () => {
  it('needs the device token, then the endpoint is gone', async () => {
    const app = relay();
    const { json } = await register(app);
    const del = (deviceToken: string) =>
      app.request(`/register/${json.token}`, { method: 'DELETE', body: JSON.stringify({ deviceToken }) });
    expect((await del('another-device-token-123456')).status).toBe(404);
    expect((await del(FCM_TOKEN)).status).toBe(204);
    expect((await push(app, json.token)).status).toBe(404);
  });
});

describe('POST /push/:token', () => {
  it('forwards the ciphertext untouched with TTL, Urgency and Topic, and answers 201', async () => {
    const app = relay();
    const { json } = await register(app);
    const body = fakeCiphertext(500);
    const res = await push(app, json.token, { ttl: '60', urgency: 'high', topic: 'inbox' }, body);
    expect(res.status).toBe(201);
    expect(fcm.sent).toHaveLength(1);
    expect(fcm.sent[0]?.delivery).toEqual({ ciphertext: body, ttl: 60, urgency: 'high', topic: 'inbox' });
    expect(fcm.sent[0]?.reg.deviceToken).toBe(FCM_TOKEN);
  });

  it('defaults Urgency to normal', async () => {
    const app = relay();
    const { json } = await register(app);
    await push(app, json.token);
    expect(fcm.sent[0]?.delivery.urgency).toBe('normal');
  });

  it('answers 404 for an unknown endpoint', async () => {
    expect((await push(relay(), 'nope')).status).toBe(404);
  });

  it('answers 401 without a valid VAPID token and 403 for another key, sending nothing', async () => {
    const app = relay();
    const { json } = await register(app);
    expect((await push(app, json.token, { authorization: '' })).status).toBe(401);
    expect(
      (await push(app, json.token, { authorization: auth(keys, { aud: 'https://other' }) })).status,
    ).toBe(401);
    expect((await push(app, json.token, { authorization: auth(vapidKeys()) })).status).toBe(403);
    expect(fcm.sent).toHaveLength(0);
  });

  it.each([
    ['no TTL', { ttl: '' }, 400],
    ['a negative TTL', { ttl: '-1' }, 400],
    ['another encoding', { 'content-encoding': 'aesgcm' }, 415],
    ['an unknown Urgency', { urgency: 'urgent' }, 400],
    ['a Topic over 32 characters', { topic: 'a'.repeat(33) }, 400],
    ['a Topic outside base64url', { topic: 'a b' }, 400],
  ])('refuses %s', async (_name, headers, status) => {
    const app = relay();
    const { json } = await register(app);
    expect((await push(app, json.token, headers)).status).toBe(status);
    expect(fcm.sent).toHaveLength(0);
  });

  it('answers 413 above 3000 bytes and 400 for a body too short to be aes128gcm', async () => {
    const app = relay();
    const { json } = await register(app);
    expect((await push(app, json.token, {}, fakeCiphertext(3000))).status).toBe(201);
    expect((await push(app, json.token, {}, fakeCiphertext(3001))).status).toBe(413);
    expect((await push(app, json.token, {}, fakeCiphertext(50))).status).toBe(400);
  });

  it('deletes the registration and answers 410 when the provider says the device is gone', async () => {
    const app = relay();
    const { json } = await register(app);
    fcm.next = { ok: false, gone: true, retryable: false, reason: 'FCM HTTP 404' };
    expect((await push(app, json.token)).status).toBe(410);
    expect(store.get(json.token)).toBeNull();
    expect((await push(app, json.token)).status).toBe(404);
  });

  it('answers 502 on a provider failure and keeps the registration', async () => {
    const app = relay();
    const { json } = await register(app);
    fcm.next = { ok: false, gone: false, retryable: true, reason: 'FCM HTTP 503' };
    expect((await push(app, json.token)).status).toBe(502);
    expect(store.get(json.token)).not.toBeNull();
  });

  it('rate limits per endpoint and per instance key', async () => {
    const app = relay({ registerPerMinute: 10, pushPerKeyPerMinute: 3, pushPerTokenPerMinute: 2 });
    const a = (await register(app)).json.token;
    const b = (await register(app, { deviceToken: `${FCM_TOKEN}-2` })).json.token;
    expect((await push(app, a)).status).toBe(201);
    expect((await push(app, a)).status).toBe(201);
    expect((await push(app, a)).status).toBe(429);
    expect((await push(app, b)).status).toBe(201);
    expect((await push(app, b)).status).toBe(429); // the key's 3 are spent
    expect(fcm.sent).toHaveLength(3);
  });
});
