// push.* (specs/api/push.md): native app installs that get new-mail pushes through the push relay. Every
// query is scoped by the session user (INV-24). The app's FCM or APNs token never reaches this instance:
// the app registers with the relay itself and gives us the relay endpoint and its Web Push keys.
import { PUSH_DEVICE_FEATURES, pushRoutes } from '@plimail/contract';
import { isXWingPublicKey, PushDeviceStore, type PushSignIn } from '@plimail/push';
import type { Context } from 'hono';
import type { AppDeps, AppEnv } from '../env.ts';
import type { Api } from '../route.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The relay's endpoint path, `/push/<token>` (apps/push-relay `POST /register`). */
const RELAY_PATH = /^\/push\/[A-Za-z0-9_-]{16,128}$/;

const stores = new WeakMap<AppDeps, PushDeviceStore>();

/**
 * The install store of an app (one per AppDeps). `auth.logout` calls `removeForSession`; the device token
 * routes may call `removeForDeviceToken` on revoke (eager cleanup: `targets` already skips an install whose
 * token is no longer valid).
 */
export function pushDevicesOf(deps: AppDeps): PushDeviceStore {
  let store = stores.get(deps);
  if (!store) {
    store = new PushDeviceStore(deps.db);
    stores.set(deps, store);
  }
  return store;
}

function decodedLength(b64url: string): number {
  return Buffer.from(b64url, 'base64url').length;
}

/**
 * The sign-in a push registration lives as long as: the device token of a bearer request (auth/bearer.ts sets
 * `session.deviceId`), else the cookie session. Never an id from the body.
 */
export function pushSignIn(session: { id: string | null; deviceId: string | null }): PushSignIn | null {
  if (session.deviceId) return { deviceTokenId: session.deviceId };
  return session.id ? { sessionId: session.id } : null;
}

/** An uncompressed P-256 point (65 bytes, 0x04 first) and a 16-byte secret, as RFC 8291 wants them. */
function validKeys(p256dh: string, auth: string): boolean {
  const point = Buffer.from(p256dh, 'base64url');
  return point.length === 65 && point[0] === 0x04 && decodedLength(auth) === 16;
}

/** Only an endpoint on this instance's relay: anything else would be a browser's or a stranger's URL. */
function onRelay(endpoint: string, relayOrigin: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' && url.origin === relayOrigin && RELAY_PATH.test(url.pathname) && !url.search
  );
}

/** push.registerDevice calls per user and minute. */
export const REGISTERS_PER_MINUTE = 30;

export function registerPushRoutes(api: Api): void {
  const [config, list, register, unregister] = pushRoutes;
  const store = pushDevicesOf(api.deps);
  const relayOrigin = () =>
    api.deps.config.vapidPublicKey ? (api.deps.config.pushRelayOrigin ?? null) : null;

  api.route(config, (c) =>
    c.json({ vapidPublicKey: api.deps.config.vapidPublicKey, relayUrl: relayOrigin() }, 200),
  );

  api.route(list, async (c) =>
    c.json(
      {
        devices: await store.list(c.get('userId')),
        vapidPublicKey: api.deps.config.vapidPublicKey,
        relayUrl: relayOrigin(),
      },
      200,
    ),
  );

  // A refused registration means a phone that never gets a push while everything looks fine: log why.
  const refused = (c: Context<AppEnv>, reason: string, detail?: unknown) => {
    api.deps.log.warn({ userId: c.get('userId'), reason, detail }, 'push device registration refused');
  };

  api.route(
    register,
    async (c, { body }) => {
      // Each call is a transaction under an advisory lock: an app registers at start and on a token change only.
      const rate = api.deps.mailAccounts.rateLimiter.consume(
        `push-register:${c.get('userId')}`,
        REGISTERS_PER_MINUTE,
        60_000,
      );
      if (rate.limited) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
        refused(c, 'rate_limited');
        return c.json({ error: 'Too many push registrations. Try again in a minute.' }, 429);
      }
      const relay = relayOrigin();
      if (!relay) {
        refused(c, 'no_relay');
        return c.json({ error: 'Native push is not configured on this server.' }, 503);
      }
      if (!onRelay(body.endpoint, relay)) {
        refused(c, 'endpoint_not_on_relay', { relay });
        return c.json({ error: "Push endpoint is not on this instance's relay." }, 400);
      }
      if (!validKeys(body.keys.p256dh, body.keys.auth)) {
        refused(c, 'invalid_keys');
        return c.json({ error: 'Invalid push keys.' }, 400);
      }
      if (body.keys.xwing !== undefined && !isXWingPublicKey(body.keys.xwing)) {
        refused(c, 'invalid_xwing_key');
        return c.json({ error: 'Invalid push keys.' }, 400);
      }
      // The pushes of this install would be RFC 8291 only while the app believes otherwise: say so.
      if (body.keys.xwing !== undefined && !(await store.supportsXWing())) {
        api.deps.log.warn(
          { userId: c.get('userId') },
          'push: X-Wing key not kept, push_devices has no xwing_key column yet',
        );
      }
      const signIn = pushSignIn(c.get('session'));
      if (!signIn) {
        refused(c, 'no_sign_in');
        return c.json({ error: 'Not authenticated' }, 401);
      }
      const device = await store.upsert(c.get('userId'), {
        platform: body.platform,
        endpoint: body.endpoint,
        p256dh: body.keys.p256dh,
        auth: body.keys.auth,
        xwing: body.keys.xwing ?? null,
        signIn,
        appVersion: body.appVersion,
        locale: body.locale,
        previews: body.previews ?? false,
        // The ones this instance acts on; a newer app's other names are dropped.
        features: (body.features ?? []).filter((f) =>
          (PUSH_DEVICE_FEATURES as readonly string[]).includes(f),
        ),
      });
      if (!device) {
        refused(c, 'too_many_devices');
        return c.json({ error: 'Too many devices registered: remove one first.' }, 409);
      }
      return c.json({ device }, 200);
    },
    {
      onInvalid: (c, part, error) => {
        // Field paths and messages only: the values are keys and endpoints.
        refused(c, 'invalid_body', {
          part,
          issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
        return c.json(
          { error: `Invalid ${part}: ${error.issues.map((i) => i.path.join('.')).join(', ')}` },
          400,
        );
      },
    },
  );

  api.route(
    unregister,
    async (c, { params }) => {
      if (!UUID_RE.test(params.id)) return c.json({ error: 'Invalid id' }, 400);
      if (!(await store.remove(c.get('userId'), params.id)))
        return c.json({ error: 'Device not found' }, 404);
      return c.json({ ok: true as const }, 200);
    },
    { onInvalid: (c) => c.json({ error: 'Invalid id' }, 400) },
  );
}
