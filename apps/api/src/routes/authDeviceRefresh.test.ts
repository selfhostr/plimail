// Device token lifetimes and rotation (issue #436, specs/api/auth.md#device-tokens and #authdevicerefresh) on
// the real schema (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL): the absolute lifetimes (shorter
// for admins), auth.deviceRefresh with its grace, reuse detection, parallel refreshes, and the explicit sign out
// that revokes a token whatever its epoch did meanwhile.
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  checkDevice,
  DEFAULT_DEVICE_LIFETIMES,
  moveDeviceEpoch,
  pruneDeviceTokens,
} from '../auth/deviceTokens.ts';
import { hashPassword } from '../auth/password.ts';
import { bumpSessionEpoch } from '../auth/sessionEpoch.ts';
import { backgroundIdle } from '../background.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const JSON_TYPE = { 'Content-Type': 'application/json' };
const PASSWORD = 'password-123';
const DEVICE = { deviceName: 'Pixel 9', platform: 'android' };
const DAY = 24 * 60 * 60 * 1000;

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
afterEach(async () => {
  await backgroundIdle();
});
beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions, device_tokens, instance_keys CASCADE`.execute(
    t.db,
  );
  deps = createTestDeps({}, t.db);
  (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, createLogger({ logLevel: 'silent' }));
  ({ app } = createTestApp(deps));
});

async function user(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const row = await t.db
    .insertInto('users')
    .values({ username: name, password_hash: await hashPassword(PASSWORD), ...extra })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

// biome-ignore lint/suspicious/noExplicitAny: answers read loosely
type Answer = { status: number; body: any; res: Response };

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; cookie?: string; headers?: Record<string, string> } = {},
  on = app,
): Promise<Answer> {
  const headers: Record<string, string> = { ...JSON_TYPE, ...opts.headers };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await on.request(path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const body = res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null;
  return { status: res.status, body, res };
}

async function signIn(username = 'ann'): Promise<{ token: string; expiresAt: string; id: string }> {
  const r = await call('POST', '/api/auth/device-login', {
    body: { username, password: PASSWORD, ...DEVICE },
  });
  expect(r.status).toBe(200);
  return { token: r.body.token, expiresAt: r.body.expiresAt, id: r.body.device.id };
}

const refresh = (token: string) => call('POST', '/api/auth/device-refresh', { token });
const me = async (token: string) => (await call('GET', '/api/auth/me', { token })).status;
const revokedAt = async () => (await t.pool.query('SELECT revoked_at FROM device_tokens')).rows[0].revoked_at;
const events = async () =>
  (await t.pool.query('SELECT event_type, success FROM auth_events ORDER BY id')).rows.map(
    (r) => `${r.event_type}:${r.success}`,
  );

describe('absolute lifetimes', () => {
  it('the sign-in says when the token ends: 90 days for a user, 30 for an admin', async () => {
    await user('ann');
    await user('root', { is_admin: true });
    const before = Date.now();
    const ann = await signIn('ann');
    const root = await signIn('root');
    const annEnd = Date.parse(ann.expiresAt) - before;
    const rootEnd = Date.parse(root.expiresAt) - before;
    expect(annEnd).toBeGreaterThanOrEqual(90 * DAY - 1000);
    expect(annEnd).toBeLessThanOrEqual(90 * DAY + 60_000);
    expect(rootEnd).toBeGreaterThanOrEqual(30 * DAY - 1000);
    expect(rootEnd).toBeLessThanOrEqual(30 * DAY + 60_000);
  });

  it('a token past its lifetime answers 401 invalid_token even when used every day', async () => {
    await user('ann');
    await user('root', { is_admin: true });
    const ann = await signIn('ann');
    const root = await signIn('root');
    // Issued 31 days ago, used a minute ago: the admin's token is over, the user's is not.
    await t.pool.query(
      "UPDATE device_tokens SET created_at = NOW() - interval '31 days', last_used_at = NOW()",
    );
    expect(await me(ann.token)).toBe(200);
    const r = await call('GET', '/api/auth/me', { token: root.token });
    expect(r).toMatchObject({ status: 401, body: { code: 'invalid_token' } });
    expect(r.res.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');
    await t.pool.query("UPDATE device_tokens SET created_at = NOW() - interval '91 days'");
    expect(await me(ann.token)).toBe(401);
    // Not listed any more either, and it does not count against the 50 devices.
    const cookie = await loginCookie(deps, {
      userId: (await t.pool.query("SELECT id FROM users WHERE username = 'ann'")).rows[0].id,
    });
    expect((await call('GET', '/api/auth/devices', { cookie })).body.devices).toEqual([]);
  });

  it('a promotion to admin shortens the lifetime at once', async () => {
    const id = await user('ann');
    const ann = await signIn('ann');
    await t.pool.query("UPDATE device_tokens SET created_at = NOW() - interval '40 days'");
    expect(await me(ann.token)).toBe(200);
    await t.pool.query('UPDATE users SET is_admin = true WHERE id = $1', [id]);
    expect(await me(ann.token)).toBe(401);
  });

  it('the token is dated by its last refresh, else by the sign-in', async () => {
    await user('ann');
    const ann = await signIn('ann');
    await t.pool.query("UPDATE device_tokens SET created_at = NOW() - interval '100 days'");
    expect(await me(ann.token)).toBe(401);
    // A refresh 10 days ago (the newest history row) issued the current token.
    await t.pool.query(
      "INSERT INTO device_token_history (token_hash, device_id, retired_at, grace_until) VALUES ('h-old', $1, NOW() - interval '10 days', NOW() - interval '10 days')",
      [ann.id],
    );
    expect(await me(ann.token)).toBe(200);
  });

  it('a device past its maximum age cannot be refreshed: the app signs in again', async () => {
    await user('ann');
    const ann = await signIn('ann');
    // Refreshed yesterday, but signed in 366 days ago.
    await t.pool.query(
      "UPDATE device_tokens SET created_at = NOW() - interval '366 days', last_used_at = NOW()",
    );
    await t.pool.query(
      "INSERT INTO device_token_history (token_hash, device_id, retired_at, grace_until) VALUES ('h-old', $1, NOW() - interval '1 day', NOW() - interval '1 day')",
      [ann.id],
    );
    expect(await me(ann.token)).toBe(401);
    expect((await refresh(ann.token)).status).toBe(401);
  });

  it('the expiry of a refreshed token is capped by the device maximum age', async () => {
    await user('ann');
    const ann = await signIn('ann');
    // Signed in 360 days ago, refreshed yesterday.
    await t.pool.query("UPDATE device_tokens SET created_at = NOW() - interval '360 days'");
    await t.pool.query(
      "INSERT INTO device_token_history (token_hash, device_id, retired_at, grace_until) VALUES ('h-old', $1, NOW() - interval '1 day', NOW() - interval '1 day')",
      [ann.id],
    );
    const r = await refresh(ann.token);
    expect(r.status).toBe(200);
    const left = Date.parse(r.body.expiresAt) - Date.now();
    expect(left).toBeGreaterThan(4 * DAY);
    expect(left).toBeLessThan(6 * DAY);
  });

  it('the socket re-check refuses a device whose current token is over', async () => {
    await user('ann');
    const ann = await signIn('ann');
    expect(await checkDevice(t.db, ann.id, Date.now())).toMatchObject({ id: ann.id });
    await t.pool.query("UPDATE device_tokens SET created_at = NOW() - interval '91 days'");
    expect(await checkDevice(t.db, ann.id, Date.now(), DEFAULT_DEVICE_LIFETIMES)).toBeNull();
  });
});

describe('auth.deviceRefresh', () => {
  it('swaps the token: the new one works, the old one for the grace only, the device stays the same', async () => {
    await user('ann');
    const old = await signIn();
    const r = await refresh(old.token);
    expect(r.status).toBe(200);
    expect(r.res.headers.getSetCookie()).toEqual([]);
    expect(r.body.token).toMatch(/^plmd_[A-Za-z0-9_-]{43}$/);
    expect(r.body.token).not.toBe(old.token);
    expect(r.body.device).toMatchObject({ id: old.id, current: true, name: 'Pixel 9' });
    expect(Date.parse(r.body.expiresAt)).toBeGreaterThan(Date.now() + 89 * DAY);
    // Only hashes are stored.
    const stored = await t.pool.query('SELECT token_hash FROM device_token_history');
    expect(stored.rows).toHaveLength(1);
    expect(JSON.stringify(stored.rows)).not.toContain(old.token);

    expect(await me(r.body.token)).toBe(200);
    // Requests still in flight with the old token are served during the grace...
    expect(await me(old.token)).toBe(200);
    const listed = await call('GET', '/api/auth/devices', { token: old.token });
    expect(listed.body.devices).toHaveLength(1);
    expect(listed.body.devices[0]).toMatchObject({ id: old.id, current: true });
    expect(await revokedAt()).toBeNull();
  });

  it('refuses a cookie session: only a device token can be refreshed', async () => {
    const id = await user('ann');
    const cookie = await loginCookie(deps, { userId: id });
    const r = await call('POST', '/api/auth/device-refresh', {
      cookie,
      headers: { 'X-Requested-With': 'Plimail' },
    });
    expect(r).toMatchObject({ status: 400, body: { code: 'device_token_required' } });
    const none = await call('POST', '/api/auth/device-refresh', {
      headers: { 'X-Requested-With': 'Plimail' },
    });
    expect(none.status).toBe(401);
  });

  it('a replaced token used after its grace revokes the whole device (theft) and logs it', async () => {
    await user('ann');
    const old = await signIn();
    const fresh = (await refresh(old.token)).body.token as string;
    await t.pool.query("UPDATE device_token_history SET grace_until = NOW() - interval '1 second'");
    const r = await call('GET', '/api/auth/me', { token: old.token });
    expect(r).toMatchObject({ status: 401, body: { code: 'invalid_token' } });
    expect(await revokedAt()).not.toBeNull();
    // The holder of the current token is out too: one of the two is not the app.
    expect(await me(fresh)).toBe(401);
    expect((await refresh(fresh)).status).toBe(401);
    await backgroundIdle();
    expect(await events()).toContain('device_token_reuse:false');
  });

  it('a token replaced two refreshes ago also revokes the device', async () => {
    await user('ann');
    const t0 = await signIn();
    const t1 = (await refresh(t0.token)).body.token as string;
    const t2 = (await refresh(t1)).body.token as string;
    await t.pool.query("UPDATE device_token_history SET grace_until = NOW() - interval '1 second'");
    expect(await me(t2)).toBe(200);
    expect(await me(t0.token)).toBe(401);
    expect(await me(t2)).toBe(401);
  });

  it('a lost answer: the refresh sent again with the old token within the grace gives a working token', async () => {
    await user('ann');
    const t0 = await signIn();
    const lost = (await refresh(t0.token)).body.token as string;
    const again = await refresh(t0.token);
    expect(again.status).toBe(200);
    expect(await me(again.body.token)).toBe(200);
    // The token of the lost answer is now a replaced one, with its own grace.
    expect(await me(lost)).toBe(200);
    expect(await revokedAt()).toBeNull();
    expect((await t.pool.query('SELECT count(*)::int AS n FROM device_token_history')).rows[0].n).toBe(2);
  });

  it('parallel refreshes run one after the other: all answer, the last token is the current one', async () => {
    await user('ann');
    const t0 = await signIn();
    const answers = await Promise.all(Array.from({ length: 5 }, () => refresh(t0.token)));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200]);
    const tokens = new Set(answers.map((a) => a.body.token as string));
    expect(tokens.size).toBe(5);
    const current = (await t.pool.query('SELECT token_hash FROM device_tokens')).rows[0].token_hash as string;
    const { createHash } = await import('node:crypto');
    const matching = [...tokens].filter((tk) => createHash('sha256').update(tk).digest('hex') === current);
    expect(matching).toHaveLength(1);
    // t0 and the four replaced tokens are in the history, each once.
    expect((await t.pool.query('SELECT count(*)::int AS n FROM device_token_history')).rows[0].n).toBe(5);
    for (const tk of tokens) expect(await me(tk)).toBe(200);
    expect(await revokedAt()).toBeNull();
  });

  it('a revoked device cannot refresh, not even with a token in its grace', async () => {
    await user('ann');
    const t0 = await signIn();
    await refresh(t0.token);
    await t.pool.query('UPDATE device_tokens SET revoked_at = NOW()');
    expect((await refresh(t0.token)).status).toBe(401);
  });

  it('is limited to 20 refreshes an hour per device', async () => {
    await user('ann');
    let token = (await signIn()).token;
    for (let i = 0; i < 20; i++) {
      const r = await refresh(token);
      expect(r.status).toBe(200);
      token = r.body.token;
    }
    const r = await refresh(token);
    expect(r.status).toBe(429);
    expect(r.res.headers.get('retry-after')).toBeTruthy();
    expect(await me(token)).toBe(200);
  });

  it('pruning drops history retired more than 90 days ago but the newest; such a token answers 401 without revoking', async () => {
    await user('ann');
    const t0 = await signIn();
    const t1 = (await refresh(t0.token)).body.token as string;
    const t2 = (await refresh(t1)).body.token as string;
    const { createHash } = await import('node:crypto');
    const h0 = createHash('sha256').update(t0.token).digest('hex');
    await t.pool.query(
      "UPDATE device_token_history SET retired_at = NOW() - interval '91 days', grace_until = NOW() - interval '91 days' WHERE token_hash = $1",
      [h0],
    );
    await pruneDeviceTokens(t.db);
    const left = (await t.pool.query('SELECT token_hash FROM device_token_history')).rows.map(
      (r) => r.token_hash,
    );
    expect(left).toHaveLength(1);
    expect(left).not.toContain(h0);
    expect(await me(t0.token)).toBe(401);
    expect(await revokedAt()).toBeNull();
    expect(await me(t2)).toBe(200);
  });
});

describe('explicit sign out', () => {
  it('a sign out revokes the token even when its epoch moved during the request (logout + own password change)', async () => {
    const id = await user('ann');
    const { token, id: deviceId } = await signIn();
    // A route of this test: a password change made with this very token lands while the sign out runs (bump
    // and move in one transaction), then the sign out completes. The token must end.
    const race = {
      id: 'test.raceLogout',
      method: 'POST',
      path: '/api/test/race-logout',
      auth: 'none',
      responses: { 200: z.object({ ok: z.literal(true) }) },
      spec: 'specs/api/auth.md#device-tokens',
    } as const;
    const raced = createTestApp(deps, {
      routes: [
        (api) =>
          api.route(race, async (c) => {
            await t.db.transaction().execute(async (trx) => {
              const epoch = await bumpSessionEpoch(trx, id);
              await moveDeviceEpoch(trx, deviceId, epoch);
            });
            c.get('session').signOut();
            return c.json({ ok: true as const }, 200);
          }),
      ],
    }).app;
    expect((await call('POST', '/api/test/race-logout', { token }, raced)).status).toBe(200);
    expect(await revokedAt()).not.toBeNull();
    expect(await me(token)).toBe(401);
  });

  it('auth.logout and a password change sent at the same time always leave the token revoked', async () => {
    await user('ann');
    const original = await hashPassword(PASSWORD);
    for (let round = 0; round < 3; round++) {
      await t.pool.query('TRUNCATE device_tokens CASCADE');
      await t.pool.query('UPDATE users SET password_hash = $1', [original]);
      const { token } = await signIn();
      const [out, pw] = await Promise.all([
        call('POST', '/api/auth/logout', { token }),
        call('POST', '/api/auth/password', {
          token,
          body: { currentPassword: PASSWORD, newPassword: `another-password-${round}` },
        }),
      ]);
      expect(out.status).toBe(200);
      // The change either lands (200) or finds the token already signed out (401).
      expect([200, 401]).toContain(pw.status);
      expect(await revokedAt()).not.toBeNull();
      expect(await me(token)).toBe(401);
    }
  });

  it('a guard that ends the session because the epoch moved does not revoke (not a sign out)', async () => {
    const id = await user('ann');
    const { token } = await signIn();
    const race = {
      id: 'test.raceGuard',
      method: 'POST',
      path: '/api/test/race-guard',
      auth: 'none',
      responses: { 401: z.object({ error: z.string() }) },
      spec: 'specs/api/auth.md#device-tokens',
    } as const;
    const raced = createTestApp(deps, {
      routes: [
        (api) =>
          api.route(race, async (c) => {
            await bumpSessionEpoch(t.db, id);
            c.get('session').destroy();
            return c.json({ error: 'Not authenticated' }, 401);
          }),
      ],
    }).app;
    expect((await call('POST', '/api/test/race-guard', { token }, raced)).status).toBe(401);
    expect(await revokedAt()).toBeNull();
  });
});
