// Device tokens on the real schema (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL): auth.deviceLogin
// with and without a second factor, `Authorization: Bearer` on /api and /ws, revocation (user, password change,
// epoch, logout, "sign out the others"), the bearer-or-cookie precedence, and ownership (INV-24).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { pruneDeviceTokens } from '../auth/deviceTokens.ts';
import { hashPassword } from '../auth/password.ts';
import { recoveryKey, replaceRecoveryCodes } from '../auth/recoveryCodes.ts';
import { bumpSessionEpoch } from '../auth/sessionEpoch.ts';
import { encryptTotpSecret, newTotpSecret } from '../auth/totp.ts';
import { backgroundIdle } from '../background.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  jsonOf,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const JSON_TYPE = { 'Content-Type': 'application/json' };
const XRW = { 'X-Requested-With': 'Plimail', ...JSON_TYPE };
const PASSWORD = 'password-123';
const DEVICE = { deviceName: 'Pixel 9', platform: 'android' };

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
): Promise<Answer> {
  const headers: Record<string, string> = { ...JSON_TYPE, ...opts.headers };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await app.request(path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const body = res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null;
  return { status: res.status, body, res };
}

const deviceLogin = (body: Record<string, unknown>) => call('POST', '/api/auth/device-login', { body });

async function signIn(username = 'ann', device = DEVICE): Promise<string> {
  const r = await deviceLogin({ username, password: PASSWORD, ...device });
  expect(r.status).toBe(200);
  return r.body.token as string;
}

const events = async () =>
  (await t.pool.query('SELECT event_type, success FROM auth_events ORDER BY id')).rows.map(
    (r) => `${r.event_type}:${r.success}`,
  );

describe('auth.deviceLogin without a second factor', () => {
  it('answers a token once, stores only its hash, and the token signs requests in without a cookie', async () => {
    const id = await user('ann');
    const r = await deviceLogin({ username: 'Ann ', password: PASSWORD, ...DEVICE });
    expect(r.status).toBe(200);
    expect(r.res.headers.getSetCookie()).toEqual([]);
    expect(r.body.token).toMatch(/^plmd_[A-Za-z0-9_-]{43}$/);
    expect(r.body.user).toMatchObject({ id, username: 'ann' });
    expect(r.body.device).toMatchObject({ name: 'Pixel 9', platform: 'android', current: false });
    const stored = (await t.pool.query('SELECT token_hash, user_id, epoch FROM device_tokens')).rows;
    expect(stored).toHaveLength(1);
    expect(stored[0].token_hash).not.toContain(r.body.token);
    expect(stored[0]).toMatchObject({ user_id: id, epoch: 0 });

    const me = await call('GET', '/api/auth/me', { token: r.body.token });
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(id);
    expect(me.res.headers.getSetCookie()).toEqual([]);
    // No session row was written for it either.
    expect((await t.pool.query('SELECT count(*)::int AS n FROM sessions')).rows[0].n).toBe(0);
    await backgroundIdle();
    expect(await events()).toEqual(['device_login:true']);
  });

  it('refuses a wrong password, an unknown name, and checks the body in the order of the spec', async () => {
    await user('ann');
    expect((await deviceLogin({ username: 'ann', ...DEVICE })).status).toBe(400);
    const noName = await deviceLogin({ username: 'ann', password: PASSWORD, platform: 'ios' });
    expect(noName.status).toBe(400);
    const badPlatform = await deviceLogin({
      username: 'ann',
      password: PASSWORD,
      deviceName: 'x',
      platform: 'tv',
    });
    expect(badPlatform.status).toBe(400);
    const wrong = await deviceLogin({ username: 'ann', password: 'nope', ...DEVICE });
    expect(wrong).toMatchObject({ status: 401, body: { error: 'Invalid credentials' } });
    const unknown = await deviceLogin({ username: 'bob', password: PASSWORD, ...DEVICE });
    expect(unknown).toMatchObject({ status: 401, body: { error: 'Invalid credentials' } });
    expect((await t.pool.query('SELECT count(*)::int AS n FROM device_tokens')).rows[0].n).toBe(0);
    await backgroundIdle();
    expect(await events()).toEqual(['login_fail:false', 'login_fail:false']);
  });

  it('counts failures against the same per-account budget as the web sign-in', async () => {
    await user('ann');
    let last: Answer | null = null;
    for (let i = 0; i < 12; i++) last = await deviceLogin({ username: 'ann', password: 'nope', ...DEVICE });
    expect(last?.status).toBe(429);
    // The web sign-in of that account from that address is throttled as well, right password or not.
    const web = await call('POST', '/api/auth/login', {
      body: { username: 'ann', password: PASSWORD },
      headers: { 'X-Requested-With': 'Plimail' },
    });
    expect(web.status).toBe(429);
  });

  it('needs no X-Requested-With header (no cookie is set)', async () => {
    await user('ann');
    const r = await app.request('/api/auth/device-login', {
      method: 'POST',
      headers: JSON_TYPE,
      body: JSON.stringify({ username: 'ann', password: PASSWORD, ...DEVICE }),
    });
    expect(r.status).toBe(200);
  });
});

describe('auth.deviceLogin with a second factor', () => {
  it('TOTP: a challenge, a wrong code refused, the right one gives the token, the challenge is single use', async () => {
    const secret = newTotpSecret();
    await user('ann', { totp_enabled: true, totp_secret: encryptTotpSecret(secret, TEST_ENCRYPTION_KEY) });
    const step1 = await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE });
    expect(step1.status).toBe(200);
    expect(step1.body).toMatchObject({ requiresTOTP: true, expiresIn: 300 });
    expect(step1.body.token).toBeUndefined();
    const { challenge } = step1.body;

    expect((await deviceLogin({ challenge, code: '000000' })).status).toBe(401);
    const code = await generate({ secret, epoch: Math.floor(Date.now() / 1000) });
    const step2 = await deviceLogin({ challenge, code });
    expect(step2.status).toBe(200);
    expect(step2.body.token).toMatch(/^plmd_/);
    expect(step2.body.device.name).toBe('Pixel 9');

    // Replayed: the challenge is gone.
    expect(await deviceLogin({ challenge, code })).toMatchObject({
      status: 400,
      body: { error: 'No pending authentication' },
    });
    // The challenge is not a session: as a cookie it signs nothing in.
    expect((await t.pool.query('SELECT count(*)::int AS n FROM sessions')).rows[0].n).toBe(0);
    await backgroundIdle();
    expect(await events()).toEqual(['totp_fail:false', 'device_login:true']);
  });

  async function totpUser(name = 'ann') {
    const secret = newTotpSecret();
    const id = await user(name, {
      totp_enabled: true,
      totp_secret: encryptTotpSecret(secret, TEST_ENCRYPTION_KEY),
    });
    return { id, secret, code: () => generate({ secret, epoch: Math.floor(Date.now() / 1000) }) };
  }

  async function recoveryCodes(id: string, secret: string): Promise<string[]> {
    const key = (await recoveryKey(t.db, TEST_ENCRYPTION_KEY, deps.log, { create: true })) as Buffer;
    return replaceRecoveryCodes(t.db, key, id, secret);
  }

  it('a recovery code stands in for the authenticator, once, and says how many are left', async () => {
    const { id, secret } = await totpUser();
    const [good] = await recoveryCodes(id, secret);
    const first = (await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE })).body.challenge;
    const r = await deviceLogin({ challenge: first, code: good });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ recoveryCodesRemaining: 9 });
    const again = (await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE })).body.challenge;
    expect(await deviceLogin({ challenge: again, code: good })).toMatchObject({
      status: 401,
      body: { error: 'Invalid code' },
    });
    await backgroundIdle();
    expect(await events()).toEqual([
      'recovery_code_used:true',
      'device_login:true',
      'recovery_code_fail:false',
    ]);
  });

  it('two valid recovery codes sent at once on one challenge sign in one device only', async () => {
    const { id, secret } = await totpUser();
    const [a, b] = await recoveryCodes(id, secret);
    const { challenge } = (await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE })).body;
    const answers = await Promise.all([
      deviceLogin({ challenge, code: a }),
      deviceLogin({ challenge, code: b }),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM device_tokens')).rows[0].n).toBe(1);
  });

  it('a TOTP code used by the web sign-in is refused to a device, and the other way round', async () => {
    const { code } = await totpUser();
    const totp = await code();
    // Device first, then the web with the same code.
    const { challenge } = (await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE })).body;
    expect((await deviceLogin({ challenge, code: totp })).status).toBe(200);
    const web = await call('POST', '/api/auth/login', {
      body: { username: 'ann', password: PASSWORD },
      headers: XRW,
    });
    const cookie = (web.res.headers.getSetCookie()[0] ?? '').split(';')[0] as string;
    const step = await call('POST', '/api/auth/2fa/challenge', {
      cookie,
      body: { code: totp },
      headers: XRW,
    });
    expect(step).toMatchObject({ status: 401, body: { error: 'Invalid code' } });
    // Web first, then a device: the same code with the guard cleared (as if the first use above never happened).
    await t.pool.query('DELETE FROM user_totp_steps');
    const web2 = await call('POST', '/api/auth/login', {
      body: { username: 'ann', password: PASSWORD },
      headers: XRW,
    });
    const cookie2 = (web2.res.headers.getSetCookie()[0] ?? '').split(';')[0] as string;
    expect(
      (await call('POST', '/api/auth/2fa/challenge', { cookie: cookie2, body: { code: totp }, headers: XRW }))
        .status,
    ).toBe(200);
    const next = (await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE })).body.challenge;
    expect(await deviceLogin({ challenge: next, code: totp })).toMatchObject({
      status: 401,
      body: { error: 'Invalid code' },
    });
  });

  /** A web sign-in through the password step: the cookie of the session waiting for the second factor. */
  async function webPending(): Promise<string> {
    const web = await call('POST', '/api/auth/login', {
      body: { username: 'ann', password: PASSWORD },
      headers: XRW,
    });
    expect(web.body).toMatchObject({ requiresTOTP: true });
    return (web.res.headers.getSetCookie()[0] ?? '').split(';')[0] as string;
  }
  const webCode = (cookie: string, code: string) =>
    call('POST', '/api/auth/2fa/challenge', { cookie, body: { code }, headers: XRW });

  it('accepts the code of the previous or the next step, on the web and on a device', async () => {
    const { secret } = await totpUser();
    const now = Math.floor(Date.now() / 1000);
    // A phone 30 s behind the server, then one 30 s ahead.
    expect((await webCode(await webPending(), await generate({ secret, epoch: now - 30 }))).status).toBe(200);
    const { challenge } = (await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE })).body;
    expect((await deviceLogin({ challenge, code: await generate({ secret, epoch: now + 30 }) })).status).toBe(
      200,
    );
    // Two steps away is still wrong.
    expect(await webCode(await webPending(), await generate({ secret, epoch: now + 90 }))).toMatchObject({
      status: 401,
      body: { error: 'Invalid code' },
    });
  });

  it('one TOTP code sent by two web sign-ins at once signs in one of them', async () => {
    const { code } = await totpUser();
    const totp = await code();
    const [a, b] = [await webPending(), await webPending()];
    const answers = await Promise.all([webCode(a, totp), webCode(b, totp)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await events()).toContain('totp_fail:false');
  });

  it('a TOTP code that signed in cannot turn two-factor off, the next one can', async () => {
    const { secret } = await totpUser();
    const now = Math.floor(Date.now() / 1000);
    const used = await generate({ secret, epoch: now });
    const signedIn = await webCode(await webPending(), used);
    expect(signedIn.status).toBe(200);
    const cookie = (signedIn.res.headers.getSetCookie()[0] ?? '').split(';')[0] as string;
    const disable = (code: string) =>
      call('POST', '/api/totp/disable', { cookie, body: { password: PASSWORD, code }, headers: XRW });
    expect(await disable(used)).toMatchObject({ status: 403, body: { error: 'Invalid code' } });
    expect((await disable(await generate({ secret, epoch: now + 30 }))).status).toBe(200);
    expect((await t.pool.query('SELECT totp_enabled FROM users')).rows[0].totp_enabled).toBe(false);
  });

  it('the code that turned two-factor on cannot sign in again', async () => {
    await user('ann');
    const web = await call('POST', '/api/auth/login', {
      body: { username: 'ann', password: PASSWORD },
      headers: XRW,
    });
    expect(web.status).toBe(200);
    const cookie = (web.res.headers.getSetCookie()[0] ?? '').split(';')[0] as string;
    const setup = await call('GET', '/api/totp/setup', { cookie, headers: XRW });
    expect(setup.status).toBe(200);
    const secret = setup.body.secret as string;
    const now = Math.floor(Date.now() / 1000);
    const used = await generate({ secret, epoch: now });
    expect(
      (
        await call('POST', '/api/totp/enable', {
          cookie,
          body: { code: used, password: PASSWORD },
          headers: XRW,
        })
      ).status,
    ).toBe(200);
    expect(await webCode(await webPending(), used)).toMatchObject({
      status: 401,
      body: { error: 'Invalid code' },
    });
    expect((await webCode(await webPending(), await generate({ secret, epoch: now + 30 }))).status).toBe(200);
  });

  it('shares the per-user second factor budget: the sixth try is 429, even with the right code', async () => {
    const { code } = await totpUser();
    const { challenge } = (await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE })).body;
    for (let i = 0; i < 5; i++) expect((await deviceLogin({ challenge, code: '000000' })).status).toBe(401);
    expect(await deviceLogin({ challenge, code: await code() })).toMatchObject({
      status: 429,
      body: { error: 'Too many attempts. Please log in again.' },
    });
    expect((await t.pool.query('SELECT count(*)::int AS n FROM device_tokens')).rows[0].n).toBe(0);
  });

  it('an unknown or malformed challenge answers 400', async () => {
    expect((await deviceLogin({ challenge: 'x', code: '123456' })).status).toBe(400);
    expect((await deviceLogin({ challenge: 'a'.repeat(43), code: '123456' })).status).toBe(400);
  });

  it('email code when the second factor is required, with a resend', async () => {
    await t.pool.query("INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required')");
    await user('ann', { recovery_email: 'ann@example.org' });
    const step1 = await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE });
    expect(step1.body).toMatchObject({
      requiresEmailOTP: true,
      emailHint: 'a*n@example.org',
      expiresIn: 600,
    });
    const { challenge } = step1.body;
    const resend = await deviceLogin({ challenge, resend: true });
    expect(resend.body).toEqual({ ok: true, emailHint: 'a*n@example.org' });
    const mails = deps.auth.mailer.sent;
    expect(mails).toHaveLength(2);
    const code = /sign-in code: (\d{6})/.exec(mails[1]?.text ?? '')?.[1] as string;
    expect((await deviceLogin({ challenge, code: '111111' })).status).toBe(401);
    const step2 = await deviceLogin({ challenge, code });
    expect(step2.status).toBe(200);
    expect(step2.body.token).toMatch(/^plmd_/);
  });

  it('required second factor, recovery address but the code mail fails: 503, no enrollment', async () => {
    await t.pool.query("INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required')");
    await user('ann', { recovery_email: 'ann@example.org' });
    deps.auth.mailer.fail = 'smtp down';
    const r = await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE });
    expect(r).toMatchObject({ status: 503, body: { code: 'code_not_sent' } });
    expect(r.body.enrollmentToken).toBeUndefined();
    expect((await t.pool.query('SELECT count(*)::int AS n FROM sessions')).rows[0].n).toBe(0);
  });

  it('no second factor is asked of a person an administrator exempted, until theirs is on', async () => {
    await t.pool.query("INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required')");
    const id = await user('ann');
    await t.pool.query('INSERT INTO user_mfa_exemptions (user_id) VALUES ($1)', [id]);
    const signIn = () => deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE });
    expect((await signIn()).body.token).toMatch(/^plmd_/);
    await t.pool.query('UPDATE users SET totp_enabled = true WHERE id = $1', [id]);
    await t.pool.query('UPDATE users SET totp_enabled = false WHERE id = $1', [id]);
    expect((await signIn()).body).toMatchObject({ requiresMFAEnrollment: true });
  });

  it('a password changed between the two steps leaves the new device revoked', async () => {
    const secret = newTotpSecret();
    const id = await user('ann', {
      totp_enabled: true,
      totp_secret: encryptTotpSecret(secret, TEST_ENCRYPTION_KEY),
    });
    const { challenge } = (await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE })).body;
    await bumpSessionEpoch(t.db, id);
    const code = await generate({ secret, epoch: Math.floor(Date.now() / 1000) });
    const r = await deviceLogin({ challenge, code });
    expect(r.status).toBe(200);
    expect((await call('GET', '/api/auth/me', { token: r.body.token })).status).toBe(401);
  });
});

