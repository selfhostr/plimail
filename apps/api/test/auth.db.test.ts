// Auth against a real Postgres: a throwaway database on the lab server (`pnpm lab:up`), made by the shared
// helper (production schema + our additive migrations). Run: pnpm --filter @plimail/api test:db

import { randomBytes } from 'node:crypto';
import { createLogger, type Database } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountsDeps } from '../src/accounts/deps.ts';
import { PgAccountStore } from '../src/accounts/pgStore.ts';
import { SettingsMailer } from '../src/auth/mailer.ts';
import { PgSessionStore } from '../src/pgSessionStore.ts';
import { createTestDb, type TestDb } from '../src/testing/db.ts';
import {
  createTestApp,
  createTestAuthServices,
  createTestDeps,
  jsonOf,
  type TestDeps,
} from '../src/testing.ts';
import { PgUserDirectory } from '../src/users.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };

// Produced by the old backend's code (bcryptjs 2.4.3, otplib 12, its encryption service) with the
// test encryption key: a user it stored must still sign in.
const OLD = {
  key: '0123456789abcdef'.repeat(4),
  hash: '$2a$12$r4WlWDlFM38eMnkl1yrSGOIfifp2MeJvTlcS8b5DKCHkzNibiUHMu',
  password: 'correct horse battery',
  totpStored:
    'enc:v1:58a0db2d5ebd422d5bba5a40:ab61804e9cd9469e05578b8ed09de657:cd790d3f0533810ee0fe9ec13cfe0fe556b467d2b8da180ba7560597b02c1396',
  epochMs: 1796132490000,
  token: '300129',
};

let testDb: TestDb;
let db: Database;

beforeAll(async () => {
  testDb = await createTestDb({ backend: 'postgres' });
  db = testDb.db;
});

afterAll(async () => {
  await testDb?.close();
});

beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions CASCADE`.execute(db);
});

let now = Date.now();

function build(config: Parameters<typeof createTestDeps>[0] = {}) {
  now = Date.now();
  const deps = createTestDeps(
    { appUrl: 'https://mail.example.com', encryptionKey: OLD.key, ...config },
    db,
  ) as TestDeps;
  const log = createLogger({ logLevel: 'silent' });
  (deps as { sessions: unknown }).sessions = new PgSessionStore(db);
  (deps as { users: unknown }).users = new PgUserDirectory(db, log);
  deps.auth = createTestAuthServices(() => now);
  const { app } = createTestApp(deps);
  return { app, deps };
}

type App = ReturnType<typeof build>['app'];

/** A browser: keeps the cookies the server sets. */
class Browser {
  readonly cookies = new Map<string, string>();
  readonly app: App;
  constructor(app: App) {
    this.app = app;
  }
  async req(method: string, path: string, body?: unknown, ip = '198.51.100.1') {
    const headers: Record<string, string> = { ...XRW, 'X-Forwarded-For': ip };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const eq = (pair as string).indexOf('=');
      const k = (pair as string).slice(0, eq);
      const v = (pair as string).slice(eq + 1);
      if (v === '' || /Expires=Thu, 01 Jan 1970/.test(c)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    return {
      status: res.status,
      body: res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null,
    };
  }
  get = (path: string) => this.req('GET', path);
  post = (path: string, body: unknown = {}) => this.req('POST', path, body);
}

async function register(app: App, username: string, password = 'password-123') {
  const b = new Browser(app);
  const r = await b.post('/api/auth/register', { username, password });
  return { b, r };
}

/** Saves a recovery address and uses the link mailed to it; the mails are then forgotten. */
async function setRecoveryEmail(app: App, deps: TestDeps, b: Browser, email: string) {
  expect(
    (await b.req('PATCH', '/api/auth/profile/recovery-email', { email, currentPassword: 'password-123' }))
      .status,
  ).toBe(200);
  const path = /https:\/\/mail\.example\.com(\/recovery-email\/confirm\?token=[0-9a-f]{64})/.exec(
    deps.auth.mailer.sent.at(-1)?.text ?? '',
  )?.[1];
  expect((await app.request(path as string, { method: 'POST' })).status).toBe(200);
  deps.auth.mailer.sent.length = 0;
}

describe('PgSessionStore', () => {
  it('stores, rolls, ends one or every session of a user, and follows the user row', async () => {
    const store = new PgSessionStore(db);
    const { id } = await db
      .insertInto('users')
      .values({ username: 'u' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const later = new Date(Date.now() + 60_000);
    await store.create('a', { userId: id, username: 'u' }, later);
    await store.create('b', { userId: id }, later);
    await store.create('pending', { pendingUserId: id }, later);
    await store.create('ghost', { userId: '00000000-0000-4000-8000-000000000000' }, later);
    expect((await store.get('a'))?.data).toEqual({ userId: id, username: 'u' });
    const rows = await sql<{
      id: string;
      user_id: string | null;
    }>`SELECT id, user_id FROM sessions ORDER BY id`.execute(db);
    expect(rows.rows).toEqual([
      { id: 'a', user_id: id },
      { id: 'b', user_id: id },
      { id: 'ghost', user_id: null },
      { id: 'pending', user_id: null },
    ]);
    // An update never lowers the epoch, and never brings a deleted row back.
    await store.update('a', { userId: id, username: 'u', sessionEpoch: 2 }, later);
    await store.update('a', { userId: id, username: 'u', sessionEpoch: 1, x: 1 }, later);
    expect((await store.get('a'))?.data).toEqual({ userId: id, username: 'u', sessionEpoch: 2, x: 1 });
    await store.update('a', { userId: id, username: 'u' }, later);
    expect((await store.get('a'))?.data).toEqual({ userId: id, username: 'u', sessionEpoch: 2 });
    expect(await store.destroyUser(id, 'a')).toEqual(['b']);
    expect(await store.update('b', { userId: id }, later)).toBe(false);
    expect(await store.get('b')).toBeNull();
    await store.create('old', {}, new Date(Date.now() - 1000));
    expect(await store.get('old')).toBeNull();
    expect(await store.prune()).toBe(1);
    await db.deleteFrom('users').where('id', '=', id).execute();
    expect(await store.get('a')).toBeNull();
  });
});

describe('registration and sign-in', () => {
  it('makes the first user admin, closes registration, and signs in with the password', async () => {
    const { app } = build();
    const { b, r } = await register(app, '  Alice ');
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({
      username: 'alice',
      isAdmin: true,
      totpEnabled: false,
      displayName: null,
    });
    expect((await b.get('/api/auth/me')).body.user).toMatchObject({
      hasPassword: true,
      hasLockPin: false,
      lockPinLength: null,
      locked: false,
    });
    expect((await register(app, 'bob')).r).toEqual({
      status: 403,
      body: { error: 'Registration is currently by invitation only.' },
    });

    const fresh = new Browser(app);
    expect((await fresh.post('/api/auth/login', { username: 'ALICE', password: 'nope-nope' })).status).toBe(
      401,
    );
    const ok = await fresh.post('/api/auth/login', { username: 'ALICE', password: 'password-123' });
    expect(ok.body.user.username).toBe('alice');
    const events = await db
      .selectFrom('auth_events')
      .select(['event_type', 'success'])
      .orderBy('id')
      .execute();
    expect(events).toEqual([
      { event_type: 'login_fail', success: false },
      { event_type: 'login_success', success: true },
    ]);
  });

  it('a stranger who uses up the account-wide limit does not lock the owner out of a known address', async () => {
    const { app } = build();
    await register(app, 'alice');
    const home = '203.0.113.7';
    const owner = new Browser(app);
    expect(
      (await owner.req('POST', '/api/auth/login', { username: 'alice', password: 'password-123' }, home))
        .status,
    ).toBe(200);
    await expect
      .poll(
        async () =>
          (
            await db
              .selectFrom('auth_events')
              .select('id')
              .where('event_type', '=', 'login_success')
              .execute()
          ).length,
      )
      .toBe(1);
    // 32 wrong passwords from four addresses: the account-wide limit (30 an hour) is reached.
    const stranger = new Browser(app);
    for (let i = 0; i < 32; i++) {
      await stranger.req(
        'POST',
        '/api/auth/login',
        { username: 'alice', password: 'guess' },
        `198.51.100.${i % 4}`,
      );
    }
    const elsewhere = new Browser(app);
    expect(
      (
        await elsewhere.req(
          'POST',
          '/api/auth/login',
          { username: 'alice', password: 'password-123' },
          '192.0.2.50',
        )
      ).status,
    ).toBe(429);
    // From the address it signed in from before, the owner still gets in.
    const back = new Browser(app);
    const again = await back.req(
      'POST',
      '/api/auth/login',
      { username: 'alice', password: 'password-123' },
      home,
    );
    expect(again.status).toBe(200);
    expect(again.body.user.username).toBe('alice');
    // A wrong password from there is still a failure, and that address keeps its own limit of 10.
    expect(
      (await back.req('POST', '/api/auth/login', { username: 'alice', password: 'guess' }, home)).status,
    ).toBe(401);
  });

  it('registers with an invite and copies its email', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    const me = (await b.get('/api/auth/me')).body.user;
    await db
      .insertInto('invites')
      .values({
        email: 'Bob@Example.com',
        token: 'tok',
        created_by: me.id,
        expires_at: new Date(Date.now() + 60_000),
      })
      .execute();
    const anon = new Browser(app);
    expect((await anon.get('/api/auth/invite/tok')).body).toEqual({ valid: true, email: 'Bob@Example.com' });
    const r = await anon.post('/api/auth/register', {
      username: 'bob',
      password: 'password-123',
      inviteToken: 'tok',
    });
    expect(r.body.user.isAdmin).toBe(false);
    expect((await anon.get('/api/auth/profile/recovery-email')).body).toMatchObject({
      email: 'bob@example.com',
      pendingEmail: null,
    });
    expect((await new Browser(app).get('/api/auth/invite/tok')).status).toBe(404);
  });

  it('signs in a user the old backend stored (bcrypt $2a$, encrypted TOTP secret)', async () => {
    const { app, deps } = build();
    await db
      .insertInto('users')
      .values({
        username: 'legacy',
        password_hash: OLD.hash,
        totp_secret: OLD.totpStored,
        totp_enabled: true,
      })
      .execute();
    now = OLD.epochMs;
    const b = new Browser(app);
    expect((await b.post('/api/auth/login', { username: 'legacy', password: OLD.password })).body).toEqual({
      requiresTOTP: true,
      deviceTrustAvailable: true,
    });
    const r = await b.post('/api/auth/2fa/challenge', { code: OLD.token, rememberDevice: true });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ username: 'legacy', totpEnabled: true });
    expect(b.cookies.has('mf_td')).toBe(true);
    expect(deps.auth.mail.connected).toHaveLength(1);

    // Replay of the same code: refused, even from a new pending sign-in.
    const other = new Browser(app);
    await other.post('/api/auth/login', { username: 'legacy', password: OLD.password });
    expect((await other.post('/api/auth/2fa/challenge', { code: OLD.token })).body).toEqual({
      error: 'Invalid code',
    });

    // The remembered device skips the second factor, until logout forgets it.
    const again = await b.post('/api/auth/login', { username: 'legacy', password: OLD.password });
    expect(again.body.user?.username).toBe('legacy');
    await b.post('/api/auth/logout');
    b.cookies.set('mf_td', 'stale');
    expect(
      (await b.post('/api/auth/login', { username: 'legacy', password: OLD.password })).body.requiresTOTP,
    ).toBe(true);
  });

  it('does not trust devices when the setting is never', async () => {
    const { app } = build();
    await register(app, 'alice');
    await db.insertInto('system_settings').values({ key: 'mfa_device_trust', value: 'never' }).execute();
    await db.updateTable('users').set({ totp_secret: OLD.totpStored, totp_enabled: true }).execute();
    now = OLD.epochMs;
    const b = new Browser(app);
    expect((await b.post('/api/auth/login', { username: 'alice', password: 'password-123' })).body).toEqual({
      requiresTOTP: true,
      deviceTrustAvailable: false,
    });
    await b.post('/api/auth/2fa/challenge', { code: OLD.token, rememberDevice: true });
    expect(b.cookies.has('mf_td')).toBe(false);
  });
});

describe('second factor', () => {
  it('enables TOTP from Settings, stores it encrypted, and asks for it at sign-in', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    const setup = await b.get('/api/totp/setup');
    const code = await generate({ secret: setup.body.secret, epoch: Math.floor(now / 1000) });
    const enabled = await b.post('/api/totp/enable', { code, password: 'password-123' });
    expect(enabled.body.ok).toBe(true);
    // The codes of the new authenticator come with the answer, once.
    expect(enabled.body.recoveryCodes).toHaveLength(10);
    expect((await b.get('/api/totp/recovery-codes')).body).toMatchObject({ remaining: 10 });
    const row = await db
      .selectFrom('users')
      .select(['totp_secret', 'totp_enabled'])
      .executeTakeFirstOrThrow();
    expect(row.totp_enabled).toBe(true);
    expect(row.totp_secret).toMatch(/^enc:v1:/);
    expect(row.totp_secret).not.toContain(setup.body.secret);

    const c = new Browser(app);
    expect(
      (await c.post('/api/auth/login', { username: 'alice', password: 'password-123' })).body.requiresTOTP,
    ).toBe(true);
    // A pending sign-in is not signed in.
    expect((await c.get('/api/auth/me')).status).toBe(401);
    expect((await c.post('/api/totp/disable', { password: 'wrong-password' })).status).toBe(401);
    expect((await b.post('/api/totp/disable', { password: 'wrong-password' })).body).toEqual({
      error: 'Incorrect password',
    });
    // The password alone does not turn it off: the authenticator (or a recovery code) must agree.
    expect((await b.post('/api/totp/disable', { password: 'password-123' })).body).toEqual({
      error: 'Code required',
    });
    const wrong = await b.post('/api/totp/disable', { password: 'password-123', code: '000000' });
    expect([wrong.status, wrong.body]).toEqual([403, { error: 'Invalid code' }]);
    expect((await b.get('/api/auth/me')).body.user.totpEnabled).toBe(true);
    // A recovery code works once, like the authenticator.
    const [spare] = enabled.body.recoveryCodes;
    expect((await b.post('/api/totp/disable', { password: 'password-123', code: spare })).body).toEqual({
      ok: true,
    });
    expect((await b.get('/api/auth/me')).body.user.totpEnabled).toBe(false);
    expect(deps.auth.mailer.sent).toEqual([]);
  });

  it('mails a code when 2FA is required and the user has a recovery email', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    await setRecoveryEmail(app, deps, b, 'Alice@Example.com');
    await db.insertInto('system_settings').values({ key: 'mfa_enforcement', value: 'required' }).execute();
    const c = new Browser(app);
    const login = await c.post('/api/auth/login', { username: 'alice', password: 'password-123' });
    expect(login.body).toEqual({
      requiresEmailOTP: true,
      emailHint: 'a***e@example.com',
      deviceTrustAvailable: true,
    });
    const mail = deps.auth.mailer.sent[0];
    expect(mail?.to).toBe('alice@example.com');
    const code = /sign-in code: (\d{6})/.exec(mail?.text ?? '')?.[1];
    expect((await c.post('/api/auth/2fa/verify-email-otp', { code: '000000' })).status).toBe(401);
    const ok = await c.post('/api/auth/2fa/verify-email-otp', { code });
    expect(ok.body.user.username).toBe('alice');
  });

  it('refuses the sign-in, rather than offering enrollment, when the code to a recovery email is not sent', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    await setRecoveryEmail(app, deps, b, 'alice@example.com');
    await db.insertInto('system_settings').values({ key: 'mfa_enforcement', value: 'required' }).execute();
    deps.auth.mailer.fail = true;
    const c = new Browser(app);
    const login = await c.post('/api/auth/login', { username: 'alice', password: 'password-123' });
    expect(login.status).toBe(503);
    expect(login.body.requiresMFAEnrollment).toBeUndefined();
    // The password alone does not let anyone set up their own second factor on the account.
    expect((await c.get('/api/auth/2fa/enrollment/setup')).status).not.toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('forces enrollment when 2FA is required and no code can be mailed', async () => {
    const { app } = build();
    await register(app, 'alice');
    await db.insertInto('system_settings').values({ key: 'mfa_enforcement', value: 'required' }).execute();
    const c = new Browser(app);
    expect((await c.post('/api/auth/login', { username: 'alice', password: 'password-123' })).body).toEqual({
      requiresMFAEnrollment: true,
    });
    expect((await c.post('/api/auth/2fa/send-email-otp')).body).toEqual({
      error: 'No pending authentication',
    });
    const setup = await c.get('/api/auth/2fa/enrollment/setup');
    const code = await generate({ secret: setup.body.secret, epoch: Math.floor(now / 1000) });
    const r = await c.post('/api/auth/2fa/enrollment/enable', { code });
    expect(r.body.user).toMatchObject({ username: 'alice', totpEnabled: true });
    expect(r.body.recoveryCodes).toHaveLength(10);
  });
});

describe('password', () => {
  it('changes the password, ending the other sessions only', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    const other = new Browser(app);
    await other.post('/api/auth/login', { username: 'alice', password: 'password-123' });
    const closed: string[] = [];
    deps.hub.closeUser = (userId, except) => void closed.push(`${userId}:${except}`);
    expect(
      (await b.post('/api/auth/password', { currentPassword: 'nope-nope', newPassword: 'new-password' }))
        .body,
    ).toEqual({
      error: 'The current password is wrong',
      code: 'wrong_password',
    });
    expect(
      (await b.post('/api/auth/password', { currentPassword: 'password-123', newPassword: 'new-password' }))
        .status,
    ).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(401);
    expect(closed).toHaveLength(1);
  });

  it('resets a forgotten password through the mailed link, once', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    await setRecoveryEmail(app, deps, b, 'alice@example.com');
    const anon = new Browser(app);
    expect((await anon.post('/api/auth/forgot-password', { email: 'nobody@example.com' })).body).toEqual({
      ok: true,
    });
    expect(deps.auth.mailer.sent).toHaveLength(0);
    await anon.post('/api/auth/forgot-password', { email: 'ALICE@example.com' });
    // Mailed after the answer (no timing difference between known and unknown addresses).
    await vi.waitFor(async () => {
      expect(await db.selectFrom('password_reset_tokens').select('user_id').execute()).toHaveLength(1);
    });
    const token = /reset_token=([0-9a-f]{64})/.exec(deps.auth.mailer.sent[0]?.text ?? '')?.[1];
    expect(deps.auth.mailer.sent[0]?.text).toContain('https://mail.example.com/?reset_token=');
    expect((await anon.post('/api/auth/reset-password', { token, password: 'brand-new-pw' })).body).toEqual({
      ok: true,
    });
    expect((await anon.post('/api/auth/reset-password', { token, password: 'brand-new-pw' })).body).toEqual({
      error: 'Invalid or expired reset link',
    });
    expect((await b.get('/api/auth/me')).status).toBe(401);
    expect((await anon.post('/api/auth/login', { username: 'alice', password: 'brand-new-pw' })).status).toBe(
      200,
    );
  });

  it('answers 200 to forgot-password even when the mail cannot be sent, and keeps no token', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    await setRecoveryEmail(app, deps, b, 'alice@example.com');
    deps.auth.mailer.fail = true;
    expect(
      (await new Browser(app).post('/api/auth/forgot-password', { email: 'alice@example.com' })).status,
    ).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100)); // the background send has failed by now
    expect(await db.selectFrom('password_reset_tokens').selectAll().execute()).toEqual([]);
  });
});

describe('session revocation (security audit, findings 1, 4 and 9)', () => {
  /** Holds the write-back of one session until `release`, as a slow request would. */
  function holdWrites(deps: TestDeps, sessionId: () => string | undefined) {
    const store = deps.sessions as unknown as PgSessionStore;
    const update = store.update.bind(store);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const reached = new Promise<void>((r) => (held = r));
    store.update = async (id, data, expiresAt, opts) => {
      if (id === sessionId()) {
        held();
        await gate;
      }
      return update(id, data, expiresAt, opts);
    };
    return { reached, release };
  }

  const sessionIds = async () =>
    (await sql<{ id: string }>`SELECT id FROM sessions ORDER BY id`.execute(db)).rows.map((r) => r.id);

  const sid = (b: Browser) => {
    const raw = decodeURIComponent(b.cookies.get('connect.sid') ?? '');
    return raw.slice(2, raw.lastIndexOf('.'));
  };

  it('a request in flight during a password change does not bring the other session back', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    const thief = new Browser(app);
    await thief.post('/api/auth/login', { username: 'alice', password: 'password-123' });
    const thiefId = sid(thief);
    const { reached, release } = holdWrites(deps, () => thiefId);
    // The thief's request has loaded the session and written a new TOTP secret into it.
    const inflight = thief.get('/api/totp/setup');
    await reached;
    expect(
      (await b.post('/api/auth/password', { currentPassword: 'password-123', newPassword: 'new-password' }))
        .status,
    ).toBe(200);
    release();
    expect((await inflight).status).toBe(200);
    expect(await sessionIds()).toEqual([sid(b)]);
    expect((await thief.get('/api/auth/me')).status).toBe(401);
    expect((await b.get('/api/auth/me')).status).toBe(200);
  });

  it('looping GET /api/totp/setup across a password change keeps nothing alive', async () => {
    const { app, deps } = build();
    const { b, r } = await register(app, 'alice');
    const thief = new Browser(app);
    await thief.post('/api/auth/login', { username: 'alice', password: 'password-123' });
    const stolen = thief.cookies.get('connect.sid') as string;
    let done = false;
    let calls = 0;
    const loop = async () => {
      while (!done) {
        // The setup limit is its own defence; here the loop stays under it to test the session alone.
        deps.auth.limiter.reset(`totp-setup:${r.body.user.id}`);
        // A fresh browser per request with the stolen cookie: the revocation's cleared cookie is ignored.
        const t = new Browser(app);
        t.cookies.set('connect.sid', stolen);
        await t.get('/api/totp/setup');
        calls++;
      }
    };
    const loops = Promise.all([loop(), loop(), loop(), loop()]);
    const changed = await b.post('/api/auth/password', {
      currentPassword: 'password-123',
      newPassword: 'new-password',
    });
    done = true;
    await loops;
    expect(changed.status).toBe(200);
    expect(calls).toBeGreaterThan(4);
    const t = new Browser(app);
    t.cookies.set('connect.sid', stolen);
    expect((await t.get('/api/auth/me')).status).toBe(401);
    expect(await sessionIds()).toEqual([sid(b)]);
  });

  it('a request in flight during auth.lock does not unlock the session when it saves', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/auth/lock-pin', { pin: '4815' })).status).toBe(200);
    const id = sid(b);
    let hold = true;
    const { reached, release } = holdWrites(deps, () => (hold ? id : undefined));
    // Loaded the session unlocked, wrote a new TOTP secret into it, and waits to save.
    const inflight = b.get('/api/totp/setup');
    await reached;
    hold = false;
    expect((await b.post('/api/auth/lock')).status).toBe(200);
    release();
    expect((await inflight).status).toBe(200);
    expect((await b.get('/api/auth/me')).body.user.locked).toBe(true);
    expect((await b.get('/api/auth/preferences')).status).toBe(423);
    expect((await b.post('/api/auth/unlock', { pin: '4815' })).body).toEqual({ ok: true });
    expect((await b.get('/api/auth/preferences')).status).toBe(200);
  });

  it('a request loaded while locked does not re-lock the session when it saves after the unlock', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/auth/lock-pin', { pin: '4815' })).status).toBe(200);
    expect((await b.post('/api/auth/lock')).status).toBe(200);
    const id = sid(b);
    // auth.me saves the session only when it changes: make the stored isAdmin stale so that it does.
    await sql`UPDATE sessions SET data = jsonb_set(data, '{isAdmin}', to_jsonb(NOT COALESCE((data->>'isAdmin')::boolean, false))) WHERE id = ${id}`.execute(
      db,
    );
    let hold = true;
    const { reached, release } = holdWrites(deps, () => (hold ? id : undefined));
    // Loaded the session locked and waits to save.
    const inflight = b.get('/api/auth/me');
    await reached;
    hold = false;
    expect((await b.post('/api/auth/unlock', { pin: '4815' })).body).toEqual({ ok: true });
    release();
    await inflight;
    expect((await b.get('/api/auth/me')).body.user.locked).toBe(false);
    expect((await b.get('/api/auth/preferences')).status).toBe(200);
  });

  it('refuses a session signed in before the epoch moved, even when its row is still there', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    const [id] = await sessionIds();
    // A reset by the old backend after a rollback, or a row written back by any path: the epoch decides.
    await sql`INSERT INTO user_session_epochs (user_id, epoch) SELECT id, 1 FROM users`.execute(db);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    expect(await sessionIds()).not.toContain(id);
  });

  it('a second factor completes under the epoch of its password check', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    await db.updateTable('users').set({ totp_secret: OLD.totpStored, totp_enabled: true }).execute();
    now = OLD.epochMs;
    const thief = new Browser(app);
    expect(
      (await thief.post('/api/auth/login', { username: 'alice', password: 'password-123' })).body
        .requiresTOTP,
    ).toBe(true);
    expect(
      (await b.post('/api/auth/password', { currentPassword: 'password-123', newPassword: 'new-password' }))
        .status,
    ).toBe(200);
    expect((await thief.post('/api/auth/2fa/challenge', { code: OLD.token })).status).toBe(200);
    expect((await thief.get('/api/auth/me')).status).toBe(401);
  });

  it('a login whose password check straddles a revocation keeps the epoch it read with the hash', async () => {
    const { app } = build();
    await register(app, 'alice');
    await db.updateTable('users').set({ totp_secret: OLD.totpStored, totp_enabled: true }).execute();
    now = OLD.epochMs;
    const device = new Browser(app);
    await device.post('/api/auth/login', { username: 'alice', password: 'password-123' });
    await device.post('/api/auth/2fa/challenge', { code: OLD.token, rememberDevice: true });
    // A new sign-in from the same device (logout would forget the device).
    device.cookies.delete('connect.sid');
    // The trusted device makes the login touch a row after its users SELECT: holding that row lets the
    // revocation commit between the SELECT (hash and epoch) and the completed sign-in.
    const url = new URL(process.env.PLIMAIL_TEST_DATABASE_URL as string);
    url.pathname = `/${(await testDb.pool.query('SELECT current_database() AS d')).rows[0].d}`;
    const locker = new pg.Client({ connectionString: url.toString() });
    await locker.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT id FROM trusted_devices FOR UPDATE');
      const login = device.post('/api/auth/login', { username: 'alice', password: 'password-123' });
      await vi.waitFor(
        async () => {
          const { rows } = await testDb.pool.query(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
          expect(rows[0].n).toBeGreaterThan(0);
        },
        { timeout: 20_000, interval: 20 },
      );
      // A password change (or reset) elsewhere commits now.
      await testDb.pool.query(
        `INSERT INTO user_session_epochs (user_id, epoch) SELECT id, 1 FROM users
         ON CONFLICT (user_id) DO UPDATE SET epoch = user_session_epochs.epoch + 1`,
      );
      await locker.query('COMMIT');
      expect((await login).status).toBe(200);
    } finally {
      await locker.end();
    }
    expect((await device.get('/api/auth/me')).status).toBe(401);
  });

  it('a password change forgets the trusted devices', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    await db.updateTable('users').set({ totp_secret: OLD.totpStored, totp_enabled: true }).execute();
    now = OLD.epochMs;
    const device = new Browser(app);
    await device.post('/api/auth/login', { username: 'alice', password: 'password-123' });
    await device.post('/api/auth/2fa/challenge', { code: OLD.token, rememberDevice: true });
    expect(await db.selectFrom('trusted_devices').select('id').execute()).toHaveLength(1);
    expect(
      (await b.post('/api/auth/password', { currentPassword: 'password-123', newPassword: 'new-password' }))
        .status,
    ).toBe(200);
    expect(await db.selectFrom('trusted_devices').select('id').execute()).toEqual([]);
    expect(
      (await device.post('/api/auth/login', { username: 'alice', password: 'new-password' })).body
        .requiresTOTP,
    ).toBe(true);
  });

  it('admin password set and reset revoke by epoch too', async () => {
    const { app } = build();
    const { b: admin } = await register(app, 'root');
    await db
      .insertInto('system_settings')
      .values({ key: 'registration_open', value: 'true' })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: 'true' }))
      .execute();
    const { b: bob, r } = await register(app, 'bob');
    expect(r.status).toBe(200);
    const bobId = r.body.user.id as string;
    await admin.post('/api/admin/backup/confirm', { password: 'password-123' });
    expect(
      (await admin.post(`/api/admin/users/${bobId}/password`, { password: 'admin-set-pw' })).status,
    ).toBe(200);
    expect((await bob.get('/api/auth/me')).status).toBe(401);
    expect((await admin.get('/api/auth/me')).status).toBe(200);
    const epoch = await sql<{
      e: number;
    }>`SELECT epoch AS e FROM user_session_epochs WHERE user_id = ${bobId}`.execute(db);
    expect(epoch.rows[0]?.e).toBe(1);
  });

  it('changing or removing the recovery email needs the password, however recent the sign-in', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    await setRecoveryEmail(app, deps, b, 'alice@example.com');
    const patch = (body: unknown) => b.req('PATCH', '/api/auth/profile/recovery-email', body);
    expect(await patch({ email: 'thief@example.com' })).toEqual({
      status: 403,
      body: { error: 'Enter your current password to change the recovery email.', code: 'reauth_required' },
    });
    expect((await patch({ email: null })).body.code).toBe('reauth_required');
    // The active address again needs nothing.
    expect((await patch({ email: 'Alice@example.com' })).status).toBe(200);
    expect(await patch({ email: null, currentPassword: 'wrong-password' })).toEqual({
      status: 403,
      body: { error: 'The current password is wrong', code: 'wrong_password' },
    });
    expect(deps.auth.mailer.sent).toHaveLength(0);
    expect((await patch({ email: 'new@example.com', currentPassword: 'password-123' })).body).toEqual({
      ok: true,
    });
    expect(deps.auth.mailer.sent.at(-1)?.to).toBe('new@example.com');
    // The password just checked does not stand for the next change.
    expect((await patch({ email: null })).body.code).toBe('reauth_required');
    expect((await patch({ email: null, currentPassword: 'password-123' })).body).toEqual({ ok: true });
    const row = await db.selectFrom('users').select('recovery_email').executeTakeFirstOrThrow();
    expect(row.recovery_email).toBeNull();
  });
});

describe('profile, lock and preferences', () => {
  it('sets a PIN, locks, refuses a wrong PIN and signs out on the 5th failure', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/auth/lock-pin', { pin: '4815' })).body).toEqual({ ok: true });
    expect((await b.post('/api/auth/lock-pin', { pin: '1234', currentPin: '0000' })).status).toBe(403);
    await b.post('/api/auth/lock');
    expect((await b.get('/api/auth/me')).body.user.locked).toBe(true);
    expect((await b.get('/api/auth/preferences')).status).toBe(423);
    expect((await b.post('/api/auth/unlock', { pin: '4815' })).body).toEqual({ ok: true });
    await b.post('/api/auth/lock');
    for (let i = 0; i < 4; i++)
      expect((await b.post('/api/auth/unlock', { pin: '0000' })).body.error).toBe('Incorrect PIN');
    expect((await b.post('/api/auth/unlock', { pin: '0000' })).body).toEqual({
      error: 'Too many attempts',
      signedOut: true,
    });
    expect((await b.get('/api/auth/me')).status).toBe(401);
  });

  it('the PIN length is kept at setLockPin, learned at unlock for an older PIN, and dropped with the PIN', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    const length = async () => (await b.get('/api/auth/me')).body.user.lockPinLength;
    expect(await length()).toBeNull();
    await b.post('/api/auth/lock-pin', { pin: '48152' });
    expect(await length()).toBe(5);
    // A PIN from before the length was kept: unknown until the next right unlock.
    await db.updateTable('users').set({ preferences: sql`preferences - 'lockPinLength'` }).execute();
    const me = (await b.get('/api/auth/me')).body.user;
    expect(me).toMatchObject({ hasLockPin: true, lockPinLength: null });
    await b.post('/api/auth/lock');
    expect((await b.post('/api/auth/unlock', { pin: '00000' })).status).toBe(401);
    expect(await length()).toBeNull();
    expect((await b.post('/api/auth/unlock', { pin: '48152' })).body).toEqual({ ok: true });
    expect(await length()).toBe(5);
    await b.post('/api/auth/lock-pin', { pin: '4815', currentPin: '48152' });
    expect(await length()).toBe(4);
    await b.req('DELETE', '/api/auth/lock-pin', { currentPin: '4815' });
    expect(await length()).toBeNull();
  });

  it('a forgotten PIN: changed or removed without it only within 10 minutes of a full sign-in', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/auth/lock-pin', { pin: '4815' })).body).toEqual({ ok: true });
    // Just signed in: the current PIN is not needed, but a wrong one given is still refused.
    expect((await b.post('/api/auth/lock-pin', { pin: '1234', currentPin: '0000' })).status).toBe(403);
    expect((await b.post('/api/auth/lock-pin', { pin: '2468' })).body).toEqual({ ok: true });
    expect((await b.post('/api/auth/unlock', { pin: '2468' })).body).toEqual({ ok: true });

    now += 10 * 60 * 1000 + 1;
    expect(await b.post('/api/auth/lock-pin', { pin: '1357' })).toEqual({
      status: 403,
      body: {
        error: 'Enter your current PIN, or sign in again to choose a new one.',
        code: 'reauth_required',
      },
    });
    expect((await b.req('DELETE', '/api/auth/lock-pin', {})).body.code).toBe('reauth_required');
    expect((await b.post('/api/auth/lock-pin', { pin: '1357', currentPin: '2468' })).body).toEqual({
      ok: true,
    });

    // Signing in again opens the window again (as "Code oublié ?" does: sign out, sign in).
    await b.post('/api/auth/logout');
    expect((await b.post('/api/auth/login', { username: 'alice', password: 'password-123' })).status).toBe(
      200,
    );
    expect((await b.req('DELETE', '/api/auth/lock-pin', {})).body).toEqual({ ok: true });
    expect((await b.get('/api/auth/me')).body.user.hasLockPin).toBe(false);
  });

  it('a PIN unlock is not a sign-in: after lock and unlock the current PIN is needed again', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/auth/lock-pin', { pin: '4815' })).body).toEqual({ ok: true });
    await b.post('/api/auth/lock');
    // Locked: the PIN cannot be changed at all (423), whatever the sign-in time.
    expect((await b.post('/api/auth/lock-pin', { pin: '1234' })).status).toBe(423);
    expect((await b.post('/api/auth/unlock', { pin: '4815' })).body).toEqual({ ok: true });
    expect((await b.post('/api/auth/lock-pin', { pin: '1234' })).body.code).toBe('reauth_required');
    expect((await b.req('DELETE', '/api/auth/lock-pin', {})).status).toBe(403);
    // The other sensitive changes ask for the password again too.
    expect(
      (await b.req('PATCH', '/api/auth/profile/recovery-email', { email: 'a@example.org' })).body.code,
    ).toBe('reauth_required');
  });

  it('merges preferences and adds to the image whitelist atomically', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    await db.insertInto('system_settings').values({ key: 'custom_css', value: 'body{}' }).execute();
    await b.req('PATCH', '/api/auth/preferences', { pageSize: 50, theme: 'nord', threadedView: true });
    await Promise.all([
      b.post('/api/auth/preferences/whitelist-add', { type: 'domain', value: 'Example.com' }),
      b.post('/api/auth/preferences/whitelist-add', { type: 'domain', value: 'other.org' }),
      b.post('/api/auth/preferences/whitelist-add', { type: 'address', value: 'a@b.co' }),
    ]);
    await b.post('/api/auth/preferences/whitelist-add', { type: 'domain', value: 'example.com' });
    const prefs = (await b.get('/api/auth/preferences')).body;
    expect(prefs).toMatchObject({ pageSize: '50', theme: 'system', threadedView: true, customCss: 'body{}' });
    expect(prefs.imageWhitelist.domains.sort()).toEqual(['example.com', 'other.org']);
    expect(prefs.imageWhitelist.addresses).toEqual(['a@b.co']);
  });

  it('updates the profile and the avatar', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    expect((await b.req('PATCH', '/api/auth/profile', { displayName: '  Alice A.  ' })).body).toEqual({
      ok: true,
      displayName: 'Alice A.',
    });
    await b.post('/api/auth/avatar', { avatar: 'data:image/png;base64,AAAA' });
    expect((await b.get('/api/auth/me')).body.user).toMatchObject({
      displayName: 'Alice A.',
      avatar: 'data:image/png;base64,AAAA',
    });
    await b.req('DELETE', '/api/auth/avatar');
    expect((await b.get('/api/auth/me')).body.user.avatar).toBeNull();
  });
});

describe('passkeys', () => {
  it('asks for the password before registration options, and lists none', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    expect((await b.get('/api/passkeys')).body).toEqual({ passkeys: [] });
    expect((await b.post('/api/passkeys/registration/options', { password: 'nope' })).body).toEqual({
      error: 'Incorrect password',
      reauth: 'password',
    });
    const r = await b.post('/api/passkeys/registration/options', { password: 'password-123' });
    expect(r.body.options.rp).toEqual({ name: 'Plimail', id: 'mail.example.com' });
    expect(r.body.options.authenticatorSelection).toMatchObject({
      residentKey: 'required',
      userVerification: 'required',
    });
    const notFound = await b.req('DELETE', '/api/passkeys/00000000-0000-4000-8000-000000000000', {
      password: 'password-123',
    });
    expect(notFound).toEqual({ status: 404, body: { error: 'Passkey not found' } });
  });
});

describe('admin users', () => {
  it('lists, renames, demotes, sets a password and deletes, logging each change', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    await db
      .insertInto('system_settings')
      .values({ key: 'registration_open', value: 'true' })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: 'true' }))
      .execute();
    const bob = await register(app, 'bob');
    const bobId = bob.r.body.user.id;
    expect((await b.post('/api/admin/backup/confirm', { password: 'password-123' })).status).toBe(200);

    const list = await b.get('/api/admin/users');
    expect(list.body.total).toBe(2);
    expect(list.body.users.map((u: { username: string }) => u.username)).toEqual(['alice', 'bob']);
    expect((await bob.b.get('/api/admin/users')).status).toBe(403);

    expect((await b.req('PATCH', `/api/admin/users/${bobId}`, { username: 'alice' })).status).toBe(409);
    expect(
      (await b.req('PATCH', `/api/admin/users/${bobId}`, { username: 'Robert', isAdmin: true })).body,
    ).toEqual({
      ok: true,
    });
    expect((await bob.b.get('/api/admin/users')).status).toBe(200);

    expect((await b.post(`/api/admin/users/${bobId}/password`, { password: 'set-by-admin' })).body).toEqual({
      ok: true,
    });
    expect((await bob.b.get('/api/auth/me')).status).toBe(401);
    expect(
      (await new Browser(app).post('/api/auth/login', { username: 'robert', password: 'set-by-admin' }))
        .status,
    ).toBe(200);

    expect((await b.req('DELETE', `/api/admin/users/${bobId}`)).body).toEqual({ ok: true });
    const events = (await b.get('/api/admin/auth-events')).body;
    const types = events.events.map((e: { event_type: string }) => e.event_type);
    expect(types).toContain('admin_user_update');
    expect(types).toContain('admin_password_set');
    expect(types).toContain('admin_user_delete');
    const del = events.events.find((e: { event_type: string }) => e.event_type === 'admin_user_delete');
    expect(del).toMatchObject({ username: 'robert', user_id: null, actor_username: 'alice' });
    expect(typeof del.id).toBe('string');
  });
});

describe('admin settings, invites and system email', () => {
  /** The accounts deps on Postgres, so the connection policy reads the admin settings. */
  const withPgPolicy = (deps: TestDeps) => {
    (deps as { mailAccounts: unknown }).mailAccounts = {
      ...createAccountsDeps({ store: new PgAccountStore(db), encryptionKey: OLD.key }),
      resolveHost: async () => [],
    };
  };

  it('saves settings key by key, keeping those before a refused one', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/admin/backup/confirm', { password: 'password-123' })).status).toBe(200);
    const refused = await b.req('PATCH', '/api/admin/settings', {
      registration_open: true,
      auth_max_attempts: '20',
      mfa_device_trust: '7d',
      mfa_enforcement: 'sometimes',
      custom_css: 'body{}',
    });
    expect(refused).toEqual({
      status: 400,
      body: { error: 'mfa_enforcement must be "off" or "required"' },
    });
    const { settings } = (await b.get('/api/admin/settings')).body;
    expect(settings).toMatchObject({ registration_open: 'true', auth_max_attempts: '20' });
    expect(settings.mfa_device_trust).toBeUndefined();
    expect(settings.custom_css).toBeUndefined();
    // A NUL anywhere in a request body is refused before the handler (route.ts, nulPath).
    expect((await b.req('PATCH', '/api/admin/settings', { custom_css: 'a\0b' })).status).toBe(400);
    expect((await b.get('/api/admin/settings')).body.settings.custom_css).toBeUndefined();
  });

  it('applies a new sign-in budget at once', async () => {
    const { app } = build();
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/admin/backup/confirm', { password: 'password-123' })).status).toBe(200);
    await b.req('PATCH', '/api/admin/settings', { auth_max_attempts: 2, auth_window_minutes: 1 });
    const stranger = new Browser(app);
    const attempt = () =>
      stranger.req('POST', '/api/auth/login', { username: 'nobody', password: 'x' }, '203.0.113.50');
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
  });

  it('creates, lists and deletes invites; the invite link registers a user', async () => {
    const { app, deps } = build();
    const { b } = await register(app, 'alice');
    const created = await b.post('/api/admin/invites', { email: 'Bob@Example.com' });
    expect(created.body).toMatchObject({ ok: true, emailSent: true, emailError: null });
    expect(deps.auth.mailer.sent).toHaveLength(1);
    const token = new URL(created.body.inviteUrl).searchParams.get('invite');
    const list = (await b.get('/api/admin/invites')).body;
    expect(list.total).toBe(1);
    expect(list.invites[0]).toMatchObject({ email: 'bob@example.com', token, used_at: null });
    expect(Date.parse(list.invites[0].expires_at) - Date.now()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);

    const bob = new Browser(app);
    const reg = await bob.post('/api/auth/register', {
      username: 'bob',
      password: 'password-123',
      inviteToken: token,
    });
    expect(reg.status).toBe(200);
    const used = (await b.get('/api/admin/invites')).body.invites[0];
    expect(used.used_by_username).toBe('bob');
    expect(used.used_at).not.toBeNull();

    expect((await b.req('DELETE', `/api/admin/invites/${used.id}`)).body).toEqual({ ok: true });
    expect((await b.get('/api/admin/invites')).body.total).toBe(0);
  });

  it('stores the system email with an encrypted password, never returns it, and keeps it on resave', async () => {
    const { app, deps } = build();
    withPgPolicy(deps);
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/admin/backup/confirm', { password: 'password-123' })).status).toBe(200);
    await b.req('PATCH', '/api/admin/settings', { allow_private_hosts: true });
    expect(
      (
        await b.post('/api/admin/system-email', {
          host: '127.0.0.1',
          port: '1025',
          user: 'sys',
          pass: 'secret',
        })
      ).body,
    ).toEqual({ ok: true });
    const stored = await db
      .selectFrom('system_settings')
      .select('value')
      .where('key', '=', 'system_email_config')
      .executeTakeFirstOrThrow();
    expect(stored.value).not.toContain('secret');
    expect((await b.get('/api/admin/system-email')).body).toEqual({
      lastFailure: null,
      config: {
        host: '127.0.0.1',
        port: 1025,
        tls: 'STARTTLS',
        user: 'sys',
        pass: '••••••••',
        fromName: 'Plimail',
        fromEmail: 'sys',
      },
    });
    await b.post('/api/admin/system-email', { host: '127.0.0.1', port: 1025, user: 'sys', pass: '••••••••' });
    const again = await db
      .selectFrom('system_settings')
      .select('value')
      .where('key', '=', 'system_email_config')
      .executeTakeFirstOrThrow();
    expect(JSON.parse(again.value).pass).toBe(JSON.parse(stored.value).pass);
    expect((await b.req('DELETE', '/api/admin/system-email')).body).toEqual({ ok: true });
    expect((await b.get('/api/admin/system-email')).body).toEqual({ config: null });
  });

  it('tests the system email against the lab Mailpit and sends the invite through it', async () => {
    const { app, deps } = build();
    const mailer = new SettingsMailer(db, OLD.key, createLogger({ logLevel: 'silent' }));
    (deps.auth as { mailer: unknown }).mailer = mailer;
    withPgPolicy(deps);
    const { b } = await register(app, 'alice');
    expect((await b.post('/api/admin/backup/confirm', { password: 'password-123' })).status).toBe(200);
    // Mailpit offers no STARTTLS.
    await b.req('PATCH', '/api/admin/settings', { allow_private_hosts: true, allow_insecure_tls: true });
    await b.post('/api/admin/system-email', {
      host: '127.0.0.1',
      port: 1025,
      user: 'sys',
      pass: 'any',
      fromEmail: 'system@lab.test',
    });
    expect((await b.post('/api/admin/system-email/test')).body).toEqual({ ok: true });

    const to = `invite-${randomBytes(4).toString('hex')}@lab.test`;
    const created = await b.post('/api/admin/invites', { email: to });
    expect(created.body).toMatchObject({ emailSent: true, emailError: null });
    const found = await fetch(`http://localhost:8025/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const { messages } = (await found.json()) as {
      messages: { Subject: string; From: { Address: string } }[];
    };
    expect(messages[0]).toMatchObject({
      Subject: "You've been invited to Plimail",
      From: { Address: 'system@lab.test' },
    });

    // A port nothing listens on: the SMTP error comes back as a 400.
    await b.post('/api/admin/system-email', { host: '127.0.0.1', port: 1, user: 'sys', pass: 'any' });
    const down = await b.post('/api/admin/system-email/test');
    expect(down.status).toBe(400);
    expect(down.body.error).toMatch(/ECONNREFUSED|connect/i);
  });
});
