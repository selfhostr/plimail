import { timingSafeEqual } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { type Delivery, MAX_CIPHERTEXT, type Provider, type Urgency } from './providers/types.ts';
import { RateLimiter } from './rateLimit.ts';
import type { Platform, RegistrationStore } from './store.ts';
import { checkVapid, isP256PublicKey } from './vapid.ts';

export type Limits = {
  /** POST /register and DELETE per client address, per minute. */
  registerPerMinute: number;
  /** Pushes per instance VAPID key, per minute: one busy instance cannot crowd out the others. */
  pushPerKeyPerMinute: number;
  /** Pushes per endpoint, per minute. */
  pushPerTokenPerMinute: number;
};

export const DEFAULT_LIMITS: Limits = {
  registerPerMinute: 10,
  pushPerKeyPerMinute: 600,
  pushPerTokenPerMinute: 60,
};

export type Log = (level: 'info' | 'warn' | 'error', msg: string, fields?: Record<string, unknown>) => void;

export type RelayDeps = {
  store: RegistrationStore;
  providers: Partial<Record<Platform, Provider>>;
  /** The relay's public origin, e.g. https://push.example.org: endpoints are built on it and VAPID `aud` must equal it. */
  publicUrl: string;
  limits?: Limits;
  now?: () => number;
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

const shortToken = (t: string) => `${t.slice(0, 6)}…`;

export function createRelay(deps: RelayDeps): Hono {
  const now = deps.now ?? Date.now;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const log: Log = deps.log ?? (() => {});
  const clientAddress = deps.clientAddress ?? (() => 'unknown');
  const audience = new URL(deps.publicUrl).origin;
  const registerLimit = new RateLimiter(limits.registerPerMinute, 60_000, now);
  const keyLimit = new RateLimiter(limits.pushPerKeyPerMinute, 60_000, now);
  const tokenLimit = new RateLimiter(limits.pushPerTokenPerMinute, 60_000, now);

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

  app.post('/register', async (c) => {
    if (!registerLimit.take(clientAddress(c))) return c.json({ error: 'rate limited' }, 429);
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
    const reg = deps.store.register({ platform, deviceToken, serverKey, sandbox }, now());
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
    const token = c.req.param('token');
    // 404 and 410 make the sender (packages/push) drop the subscription, so they mean "this endpoint is dead".
    const reg = deps.store.get(token);
    if (!reg) return c.json({ error: 'no such subscription' }, 404);

    const vapid = checkVapid(
      c.req.header('authorization'),
      { key: reg.serverKey, audience },
      Math.floor(now() / 1000),
    );
    if (!vapid.ok) {
      log('warn', 'vapid refused', { token: shortToken(token), reason: vapid.reason });
      const status = vapid.reason.startsWith('key differs') ? 403 : 401;
      return c.json({ error: vapid.reason }, status);
    }
    if (!tokenLimit.take(token) || !keyLimit.take(vapid.key)) return c.json({ error: 'rate limited' }, 429);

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
    let result: Awaited<ReturnType<Provider['send']>>;
    try {
      result = await provider.send(reg, delivery);
    } catch (err) {
      result = { ok: false, gone: false, retryable: true, reason: (err as Error).message };
    }
    if (result.ok) return c.body(null, 201);
    if (result.gone) {
      deps.store.delete(token);
      log('info', 'device gone, registration deleted', { token: shortToken(token), reason: result.reason });
      return c.json({ error: 'subscription expired' }, 410);
    }
    log('error', 'provider refused', {
      token: shortToken(token),
      platform: reg.platform,
      reason: result.reason,
    });
    return c.json({ error: 'push provider failed' }, result.reason.includes('429') ? 429 : 502);
  });

  return app;
}