describe('device enrollment (second factor required, none yet)', () => {
  const setupCall = (body: Record<string, unknown>, opts: { token?: string } = {}) =>
    call('POST', '/api/auth/device-login/enrollment/setup', { body, ...opts });
  const enableCall = (body: Record<string, unknown>, opts: { token?: string } = {}) =>
    call('POST', '/api/auth/device-login/enrollment/enable', { body, ...opts });
  const codeOf = (secret: string, at = Date.now()) => generate({ secret, epoch: Math.floor(at / 1000) });
  const count = async (table: string) =>
    (await t.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

  async function enrolling(name = 'ann'): Promise<{ id: string; enrollmentToken: string }> {
    await t.pool.query(
      "INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required') ON CONFLICT DO NOTHING",
    );
    const id = await user(name);
    const r = await deviceLogin({ username: name, password: PASSWORD, ...DEVICE });
    expect(r.status).toBe(200);
    return { id, enrollmentToken: r.body.enrollmentToken };
  }

  it('a token from the password, setup, a wrong code, then the right one: device signed in, codes shown once', async () => {
    await t.pool.query("INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required')");
    const id = await user('ann');
    const first = await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE });
    expect(first.status).toBe(200);
    expect(first.res.headers.getSetCookie()).toEqual([]);
    expect(first.body).toEqual({
      requiresMFAEnrollment: true,
      enrollmentToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresIn: 600,
    });
    const { enrollmentToken } = first.body;
    // Stored under its hash only, and not as a session of the user.
    const rows = (await t.pool.query('SELECT id, user_id, data::text AS data FROM sessions')).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toMatch(/^devenrol:[0-9a-f]{64}$/);
    expect(rows[0].user_id).toBeNull();
    expect(`${rows[0].id}${rows[0].data}`).not.toContain(enrollmentToken);
    expect(await count('device_tokens')).toBe(0);

    // Enable before any setup: nothing to confirm.
    expect(await enableCall({ enrollmentToken, code: '123456' })).toMatchObject({
      status: 400,
      body: { error: 'Setup session expired. Start over.' },
    });
    const setup = await setupCall({ enrollmentToken });
    expect(setup.status).toBe(200);
    expect(setup.res.headers.getSetCookie()).toEqual([]);
    expect(setup.body.qrCode).toMatch(/^data:image\/png;base64,/);
    const { secret } = setup.body as { secret: string };
    // The secret is kept encrypted with the token.
    const stored = (await t.pool.query('SELECT data::text AS data FROM sessions')).rows[0].data as string;
    expect(stored).not.toContain(secret);

    expect(await enableCall({ enrollmentToken, code: '000000' })).toMatchObject({
      status: 400,
      body: { error: 'Invalid code, check your device clock and try again.' },
    });
    const code = await codeOf(secret);
    const done = await enableCall({ enrollmentToken, code });
    expect(done.status).toBe(200);
    expect(done.res.headers.getSetCookie()).toEqual([]);
    expect(done.body.token).toMatch(/^plmd_[A-Za-z0-9_-]{43}$/);
    expect(done.body.recoveryCodes).toHaveLength(10);
    expect(done.body.user).toMatchObject({ id, totpEnabled: true });
    expect(done.body.device).toMatchObject({ name: 'Pixel 9', platform: 'android' });
    const row = (await t.pool.query('SELECT totp_enabled, totp_secret FROM users')).rows[0];
    expect(row.totp_enabled).toBe(true);
    expect(row.totp_secret).not.toContain(secret);
    expect((await call('GET', '/api/auth/me', { token: done.body.token })).status).toBe(200);
    await backgroundIdle();
    expect(await events()).toEqual(
      expect.arrayContaining(['totp_fail:false', 'totp_success:true', 'device_login:true']),
    );

    // Single use: the token is gone, and so is its session row.
    expect(await enableCall({ enrollmentToken, code })).toMatchObject({
      status: 400,
      body: { error: 'No pending enrollment' },
    });
    expect(await setupCall({ enrollmentToken })).toMatchObject({ status: 400 });
    expect(await count('sessions')).toBe(0);
    // The code that enrolled cannot sign another device in (user_totp_steps), and the second factor is now asked.
    const again = await deviceLogin({ username: 'ann', password: PASSWORD, ...DEVICE });
    expect(again.body.requiresTOTP).toBe(true);
    expect((await deviceLogin({ challenge: again.body.challenge, code })).status).toBe(401);
  });

  it('the token is good for nothing else: not a bearer, not a cookie, not a challenge', async () => {
    const { enrollmentToken } = await enrolling();
    expect((await call('GET', '/api/auth/me', { token: enrollmentToken })).status).toBe(401);
    expect((await call('GET', '/api/totp/setup', { token: enrollmentToken })).status).toBe(401);
    expect(
      (await call('GET', '/api/auth/me', { cookie: `connect.sid=devenrol:${enrollmentToken}` })).status,
    ).toBe(401);
    expect(await deviceLogin({ challenge: enrollmentToken, code: '123456' })).toMatchObject({
      status: 400,
      body: { error: 'No pending authentication' },
    });
    // Nor does a sign-in challenge open the enrollment.
    const secret = newTotpSecret();
    await user('bob', { totp_enabled: true, totp_secret: encryptTotpSecret(secret, TEST_ENCRYPTION_KEY) });
    const { challenge } = (await deviceLogin({ username: 'bob', password: PASSWORD, ...DEVICE })).body;
    expect(await setupCall({ enrollmentToken: challenge })).toMatchObject({
      status: 400,
      body: { error: 'No pending enrollment' },
    });
    for (const bad of [undefined, 'x', 'A'.repeat(43)]) {
      expect((await setupCall({ enrollmentToken: bad })).status).toBe(400);
      expect((await enableCall({ enrollmentToken: bad, code: '123456' })).status).toBe(400);
    }
    // A device already signed in cannot use the enrollment steps.
    await user('carl');
    await t.pool.query("UPDATE system_settings SET value = 'off' WHERE key = 'mfa_enforcement'");
    const token = await signIn('carl');
    expect(await setupCall({ enrollmentToken }, { token })).toMatchObject({
      status: 400,
      body: { code: 'bearer_not_allowed' },
    });
    expect(await enableCall({ enrollmentToken, code: '123456' }, { token })).toMatchObject({
      status: 400,
      body: { code: 'bearer_not_allowed' },
    });
  });

  it('expires after 10 minutes', async () => {
    const { enrollmentToken } = await enrolling();
    const { secret } = (await setupCall({ enrollmentToken })).body;
    const later = Date.now() + 10 * 60 * 1000 + 1000;
    (deps.auth as { now: () => number }).now = () => later;
    expect(await enableCall({ enrollmentToken, code: await codeOf(secret, later) })).toMatchObject({
      status: 400,
      body: { error: 'Session expired. Please log in again.' },
    });
    expect(await count('sessions')).toBe(0);
    expect((await t.pool.query('SELECT totp_enabled FROM users')).rows[0].totp_enabled).toBe(false);
  });

  it('a password changed since the first step enrolls nothing', async () => {
    const { id, enrollmentToken } = await enrolling();
    const { secret } = (await setupCall({ enrollmentToken })).body;
    await bumpSessionEpoch(t.db, id);
    expect(await enableCall({ enrollmentToken, code: await codeOf(secret) })).toMatchObject({
      status: 400,
      body: { error: 'Session expired. Please log in again.' },
    });
    expect((await t.pool.query('SELECT totp_enabled, totp_secret FROM users')).rows[0]).toEqual({
      totp_enabled: false,
      totp_secret: null,
    });
    expect(await count('device_tokens')).toBe(0);
  });

  it('never replaces an authenticator turned on meanwhile', async () => {
    const { id, enrollmentToken } = await enrolling();
    const { secret } = (await setupCall({ enrollmentToken })).body;
    const theirs = encryptTotpSecret(newTotpSecret(), TEST_ENCRYPTION_KEY);
    await t.pool.query('UPDATE users SET totp_enabled = true, totp_secret = $1 WHERE id = $2', [theirs, id]);
    expect((await enableCall({ enrollmentToken, code: await codeOf(secret) })).status).toBe(400);
    expect((await t.pool.query('SELECT totp_secret FROM users')).rows[0].totp_secret).toBe(theirs);
    expect(await count('device_tokens')).toBe(0);
  });

  it('shares the second factor budget: the sixth try is 429 and ends the token', async () => {
    const { enrollmentToken } = await enrolling();
    const { secret } = (await setupCall({ enrollmentToken })).body;
    for (let i = 0; i < 5; i++) {
      expect((await enableCall({ enrollmentToken, code: '000000' })).status).toBe(400);
    }
    expect((await enableCall({ enrollmentToken, code: await codeOf(secret) })).status).toBe(429);
    expect(await count('sessions')).toBe(0);
    expect((await t.pool.query('SELECT totp_enabled FROM users')).rows[0].totp_enabled).toBe(false);
  });

  it('with too many devices nothing is turned on (the codes would be lost)', async () => {
    const { id, enrollmentToken } = await enrolling();
    await t.pool.query(
      `INSERT INTO device_tokens (user_id, token_hash, name, platform)
       SELECT $1, md5(g::text), 'old', 'ios' FROM generate_series(1, 50) g`,
      [id],
    );
    const { secret } = (await setupCall({ enrollmentToken })).body;
    expect(await enableCall({ enrollmentToken, code: await codeOf(secret) })).toMatchObject({
      status: 409,
      body: { code: 'too_many_devices' },
    });
    expect((await t.pool.query('SELECT totp_enabled FROM users')).rows[0].totp_enabled).toBe(false);
    expect(await count('totp_recovery_codes')).toBe(0);
  });
});

