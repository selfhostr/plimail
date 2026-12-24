import { createHash, timingSafeEqual } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { type Backoff, DEFAULT_BACKOFF, sendWithBackoff } from './backoff.ts';
import { clientNetwork } from './clientAddress.ts';
import { INSTANCE_TOKEN_HEADER, type InstanceAuth } from './instances.ts';
import { type Delivery, MAX_CIPHERTEXT, type Provider, type Urgency } from './providers/types.ts';
import { FairLimiter, limitUrgency, RateLimiter } from './rateLimit.ts';
import {
  DEFAULT_MAX_REGISTRATIONS,
  DEFAULT_REGISTRATION_TTL_MS,
  type Platform,
  type Registration,
  type RegistrationStore,
} from './store.ts';
import { checkVapid, isP256PublicKey } from './vapid.ts';

export type Limits = {
  /** POST /register and DELETE per client address, per minute. */
  registerPerMinute: number;
  /** Devices the relay did not know, per IPv6 /48 (above, a /64 counts as one address), per minute. */
  registerPerNetworkPerMinute: number;
  /**
   * Pushes per instance, per minute, which no device can take alone (FairLimiter); a tenth more for urgent ones. One
   * busy instance cannot crowd out the others.
   */
  pushPerInstancePerMinute: number;
  /** Pushes per endpoint, per minute. */
  pushPerTokenPerMinute: number;
  /** Pushes per device, per minute, whichever instance and endpoint they come through. */
  pushPerDevicePerMinute: number;
};

export const DEFAULT_LIMITS: Limits = {
  registerPerMinute: 10,
  registerPerNetworkPerMinute: 120,
  pushPerInstancePerMinute: 600,
  pushPerTokenPerMinute: 60,
  pushPerDevicePerMinute: 120,
};

export type Log = (level: 'info' | 'warn' | 'error', msg: string, fields?: Record<string, unknown>) => void;

export type RelayDeps = {
  store: RegistrationStore;
  providers: Partial<Record<Platform, Provider>>;
  /** Who may push: no instance token, no push. */
  instances: InstanceAuth;
  /** The relay's public origin, e.g. https://push.example.org: endpoints are built on it and VAPID `aud` must equal it. */
  publicUrl: string;
  limits?: Limits;
  /** Registrations unused this long are deleted. Default DEFAULT_REGISTRATION_TTL_MS (270 days). */
  registrationTtlMs?: number;
  /** Registrations held in all; past it the store makes room, else `POST /register` answers 503. Default DEFAULT_MAX_REGISTRATIONS. */
  maxRegistrations?: number;
  backoff?: Backoff;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  clientAddress?: (c: Context) => string;
  log?: Log;
};

const URGENCIES = new Set<Urgency>(['very-low', 'low', 'normal', 'high']);
/** aes128gcm header (salt 16, rs 4, idlen 1, a 65-byte P-256 key id) plus one record's delimiter and tag. */
const MIN_AES128GCM = 16 + 4 + 1 + 65 + 1 + 16;

/** An APNs token is 32 bytes in hex (Apple may lengthen it); an FCM token is an opaque ASCII string. */
const DEVICE_TOKEN: Record<Platform, RegExp> = {
  apns: /^[0-9a-fA-F]{64,200}$/,
  fcm: /^[A-Za-z0-9_:\-.]{20,4096}$/,
};

/**
 * Endpoint tokens and device tokens are capabilities: logs carry a short hash, enough to follow one
 * device across lines, useless to push to it.
 */
const logId = (secret: string) => createHash('sha256').update(secret).digest('hex').slice(0, 12);

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Expired registrations are swept at most this often, on the next registration. */
const SWEEP_EVERY_MS = 3_600_000;
const SWEEP_PAUSE_MS = 50;
const CATCH_UP_PAUSE_MS = 5;

/** Lines about refused requests, per client address and minute: anyone can cause them. */
const REFUSAL_LINES_PER_MINUTE = 20;

/** Tells an instance its limit, in pushes a minute. */
const LIMIT_HEADER = 'X-Push-Limit';

/** Parts of the maximum at which the log says the relay is filling up. */
const FILLING_AT = [0.5, 0.8];

