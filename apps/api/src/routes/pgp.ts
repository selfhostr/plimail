// The OpenPGP routes (specs/api/pgp.md). `pgp.kdf` and `pgp.verifyPassword` (specs/api/v1-1-empty.md) are
// what the password change needs; the rest store the user's keys and keyring and answer which key to use.
// The server never decrypts, signs or sees a passphrase: that is the browser's.
import { pgpRoutes, v11EmptyRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { sessionKey } from '../auth/http.ts';
import { clientAddress } from '../clientAddress.ts';
import type { AppEnv } from '../env.ts';
import { isFingerprint, PgpKeyStore, PgpRequestError } from '../pgp/store.ts';
import { createWkd } from '../pgp/wkd.ts';
import type { Api } from '../route.ts';

function pick<const Id extends string>(id: Id) {
  const route = v11EmptyRoutes.find((r) => r.id === id);
  if (!route) throw new Error(`${id} must be in v11EmptyRoutes`);
  return route as Extract<(typeof v11EmptyRoutes)[number], { id: Id }>;
}

const kdf = pick('pgp.kdf');
const verify = pick('pgp.verifyPassword');

export const PGP_IMPLEMENTED_IDS: ReadonlySet<string> = new Set([kdf.id, verify.id]);

const route = <const Id extends string>(id: Id) => {
  const found = pgpRoutes.find((r) => r.id === id);
  if (!found) throw new Error(`${id} must be in pgpRoutes`);
  return found as Extract<(typeof pgpRoutes)[number], { id: Id }>;
};

const NOT_FOUND = { error: 'Not found' };
/** At most this many addresses asked of a directory per user in the window. */
export const WKD_ADDRESSES_PER_WINDOW = 120;
export const WKD_WINDOW_MS = 10 * 60 * 1000;

function refused(c: Context<AppEnv>, err: unknown) {
  if (err instanceof PgpRequestError) {
    return c.json({ error: err.message, ...(err.code ? { code: err.code } : {}) }, err.status);
  }
  throw err;
}

export function registerPgpRoutes(api: Api, opts: { now?: () => number } = {}): void {
  const { pgp, passwords } = api.deps;
  const now = opts.now ?? Date.now;
  const store = new PgpKeyStore(api.deps.db);
  const wkd = createWkd((url, init) => api.deps.calendar.fetchPublic(url, init), now);
  const asked = new Map<string, number[]>();
  /** Counts `n` directory lookups against the user's window; the seconds to wait when it is spent, else 0. */
  const charge = (userId: string, n: number): number => {
    const t = now();
    const recent = (asked.get(userId) ?? []).filter((at) => at > t - WKD_WINDOW_MS);
    if (recent.length + n > WKD_ADDRESSES_PER_WINDOW) {
      const first = recent[0] ?? t;
      asked.set(userId, recent);
      return Math.max(1, Math.ceil((first + WKD_WINDOW_MS - t) / 1000));
    }
    for (let i = 0; i < n; i++) recent.push(t);
    asked.set(userId, recent);
    return 0;
  };

  api.route(kdf, async (c) => {
    const salt = await pgp.getOrCreateSalt(c.get('userId'));
    c.header('Cache-Control', 'no-store');
    return c.json({ salt }, 200);
  });

  api.route(
    verify,
    async (c, { body }) => {
      const check = await passwords.verify(c.get('userId'), body.password, clientAddress(c), sessionKey(c));
      if (check.status === 'limited') {
        c.header('Retry-After', String(check.retryAfterSeconds));
        return c.json({ error: 'Too many attempts. Try again later.', code: 'rate_limited' as const }, 429);
      }
      return c.json({ ok: check.ok, hasPassword: check.hasPassword }, 200);
    },
    { onInvalid: (c) => c.json({ error: 'password is required' }, 400) },
  );

  api.route(route('pgp.listKeys'), async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ keys: await store.listOwn(c.get('userId')) }, 200);
  });

  api.route(route('pgp.addKey'), async (c, { body }) => {
    try {
      const key = await store.addOwn(c.get('userId'), {
        armoredPrivate: body.armoredPrivate,
        accountId: body.accountId ?? null,
        protection: body.protection ?? 'passphrase',
        auto: body.auto === true,
      });
      return c.json({ key }, 201);
    } catch (err) {
      return refused(c, err) as never;
    }
  });

  api.route(route('pgp.setProtection'), async (c, { body }) => {
    try {
      return c.json({ updated: await store.setProtection(c.get('userId'), body.keys) }, 200);
    } catch (err) {
      return refused(c, err) as never;
    }
  });

  api.route(route('pgp.patchKey'), async (c, { params, body }) => {
    const userId = c.get('userId');
    if (body.stale === undefined && body.accountId === undefined) {
      return c.json({ error: 'Nothing to update' }, 400);
    }
    try {
      let found = true;
      if (body.accountId !== undefined) found = await store.setAccount(userId, params.id, body.accountId);
      if (found && body.stale !== undefined) found = await store.setStale(userId, params.id, body.stale);
      return found ? c.json({ ok: true as const }, 200) : c.json(NOT_FOUND, 404);
    } catch (err) {
      return refused(c, err) as never;
    }
  });

  api.route(route('pgp.removeKey'), async (c, { params }) =>
    (await store.removeOwn(c.get('userId'), params.id))
      ? c.json({ ok: true as const }, 200)
      : c.json(NOT_FOUND, 404),
  );

  api.route(route('pgp.listKeyring'), async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ keys: await store.listKeyring(c.get('userId')) }, 200);
  });

  api.route(route('pgp.addToKeyring'), async (c, { body }) => {
    const source = body.source ?? 'manual';
    // The directory adds its own finds (pgp.lookup); nobody posts a key as found there.
    if (source === 'wkd') return c.json({ error: 'Invalid source' }, 400);
    try {
      const added = await store.addToKeyring(c.get('userId'), {
        armored: body.armored,
        source,
        email: body.email ?? null,
      });
      return c.json({ added }, 201);
    } catch (err) {
      return refused(c, err) as never;
    }
  });

  api.route(route('pgp.setVerified'), async (c, { params, body }) => {
    const fingerprint = params.fingerprint.toLowerCase();
    if (!isFingerprint(fingerprint)) return c.json(NOT_FOUND, 404);
    return (await store.setVerified(c.get('userId'), fingerprint, body.verified))
      ? c.json({ ok: true as const }, 200)
      : c.json(NOT_FOUND, 404);
  });

  api.route(route('pgp.removeFromKeyring'), async (c, { params }) => {
    const fingerprint = params.fingerprint.toLowerCase();
    if (!isFingerprint(fingerprint)) return c.json(NOT_FOUND, 404);
    return (await store.removeFromKeyring(c.get('userId'), fingerprint))
      ? c.json({ ok: true as const }, 200)
      : c.json(NOT_FOUND, 404);
  });

  api.route(
    route('pgp.lookup'),
    async (c, { body }) => {
      const userId = c.get('userId');
      c.header('Cache-Control', 'no-store');
      let wait = 0;
      const results = await store
        .lookup(userId, body.emails, {
          local: body.local === true,
          directory: (email) => wkd(userId, email),
          chargeDirectory: (n) => {
            wait = charge(userId, n);
            if (wait) throw new PgpRequestError(400, 'rate limited', 'rate_limited');
          },
        })
        .catch((err) => {
          if (wait) return null;
          throw err;
        });
      if (!results) {
        c.header('Retry-After', String(wait));
        return c.json(
          { error: 'Too many key lookups. Try again later.', code: 'rate_limited' as const },
          429,
        );
      }
      // Keyed by the lowercase address, and by the address as sent when that differs (the composer reads it).
      const out = { ...results };
      for (const email of body.emails) {
        const entry = results[email.trim().toLowerCase()];
        if (entry) out[email] = entry;
      }
      return c.json({ results: out }, 200);
    },
    { onInvalid: (c) => c.json({ error: 'emails must be an array of at most 50 addresses' }, 400) },
  );
}