describe('Authorization: Bearer', () => {
  it('an unknown, malformed or revoked token answers 401 invalid_token on every path', async () => {
    await user('ann');
    const token = await signIn();
    for (const bad of [`plmd_${'A'.repeat(43)}`, 'plmd_short', 'plmd_x y']) {
      const r = await call('GET', '/api/auth/me', { headers: { Authorization: `Bearer ${bad}` } });
      expect(r).toMatchObject({ status: 401, body: { code: 'invalid_token' } });
      expect(r.res.headers.get('www-authenticate')).toContain('invalid_token');
    }
    const health = await call('GET', '/api/health', { token: `plmd_${'A'.repeat(43)}` });
    expect(health.status).toBe(401);
    // Another bearer value is not ours: /api/health reads it as its monitoring token.
    expect((await call('GET', '/api/health', { token: 'monitoring-token' })).status).toBe(200);
    await t.pool.query('UPDATE device_tokens SET revoked_at = NOW()');
    expect((await call('GET', '/api/auth/me', { token })).body.code).toBe('invalid_token');
  });

  it('a token idle for more than 90 days no longer signs in', async () => {
    await user('ann');
    const token = await signIn();
    await t.pool.query("UPDATE device_tokens SET last_used_at = NOW() - interval '91 days'");
    expect((await call('GET', '/api/auth/me', { token })).status).toBe(401);
  });

  it('a bumped epoch (password reset, admin revocation) revokes every device', async () => {
    const id = await user('ann');
    const token = await signIn();
    await bumpSessionEpoch(t.db, id);
    expect((await call('GET', '/api/auth/me', { token })).status).toBe(401);
    expect(
      (
        await call('GET', '/api/auth/devices', {
          cookie: await loginCookie(deps, { userId: id, sessionEpoch: 1 }),
        })
      ).body,
    ).toEqual({
      devices: [],
    });
  });

  it('admin.revokeUserSessions ends the devices of the user', async () => {
    const admin = await user('root', { is_admin: true });
    const ann = await user('ann');
    const token = await signIn();
    const cookie = await loginCookie(deps, {
      userId: admin,
      isAdmin: true,
      backupConfirmation: { userId: admin, until: Date.now() + 60_000 },
    });
    const r = await call('POST', `/api/admin/users/${ann}/sessions/revoke`, { cookie, headers: XRW });
    expect(r.status).toBe(200);
    expect((await call('GET', '/api/auth/me', { token })).status).toBe(401);
  });

  it('a session cookie and a bearer token together are refused, whatever the token', async () => {
    const id = await user('ann');
    const token = await signIn();
    const cookie = await loginCookie(deps, { userId: id });
    const r = await call('GET', '/api/auth/me', { token, cookie });
    expect(r).toMatchObject({ status: 400, body: { code: 'ambiguous_credentials' } });
    // Other cookies (the trusted-device one) are no ambiguity.
    expect((await call('GET', '/api/auth/me', { token, cookie: 'mf_td=abc' })).status).toBe(200);
  });

  it('needs no X-Requested-With header, and cannot reach the cookie sign-in routes', async () => {
    await user('ann');
    const token = await signIn();
    const patch = await call('PATCH', '/api/auth/preferences', { token, body: { theme: 'dark' } });
    expect(patch.status).not.toBe(403);
    const login = await call('POST', '/api/auth/login', {
      token,
      body: { username: 'ann', password: PASSWORD },
    });
    expect(login).toMatchObject({ status: 400, body: { code: 'bearer_not_allowed' } });
  });

  it('auth.logout with the token revokes it', async () => {
    await user('ann');
    const token = await signIn();
    const out = await call('POST', '/api/auth/logout', { token });
    expect(out.status).toBe(200);
    expect(out.res.headers.getSetCookie()).toEqual([]);
    expect((await call('GET', '/api/auth/me', { token })).status).toBe(401);
    const row = (await t.pool.query('SELECT revoked_at FROM device_tokens')).rows[0];
    expect(row.revoked_at).not.toBeNull();
  });

  it('a password change made with the token keeps this device and ends the others', async () => {
    const id = await user('ann');
    const mine = await signIn('ann', { deviceName: 'Phone', platform: 'ios' });
    const other = await signIn('ann', { deviceName: 'Tablet', platform: 'android' });
    const cookie = await loginCookie(deps, { userId: id });
    const r = await call('POST', '/api/auth/password', {
      token: mine,
      body: { currentPassword: PASSWORD, newPassword: 'another-password-456' },
    });
    expect(r.status).toBe(200);
    expect((await call('GET', '/api/auth/me', { token: mine })).status).toBe(200);
    expect((await call('GET', '/api/auth/me', { token: other })).status).toBe(401);
    expect((await call('GET', '/api/auth/me', { cookie })).status).toBe(401);
  });

  it('a request refused because the epoch moved meanwhile does not revoke the device (its own password change)', async () => {
    const id = await user('ann');
    const token = await signIn();
    // A route of this test: as requireAuth would, it finds the epoch bumped (by a concurrent password change
    // of this very device) and destroys the session.
    const race = {
      id: 'test.race',
      method: 'POST',
      path: '/api/test/race',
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
    const res = await raced.request('/api/test/race', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
    expect((await t.pool.query('SELECT revoked_at FROM device_tokens')).rows[0].revoked_at).toBeNull();
    // The password change then moves the device to the new epoch: it signs in again.
    await t.pool.query('UPDATE device_tokens SET epoch = 1');
    expect((await call('GET', '/api/auth/me', { token })).status).toBe(200);
  });

  it('the screen lock is refused to a device', async () => {
    await user('ann');
    const token = await signIn();
    expect(await call('POST', '/api/auth/lock', { token })).toMatchObject({
      status: 403,
      body: { code: 'device_session' },
    });
  });
});

describe('auth.listDevices and auth.revokeDevice', () => {
  it('lists the active devices, the current one first and marked', async () => {
    const id = await user('ann');
    const a = await signIn('ann', { deviceName: 'Phone', platform: 'ios' });
    await signIn('ann', { deviceName: 'Tablet', platform: 'android' });
    const viaToken = await call('GET', '/api/auth/devices', { token: a });
    expect(viaToken.body.devices.map((d: { name: string; current: boolean }) => [d.name, d.current])).toEqual(
      [
        ['Phone', true],
        ['Tablet', false],
      ],
    );
    const cookie = await loginCookie(deps, { userId: id });
    const viaCookie = await call('GET', '/api/auth/devices', { cookie });
    expect(viaCookie.body.devices.every((d: { current: boolean }) => !d.current)).toBe(true);
    expect(viaCookie.body.devices).toHaveLength(2);
  });

  it("revokes one's own device; another user's id or a malformed one is not found (INV-24)", async () => {
    const ann = await user('ann');
    const bob = await user('bob');
    const annToken = await signIn('ann');
    await signIn('bob');
    const bobDevice = (await t.pool.query('SELECT id FROM device_tokens WHERE user_id = $1', [bob])).rows[0]
      .id;
    const annDevice = (await t.pool.query('SELECT id FROM device_tokens WHERE user_id = $1', [ann])).rows[0]
      .id;
    const cookie = await loginCookie(deps, { userId: ann });
    const foreign = await call('DELETE', `/api/auth/devices/${bobDevice}`, { cookie, headers: XRW });
    expect(foreign).toMatchObject({ status: 404, body: { error: 'Device not found' } });
    expect((await call('DELETE', '/api/auth/devices/nope', { cookie, headers: XRW })).status).toBe(404);
    const own = await call('DELETE', `/api/auth/devices/${annDevice}`, { cookie, headers: XRW });
    expect(own).toMatchObject({ status: 200, body: { ok: true } });
    expect((await call('GET', '/api/auth/me', { token: annToken })).status).toBe(401);
    expect((await call('DELETE', `/api/auth/devices/${annDevice}`, { cookie, headers: XRW })).status).toBe(
      404,
    );
    await backgroundIdle();
    expect(await events()).toContain('device_revoked:true');
  });

  it('auth.revokeOtherSessions also ends the other devices, not the one asking', async () => {
    await user('ann');
    const mine = await signIn('ann', { deviceName: 'Phone', platform: 'ios' });
    const other = await signIn('ann', { deviceName: 'Tablet', platform: 'android' });
    const r = await call('POST', '/api/auth/sessions/revoke-others', { token: mine });
    expect(r.body).toEqual({ ok: true, revoked: 1 });
    expect((await call('GET', '/api/auth/me', { token: mine })).status).toBe(200);
    expect((await call('GET', '/api/auth/me', { token: other })).status).toBe(401);
  });
});

describe('pruneDeviceTokens', () => {
  it('deletes the rows revoked or idle for more than 90 days, keeps the rest', async () => {
    await user('ann');
    for (let i = 0; i < 4; i++) await signIn();
    const ids = (await t.pool.query('SELECT id FROM device_tokens ORDER BY created_at, id')).rows.map(
      (r) => r.id,
    );
    await t.pool.query("UPDATE device_tokens SET revoked_at = NOW() - interval '91 days' WHERE id = $1", [
      ids[0],
    ]);
    await t.pool.query("UPDATE device_tokens SET revoked_at = NOW() - interval '1 day' WHERE id = $1", [
      ids[1],
    ]);
    await t.pool.query("UPDATE device_tokens SET last_used_at = NOW() - interval '91 days' WHERE id = $1", [
      ids[2],
    ]);
    expect(await pruneDeviceTokens(t.db)).toBe(2);
    const left = (await t.pool.query('SELECT id FROM device_tokens')).rows.map((r) => r.id).sort();
    expect(left).toEqual([ids[1], ids[3]].sort());
  });
});

describe('/ws with a device token', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const ws of deps.hub.wss.clients) ws.terminate();
    for (const s of servers.splice(0)) {
      s.closeAllConnections();
      await new Promise((r) => s.close(r));
    }
  });

  async function start(): Promise<string> {
    const server = createServer((_req, res) => res.end());
    servers.push(server);
    deps.hub.attach(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  }

  function open(url: string, opts: { headers?: Record<string, string>; protocols?: string[] } = {}) {
    const ws = new WebSocket(url, opts.protocols ?? [], { headers: opts.headers });
    const frames: unknown[] = [];
    ws.on('message', (d) => frames.push(JSON.parse(d.toString())));
    ws.on('error', () => {});
    const closed = new Promise<{ code: number; reason: string }>((r) =>
      ws.on('close', (code, reason) => r({ code, reason: reason.toString() })),
    );
    const opened = new Promise<string>((r) => ws.on('open', () => r(ws.protocol)));
    return { ws, frames, closed, opened };
  }

  async function until(check: () => boolean, ms = 2000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  it('connects with Authorization: Bearer, and refuses a token carried in a subprotocol', async () => {
    const id = await user('ann');
    const token = await signIn();
    const url = await start();
    const viaHeader = open(url, { headers: { Authorization: `Bearer ${token}` } });
    await until(() => viaHeader.frames.length > 0);
    expect(viaHeader.frames[0]).toEqual({ type: 'connected' });
    // proxies log Sec-WebSocket-Protocol: the token is never read from it, not even next to a cookie
    const viaProtocol = open(url, { protocols: ['plimail.bearer', `plimail.token.${token}`] });
    expect(await viaProtocol.closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    const cookie = await loginCookie(deps, { userId: id });
    // no subprotocol is echoed back, so the client may drop the handshake itself (1006); either way, no socket
    const withCookie = open(url, { protocols: [`plimail.token.${token}`], headers: { Cookie: cookie } });
    expect([1006, 1008]).toContain((await withCookie.closed).code);
    expect(withCookie.frames).toEqual([]);
  });

  it('refuses a bad token, and a token sent with a session cookie', async () => {
    const id = await user('ann');
    const token = await signIn();
    const url = await start();
    const bad = open(url, { headers: { Authorization: `Bearer plmd_${'A'.repeat(43)}` } });
    expect(await bad.closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    const cookie = await loginCookie(deps, { userId: id });
    const both = open(url, { headers: { Authorization: `Bearer ${token}`, Cookie: cookie } });
    expect(await both.closed).toEqual({ code: 1008, reason: 'Unauthorized' });
  });

  it('revoking the device closes its socket, and the re-check closes it after an epoch bump', async () => {
    const id = await user('ann');
    const token = await signIn();
    const url = await start();
    const o = open(url, { headers: { Authorization: `Bearer ${token}` } });
    await until(() => o.frames.length > 0);
    const deviceId = (await t.pool.query('SELECT id FROM device_tokens')).rows[0].id;
    const cookie = await loginCookie(deps, { userId: id });
    await call('DELETE', `/api/auth/devices/${deviceId}`, { cookie, headers: XRW });
    expect(await o.closed).toEqual({ code: 1008, reason: 'Unauthorized' });

    const token2 = await signIn();
    const o2 = open(url, { headers: { Authorization: `Bearer ${token2}` } });
    await until(() => o2.frames.length > 0);
    await bumpSessionEpoch(t.db, id);
    await deps.hub.recheck();
    expect(await o2.closed).toEqual({ code: 1008, reason: 'Unauthorized' });
  });
});