export function createRelay(deps: RelayDeps): Hono {
  const now = deps.now ?? Date.now;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const log: Log = deps.log ?? (() => {});
  const clientAddress = deps.clientAddress ?? (() => 'unknown');
  const audience = new URL(deps.publicUrl).origin;
  const backoff = {
    backoff: deps.backoff ?? DEFAULT_BACKOFF,
    now,
    sleep: deps.sleep ?? defaultSleep,
    random: deps.random ?? Math.random,
  };
  const registerLimit = new RateLimiter(limits.registerPerMinute, 60_000, now);
  const networkLimit = new RateLimiter(limits.registerPerNetworkPerMinute, 60_000, now);
  const refusalLines = new RateLimiter(REFUSAL_LINES_PER_MINUTE, 60_000, now);
  const noteLines = new RateLimiter(1, 60_000, now);
  const fullLines = new RateLimiter(1, 60_000, now);
  const instanceLimit = new FairLimiter(limits.pushPerInstancePerMinute, 60_000, now);
  const tokenLimit = new RateLimiter(limits.pushPerTokenPerMinute, 60_000, now);
  const deviceLimit = new RateLimiter(limits.pushPerDevicePerMinute, 60_000, now);

  const ttlMs = deps.registrationTtlMs ?? DEFAULT_REGISTRATION_TTL_MS;
  const maxRegistrations = deps.maxRegistrations ?? DEFAULT_MAX_REGISTRATIONS;
  let sweptAt = Number.NEGATIVE_INFINITY;
  function sweep(t: number) {
    if (t - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = t;
    let deleted = 0;
    // A few at a time: the pushes go between two steps.
    const step = () => {
      try {
        if (deps.store.catchUp(t)) return void setTimeout(step, CATCH_UP_PAUSE_MS).unref();
        const n = deps.store.expire(t, ttlMs);
        deleted += n;
        if (n > 0) return void setTimeout(step, SWEEP_PAUSE_MS).unref();
      } catch (err) {
        log('error', 'expired registrations not deleted', { reason: (err as Error).message });
      }
      if (deleted > 0) log('info', 'expired registrations deleted', { count: deleted });
      note('relay state not saved', () => deps.store.noteAlive(t));
    };
    step();
  }

  /** The relay's own bookkeeping never costs a push (a full disk, say): a failure is one line a minute. */
  function note(what: string, write: () => void) {
    try {
      write();
    } catch (err) {
      if (noteLines.take(what)) log('error', what, { reason: (err as Error).message });
    }
  }

  let filling = 0;
  /** One line each time the relay passes a level of FILLING_AT, again if it had gone back under. */
  function watchSize() {
    const count = deps.store.count();
    const level = FILLING_AT.filter((part) => count >= maxRegistrations * part).length;
    if (level > filling) log('warn', 'relay filling up', { count, max: maxRegistrations });
    filling = level;
  }

  const app = new Hono();

  app.get('/health', (c) => c.json({ ok: true }));

  app.use(
    '/register',
    bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: 'body too large' }, 413) }),
  );
  app.use(
    '/register/*',
    bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: 'body too large' }, 413) }),
  );

  // Open to the apps, which hold no instance token: a registration alone cannot push, only an instance can.
  // What bounds it: the rate limits per address and per network, at most MAX_REGISTRATIONS_PER_DEVICE per device
  // token, a TTL on registrations nobody uses (short when no instance can reach them), and a cap on the total, where
  // the registrations that never got a push give way.
  app.post('/register', async (c) => {
    const client = clientAddress(c);
    if (!registerLimit.take(client)) return c.json({ error: 'rate limited' }, 429);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const platform = body?.platform;
    if (platform !== 'apns' && platform !== 'fcm')
      return c.json({ error: 'platform must be apns or fcm' }, 400);
    if (!deps.providers[platform]) return c.json({ error: `${platform} is not enabled on this relay` }, 400);
    const deviceToken = body?.deviceToken;
    if (typeof deviceToken !== 'string' || !DEVICE_TOKEN[platform].test(deviceToken)) {
      return c.json({ error: 'invalid deviceToken' }, 400);
    }
    const serverKey = body?.applicationServerKey;
    if (typeof serverKey !== 'string' || !isP256PublicKey(serverKey)) {
      return c.json({ error: 'applicationServerKey must be an uncompressed P-256 key, base64url' }, 400);
    }
    const sandbox = body?.sandbox === true;
    if (sandbox && platform !== 'apns') return c.json({ error: 'sandbox applies to apns only' }, 400);
    const t = now();
    sweep(t);
    const input: Omit<Registration, 'token'> = { platform, deviceToken, serverKey, sandbox };
    // A phone already registered is never held back by its neighbours.
    const network = clientNetwork(client);
    if (network && !deps.store.has(input) && !networkLimit.take(network)) {
      if (refusalLines.take(network)) log('warn', 'registrations rate limited', { network });
      return c.json({ error: 'rate limited' }, 429);
    }
    let reg = deps.store.register(input, t, maxRegistrations);
    if (!reg) {
      const freed = deps.store.makeRoom(maxRegistrations);
      if (freed > 0) {
        if (fullLines.take('freed'))
          log('error', 'relay full, deleting registrations that never got a push', { max: maxRegistrations });
        reg = deps.store.register(input, t, maxRegistrations);
      }
    }
    watchSize();
    if (!reg) {
      if (fullLines.take('refused'))
        log('error', 'registration refused, relay full', { max: maxRegistrations });
      return c.json({ error: 'relay full, try again later' }, 503);
    }
    return c.json({ endpoint: `${audience}/push/${reg.token}`, token: reg.token }, 201);
  });

  // Only the device can unregister: it proves itself with its own device token, which the instance never sees.
  app.delete('/register/:token', async (c) => {
    if (!registerLimit.take(clientAddress(c))) return c.json({ error: 'rate limited' }, 429);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const given = body?.deviceToken;
    const reg = deps.store.get(c.req.param('token'));
    if (!reg || typeof given !== 'string') return c.json({ error: 'not found' }, 404);
    const a = Buffer.from(given);
    const b = Buffer.from(reg.deviceToken);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return c.json({ error: 'not found' }, 404);
    deps.store.delete(reg.token);
    return c.body(null, 204);
  });

  app.use(
    '/push/*',
    bodyLimit({
      maxSize: MAX_CIPHERTEXT,
      onError: (c) => c.json({ error: `payload larger than ${MAX_CIPHERTEXT} bytes` }, 413),
    }),
  );

  app.post('/push/:token', async (c) => {
    // First, before anything about the endpoint is looked up: an unknown sender learns nothing, not even
    // whether the endpoint exists. 401 does not make packages/push drop the subscription.
    const instance = deps.instances.check(c.req.header(INSTANCE_TOKEN_HEADER));
    if (!instance) {
      const client = clientAddress(c);
      if (refusalLines.take(client)) log('warn', 'instance token refused', { client });
      return c.json({ error: 'instance token required' }, 401);
    }

    const token = c.req.param('token');
    // 404 and 410 make the sender (packages/push) drop the subscription, so they mean "this endpoint is dead".
    const reg = deps.store.get(token);
    if (!reg) return c.json({ error: 'no such subscription' }, 404);
    const ids = { instance, endpoint: logId(token), device: logId(reg.deviceToken), platform: reg.platform };

    const vapid = checkVapid(
      c.req.header('authorization'),
      { key: reg.serverKey, audience },
      Math.floor(now() / 1000),
    );
    if (!vapid.ok) {
      log('warn', 'vapid refused', { ...ids, reason: vapid.reason });
      const status = vapid.reason.startsWith('key differs') ? 403 : 401;
      return c.json({ error: vapid.reason }, status);
    }
    sweep(now());
    note('instance key not noted', () => deps.store.sawInstanceKey(reg.serverKey, now()));
    const device = `${reg.platform}:${reg.deviceToken}`;
    const waitMs =
      tokenLimit.take(token) && deviceLimit.take(device)
        ? instanceLimit.take(instance, device, limitUrgency(c.req.header('urgency')))
        : 60_000;
    // An instance sets its own pace on it (packages/push/src/relayBudget.ts).
    c.header(LIMIT_HEADER, String(instanceLimit.limit));
    if (waitMs > 0) {
      log('warn', 'push rate limited', ids);
      c.header('Retry-After', String(Math.ceil(waitMs / 1000)));
      return c.json({ error: 'rate limited' }, 429);
    }

    const ttlHeader = c.req.header('ttl');
    if (!ttlHeader || !/^\d{1,10}$/.test(ttlHeader)) return c.json({ error: 'TTL header required' }, 400);
    const ttl = Math.min(Number(ttlHeader), 28 * 86400);
    if (c.req.header('content-encoding')?.toLowerCase() !== 'aes128gcm') {
      return c.json({ error: 'Content-Encoding must be aes128gcm' }, 415);
    }
    const urgency = (c.req.header('urgency') ?? 'normal').toLowerCase() as Urgency;
    if (!URGENCIES.has(urgency)) return c.json({ error: 'invalid Urgency' }, 400);
    const topic = c.req.header('topic');
    if (topic !== undefined && !/^[A-Za-z0-9_-]{1,32}$/.test(topic))
      return c.json({ error: 'invalid Topic' }, 400);

    const ciphertext = Buffer.from(await c.req.arrayBuffer());
    if (ciphertext.length > MAX_CIPHERTEXT)
      return c.json({ error: `payload larger than ${MAX_CIPHERTEXT} bytes` }, 413);
    if (ciphertext.length < MIN_AES128GCM || ciphertext[20] !== 65) {
      return c.json({ error: 'body is not an aes128gcm message' }, 400);
    }

    const provider = deps.providers[reg.platform];
    if (!provider) return c.json({ error: `${reg.platform} is not enabled on this relay` }, 503);
    const delivery: Delivery = { ciphertext, ttl, urgency, ...(topic ? { topic } : {}) };
    const result = await sendWithBackoff(provider, reg, delivery, backoff);
    if (result.ok) {
      note('delivery not noted', () => deps.store.delivered(token, now()));
      return c.body(null, 201);
    }
    if (result.gone) {
      note('registration not deleted', () => deps.store.delete(token));
      log('info', 'device gone, registration deleted', { ...ids, reason: result.reason });
      return c.json({ error: 'subscription expired' }, 410);
    }
    log('error', 'provider refused', { ...ids, reason: result.reason, attempts: result.attempts });
    if (result.status === 429) {
      c.header('Retry-After', String(Math.ceil((result.retryAfterMs ?? 60_000) / 1000)));
      return c.json({ error: 'push provider throttled' }, 429);
    }
    return c.json({ error: 'push provider failed' }, 502);
  });

  return app;
}
