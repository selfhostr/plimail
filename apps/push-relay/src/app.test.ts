import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeCiphertext, vapidHeader, vapidKeys } from '../test/helpers.ts';
import { createRelay, DEFAULT_LIMITS, type Limits, type Log } from './app.ts';
import { clientAddress } from './clientAddress.ts';
import { hashInstanceToken, InstanceAuth } from './instances.ts';
import type { Delivery, DeliveryResult, Provider } from './providers/types.ts';
import { type Registration, RegistrationStore } from './store.ts';

const ORIGIN = 'https://push.example.org';
const FCM_TOKEN = 'fcm-device-token-0123456789:abcdef';
const APNS_TOKEN = 'a'.repeat(64);
const INSTANCE_TOKEN = 'instance-one-token-0123456789abcdefghij';
const OTHER_INSTANCE_TOKEN = 'instance-two-token-0123456789abcdefghij';

class FakeProvider implements Provider {
  sent: { reg: Registration; delivery: Delivery }[] = [];
  next: DeliveryResult = { ok: true };
  /** Answers used first, one per send, before falling back to `next`. */
  queue: DeliveryResult[] = [];
  async send(reg: Registration, delivery: Delivery) {
    this.sent.push({ reg, delivery });
    return this.queue.shift() ?? this.next;
  }
}

let now = 1_800_000_000_000;
let store: RegistrationStore;
let fcm: FakeProvider;
let slept: number[];
let logs: { level: string; msg: string; fields?: Record<string, unknown> }[];
const keys = vapidKeys();
const instances = new InstanceAuth([
  { name: 'one', hash: hashInstanceToken(INSTANCE_TOKEN) },
  { name: 'two', hash: hashInstanceToken(OTHER_INSTANCE_TOKEN) },
]);
const log: Log = (level, msg, fields) => void logs.push({ level, msg, ...(fields ? { fields } : {}) });

function relay(limits: Limits = DEFAULT_LIMITS, providers: Record<string, Provider> = { fcm }) {
  return createRelay({
    store,
    providers,
    instances,
    publicUrl: ORIGIN,
    limits,
    now: () => now,
    // Waits pass on the fake clock, so the budget is measured without sleeping.
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
    random: () => 1,
    log,
  });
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
    headers: {
      authorization: auth(),
      'x-relay-token': INSTANCE_TOKEN,
      ttl: '86400',
      'content-encoding': 'aes128gcm',
      ...headers,
    },
  });
}

beforeEach(() => {
  store = new RegistrationStore(':memory:');
  fcm = new FakeProvider();
  slept = [];
  logs = [];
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

describe('registration bounds', () => {
  it('answers 503 when the relay is full, and sweeps registrations nobody used', async () => {
    const full = createRelay({
      store,
      providers: { fcm },
      instances,
      publicUrl: ORIGIN,
      now: () => now,
      log,
      maxRegistrations: 1,
      registrationTtlMs: 1000,
    });
    const first = await register(full);
    expect(first.res.status).toBe(201);
    expect((await push(full, first.json.token)).status).toBe(201); // a real phone: it does not give way
    const second = await register(full, { deviceToken: `${FCM_TOKEN}x` });
    expect(second.res.status).toBe(503);
    expect(logs.at(-1)?.msg).toBe('registration refused, relay full');
    await new Promise((r) => setTimeout(r, 100)); // the first sweep, a few short steps
    now += 2 * 3_600_000; // past the TTL and the sweep interval
    const third = await register(full, { deviceToken: `${FCM_TOKEN}x` });
    expect(third.res.status).toBe(201);
    expect(store.get(first.json.token)).toBeNull();
  });

  it('a relay full of made-up registrations still takes a new phone', async () => {
    const full = createRelay({
      store,
      providers: { fcm },
      instances,
      publicUrl: ORIGIN,
      now: () => now,
      log,
      maxRegistrations: 4,
    });
    const real = await register(full);
    expect((await push(full, real.json.token)).status).toBe(201);
    for (let i = 0; i < 3; i++)
      await register(full, { deviceToken: `${FCM_TOKEN}-${i}`, applicationServerKey: vapidKeys().publicKey });
    expect(logs.filter((l) => l.msg === 'relay filling up')).toHaveLength(2); // at half, then at 80 %
    const late = await register(full, { deviceToken: `${FCM_TOKEN}-late` });
    expect(late.res.status).toBe(201);
    expect((await push(full, late.json.token)).status).toBe(201);
    expect(store.get(real.json.token)).not.toBeNull();
    expect(store.count()).toBe(4);
    expect(logs.at(-1)?.msg).toBe('relay full, deleting registrations that never got a push');
  });

  it('counts the new devices of an IPv6 /48 together, and lets the known ones register again', async () => {
    let from = '';
    const app = createRelay({
      store,
      providers: { fcm },
      instances,
      publicUrl: ORIGIN,
      limits: { ...DEFAULT_LIMITS, registerPerNetworkPerMinute: 2 },
      now: () => now,
      log,
      clientAddress: () => clientAddress({ forwardedFor: undefined, remote: from, trustProxy: false }),
    });
    const as = (address: string, device: string) => {
      from = address;
      return register(app, { deviceToken: `${FCM_TOKEN}-${device}` }).then((x) => x.res.status);
    };
    expect(await as('2001:db8:1:1::1', 'a')).toBe(201);
    expect(await as('2001:db8:1:2::1', 'b')).toBe(201);
    expect(await as('2001:db8:1:3::1', 'c')).toBe(429);
    expect(await as('2001:db8:1:4::1', 'a')).toBe(201); // already known
    expect(await as('2001:db8:2:3::1', 'c')).toBe(201); // another network
    expect(await as('203.0.113.5', 'd')).toBe(201);
    now += 60_000;
    expect(await as('2001:db8:1:3::1', 'e')).toBe(201);
  });

  it('still delivers when its own notes cannot be written, on a full disk', async () => {
    const app = relay();
    const { json } = await register(app);
    const full = () => {
      throw new Error('database or disk is full');
    };
    store.sawInstanceKey = full;
    store.delivered = full;
    for (let i = 0; i < 5; i++) expect((await push(app, json.token)).status).toBe(201);
    expect(fcm.sent).toHaveLength(5);
    expect(logs.map((l) => l.msg)).toEqual(['instance key not noted', 'delivery not noted']);
    store.delete = full as never;
    fcm.next = { ok: false, gone: true, retryable: false, reason: 'FCM HTTP 404' };
    expect((await push(app, json.token)).status).toBe(410);
  });

  it('a delivered push counts as use of the registration', async () => {
    const app = relay();
    const { json } = await register(app);
    expect((await push(app, json.token)).status).toBe(201);
    now += 270 * 86_400_000 - 1000;
    expect(store.expire(now, 270 * 86_400_000)).toBe(0);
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

  it('answers 502 on a provider failure, after the bounded retries, and keeps the registration', async () => {
    const app = relay();
    const { json } = await register(app);
    fcm.next = { ok: false, gone: false, retryable: true, reason: 'FCM HTTP 503', status: 503 };
    expect((await push(app, json.token)).status).toBe(502);
    expect(fcm.sent).toHaveLength(3);
    expect(slept).toEqual([500, 1000]);
    expect(store.get(json.token)).not.toBeNull();
  });

  it('retries a 5xx with exponential backoff and delivers once the provider recovers', async () => {
    const app = relay();
    const { json } = await register(app);
    const busy = { ok: false as const, gone: false, retryable: true, reason: 'APNs HTTP 503', status: 503 };
    fcm.queue = [busy, busy];
    expect((await push(app, json.token)).status).toBe(201);
    expect(fcm.sent).toHaveLength(3);
    expect(slept).toEqual([500, 1000]);
  });

  it('does not retry a refusal that will not change, such as a 400', async () => {
    const app = relay();
    const { json } = await register(app);
    fcm.next = { ok: false, gone: false, retryable: false, reason: 'FCM HTTP 400', status: 400 };
    expect((await push(app, json.token)).status).toBe(502);
    expect(fcm.sent).toHaveLength(1);
    expect(slept).toEqual([]);
  });

  it('waits out a short Retry-After, and hands a long one back to the sender as 429', async () => {
    const app = relay();
    const { json } = await register(app);
    const throttled = (retryAfterMs: number) => ({
      ok: false as const,
      gone: false,
      retryable: true,
      reason: 'FCM HTTP 429',
      status: 429,
      retryAfterMs,
    });
    fcm.queue = [throttled(3000)];
    expect((await push(app, json.token)).status).toBe(201);
    expect(slept).toEqual([3000]);

    fcm.queue = [throttled(120_000)];
    const res = await push(app, json.token);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('120');
    expect(slept).toEqual([3000]); // two minutes are not waited for while the instance holds the request
  });

  it('rate limits per endpoint, per device and per instance', async () => {
    const app = relay({
      ...DEFAULT_LIMITS,
      pushPerInstancePerMinute: 3,
      pushPerTokenPerMinute: 2,
      pushPerDevicePerMinute: 3,
    });
    const a = (await register(app)).json.token;
    // The same device through another instance's VAPID key: another endpoint, the same device budget.
    const other = vapidKeys();
    const a2 = (await register(app, { applicationServerKey: other.publicKey })).json.token;
    const b = (await register(app, { deviceToken: `${FCM_TOKEN}-2` })).json.token;
    expect((await push(app, a)).status).toBe(201);
    expect((await push(app, a)).status).toBe(201);
    expect((await push(app, a)).status).toBe(429); // the endpoint's 2 are spent
    const viaOther = { authorization: auth(other), 'x-relay-token': OTHER_INSTANCE_TOKEN };
    expect((await push(app, a2, viaOther)).status).toBe(201);
    expect((await push(app, a2, viaOther)).status).toBe(429); // the device's 3 are spent
    expect((await push(app, b)).status).toBe(201);
    expect((await push(app, b)).status).toBe(429); // instance one's 3 are spent
    expect(fcm.sent).toHaveLength(4);
    now += 60_000;
    expect((await push(app, a)).status).toBe(201);
  });
});

describe('the share of each device in the budget of its instance', () => {
  it('a few devices that take all they can leave room for the others', async () => {
    const app = relay({ ...DEFAULT_LIMITS, registerPerMinute: 100, pushPerInstancePerMinute: 60 });
    const add = async (name: string) =>
      (await register(app, { deviceToken: `${FCM_TOKEN}-${name}` })).json.token;
    const greedy = [await add('g1'), await add('g2'), await add('g3')];
    const others: string[] = [];
    for (let i = 0; i < 10; i++) others.push(await add(`o${i}`));
    for (let i = 0; i < 40; i++) for (const t of greedy) await push(app, t);
    for (const t of others) expect((await push(app, t)).status).toBe(201);
    // The limit of the instance itself still holds.
    expect(fcm.sent.length).toBeLessThanOrEqual(60);
  });

  it('a team of 50 with two devices has the whole limit of its instance, and the reserve of the urgent ones', async () => {
    const app = relay({ ...DEFAULT_LIMITS, registerPerMinute: 1000 });
    const tokens: string[] = [];
    for (let i = 0; i < 100; i++)
      tokens.push((await register(app, { deviceToken: `${FCM_TOKEN}-${i}` })).json.token);
    let accepted = 0;
    for (let round = 0; round < 15; round++) {
      for (const t of tokens) {
        const res = await push(app, t, { urgency: 'high' });
        expect(res.headers.get('x-push-limit')).toBe('600');
        if (res.status === 201) accepted++;
        else expect(Number(res.headers.get('retry-after'))).toBe(60 - 4 * round);
      }
      now += round < 14 ? 4_000 : 0;
    }
    expect(accepted).toBe(660);
  });

  it('one device alone may use what its own limits allow', async () => {
    const app = relay();
    const { json } = await register(app);
    for (let i = 0; i < DEFAULT_LIMITS.pushPerTokenPerMinute; i++)
      expect((await push(app, json.token)).status).toBe(201);
  });
});

describe('instance authentication', () => {
  it('refuses a push without a known instance token before looking at the endpoint', async () => {
    const app = relay();
    const { json } = await register(app);
    for (const token of ['', 'short', 'instance-zzz-token-0123456789abcdefghij']) {
      expect((await push(app, json.token, { 'x-relay-token': token })).status).toBe(401);
      // An unknown sender cannot probe which endpoints exist either.
      expect((await push(app, 'nope', { 'x-relay-token': token })).status).toBe(401);
    }
    expect(fcm.sent).toHaveLength(0);
    expect((await push(app, json.token, { 'x-relay-token': OTHER_INSTANCE_TOKEN })).status).toBe(201);
  });

  it('parses name:sha256hex entries and refuses a malformed or duplicate one', () => {
    const hex = hashInstanceToken(INSTANCE_TOKEN).toString('hex');
    const parsed = InstanceAuth.parse(`one:${hex},\n two:${'0'.repeat(64)}\n`);
    expect(parsed.size).toBe(2);
    expect(parsed.check(INSTANCE_TOKEN)).toBe('one');
    expect(parsed.check(OTHER_INSTANCE_TOKEN)).toBeNull();
    expect(() => InstanceAuth.parse('one:abc')).toThrow(/name:sha256hex/);
    expect(() => InstanceAuth.parse(`one:${hex},one:${hex}`)).toThrow(/twice/);
    expect(() => InstanceAuth.parse(' , ')).toThrow(/no instance/);
  });
});

describe('logs', () => {
  it('are bounded for an address that is refused again and again', async () => {
    const app = relay();
    for (let i = 0; i < 200; i++) await push(app, 'nope', { 'x-relay-token': '' });
    expect(logs).toHaveLength(20);
    now += 60_000;
    await push(app, 'nope', { 'x-relay-token': '' });
    expect(logs).toHaveLength(21);
  });

  it('never carry the device token, the endpoint token, the instance token or the payload', async () => {
    const app = relay();
    const { json } = await register(app);
    const body = fakeCiphertext(300);
    await push(app, json.token, { authorization: auth(vapidKeys()) }, body);
    await push(app, json.token, { 'x-relay-token': 'x'.repeat(40) }, body);
    fcm.next = { ok: false, gone: false, retryable: false, reason: 'FCM HTTP 400', status: 400 };
    await push(app, json.token, {}, body);
    fcm.next = { ok: false, gone: true, retryable: false, reason: 'FCM HTTP 404 UNREGISTERED', status: 404 };
    await push(app, json.token, {}, body);
    expect(logs.map((l) => l.msg)).toEqual([
      'vapid refused',
      'instance token refused',
      'provider refused',
      'device gone, registration deleted',
    ]);
    const text = JSON.stringify(logs);
    for (const secret of [
      FCM_TOKEN,
      json.token,
      INSTANCE_TOKEN,
      body.toString('base64url'),
      body.toString('base64'),
    ]) {
      expect(text).not.toContain(secret);
    }
    // A short hash still lets an operator follow one device across lines.
    expect(logs[0]?.fields?.device).toMatch(/^[0-9a-f]{12}$/);
    expect(logs[3]?.fields?.device).toBe(logs[0]?.fields?.device);
  });
});
