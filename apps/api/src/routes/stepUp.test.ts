// « Confirm it is you » on a real schema: a session alone, however recent, reaches no route that would give it a way
// to pass the confirmation (specs/api/admin.md#adminbackupreauth). Password, code and passkey each give it, for five
// minutes. The WebAuthn signature check is the library's: it is mocked here, as in authFlows.test.ts.
import { randomUUID } from 'node:crypto';
import { createLogger, decrypt, encrypt } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { serializeBundleCookie } from '../session.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestAuthServices,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyAuthenticationResponse: vi.fn(),
}));
const verifyAuth = vi.mocked((await import('@simplewebauthn/server')).verifyAuthenticationResponse);

const PASSWORD = 'the-real-password-1';
const SECRET = 'JBSWY3DPEHPK3PXP';
const OTHER = 'another-password-1';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let clock = 0;
let hash = '';

beforeAll(async () => {
  t = await createTestDb();
  hash = await hashPassword(PASSWORD, 4);
});
afterAll(() => t.close());
afterEach(() => backgroundIdle());
beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions, instance_keys CASCADE`.execute(t.db);
  clock = Date.now();
  deps = createTestDeps({ appUrl: 'https://mail.example.com', encryptionKey: TEST_ENCRYPTION_KEY }, t.db);
  Object.assign(deps, {
    sessions: new PgSessionStore(t.db),
    users: new PgUserDirectory(t.db, createLogger({ logLevel: 'silent' })),
    auth: createTestAuthServices(() => clock),
    backup: { kdfLogN: 10 },
  });
  Object.assign(deps.mailAccounts, { resolveHost: async () => ['93.184.216.34'] });
  ({ app } = createTestApp(deps));
  verifyAuth.mockReset();
});

async function user(username: string, opts: { admin?: boolean; totp?: boolean } = {}) {
  const id = randomUUID();
  await t.db
    .insertInto('users')
    .values({
      id,
      username,
      is_admin: opts.admin === true,
      password_hash: hash,
      totp_enabled: opts.totp === true,
      totp_secret: opts.totp ? encrypt(SECRET, TEST_ENCRYPTION_KEY) : null,
    })
    .execute();
  return id;
}

/** An open browser session of `id`. `recent`: signed in a moment ago. */
async function open(
  id: string,
  username: string,
  admin: boolean,
  recent = true,
  sessionEpoch = 0,
  sessionId: string = randomUUID(),
) {
  let cookie = await loginCookie(
    deps,
    { userId: id, username, isAdmin: admin, sessionEpoch, ...(recent && { reauthAt: clock }) },
    sessionId,
  );
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json', cookie },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const c of res.headers.getSetCookie())
      if (c.startsWith('connect.sid=')) cookie = c.split(';')[0] as string;
    // biome-ignore lint/suspicious/noExplicitAny: read loosely
    return { status: res.status, body: (await res.json()) as any };
  };
}
type Call = Awaited<ReturnType<typeof open>>;

const row = (id: string) =>
  t.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const code = (secret: string) => generate({ secret, epoch: Math.floor(clock / 1000) });
const REAUTH = { status: 403, body: { code: 'reauth_required' } };

async function passkeyConfirm(call: Call, credential: string) {
  const options = await call('POST', '/api/passkeys/confirm/options');
  verifyAuth.mockResolvedValue({
    verified: true,
    authenticationInfo: { newCounter: 0, credentialBackedUp: false },
  } as never);
  const done = await call('POST', '/api/passkeys/confirm/verify', {
    response: { id: credential, response: {} },
  });
  return { options, done };
}
/** Added long ago, unless `recent`. */
const addPasskey = (userId: string, credential: string, recent = false) =>
  t.pool.query(
    `INSERT INTO passkeys (user_id, credential_id, public_key, counter, name, created_at)
     VALUES ($1, $2, '\\x0102', 0, 'Key', now() - $3::interval)`,
    [userId, credential, recent ? '1 minute' : '1 day'],
  );

describe('the routes that lead to a confirmation', () => {
  /** Each with what it answers once confirmed. */
  const routes = (self: string, other: string): [string, string, string, unknown][] => [
    ['one’s own password', 'POST', `/api/admin/users/${self}/password`, { password: OTHER }],
    ['another password', 'POST', `/api/admin/users/${other}/password`, { password: OTHER }],
    ['a new administrator', 'POST', '/api/admin/users', { username: 'x', password: OTHER, isAdmin: true }],
    ['a promotion', 'PATCH', `/api/admin/users/${other}`, { isAdmin: true }],
    ['a recovery address', 'PATCH', `/api/admin/users/${self}`, { recoveryEmail: 'new@example.com' }],
    ['another’s authenticator', 'POST', `/api/admin/users/${other}/totp/disable`, undefined],
    [
      'the system mail server',
      'POST',
      '/api/admin/system-email',
      { host: 'smtp.example.com', user: 'u', pass: 'p' },
    ],
  ];

  it('each refuse a session alone, even a recent one, and pass once confirmed', async () => {
    const self = await user('root', { admin: true });
    const other = await user('other', { totp: true });
    const call = await open(self, 'root', true);
    for (const [what, method, path, body] of routes(self, other))
      expect(await call(method, path, body), what).toMatchObject(REAUTH);
    expect(await row(self)).toMatchObject({ password_hash: hash, recovery_email: null });
    expect(await row(other)).toMatchObject({ password_hash: hash, is_admin: false, totp_enabled: true });
    expect(await t.db.selectFrom('users').select('id').execute()).toHaveLength(2);

    expect((await call('POST', '/api/admin/backup/confirm', { password: PASSWORD })).status).toBe(200);
    for (const [what, method, path, body] of routes(self, other))
      expect((await call(method, path, body)).status, what).toBe(200);
  });

  it('let an administrator without a password, after a restore without secrets, set their first one', async () => {
    const self = await user('root', { admin: true });
    const other = await user('other');
    await t.db.updateTable('users').set({ password_hash: null }).execute();
    const call = await open(self, 'root', true, false);
    const set = (id: string) => call('POST', `/api/admin/users/${id}/password`, { password: OTHER });
    expect(await set(other)).toMatchObject(REAUTH);
    expect((await set(self)).status).toBe(200);
    expect(await set(self)).toMatchObject(REAUTH);
  });

  it('what cannot be taken back, or lowers the guard for everyone, asks too', async () => {
    const self = await user('root', { admin: true });
    const other = await user('other');
    const call = await open(self, 'root', true);
    const now = async () =>
      (await t.pool.query('SELECT key, value FROM system_settings ORDER BY key')).rows as unknown[];
    const before = await now();
    const settings = {
      registration_open: true,
      api_tokens_enabled: true,
      internal_auth_disabled: false,
      auth_max_attempts: 100,
      auth_window_minutes: 1,
      allow_private_hosts: true,
      allow_insecure_tls: true,
      allow_nonstandard_ports: true,
      mfa_enforcement: 'off',
      mfa_device_trust: 'permanent',
    };
    const asked: [string, string, unknown][] = [
      ...Object.entries(settings).map(
        // Beside a key that asks nothing: neither is saved.
        ([key, value]) =>
          ['PATCH', '/api/admin/settings', { [key]: value, custom_css: 'a{}' }] as [string, string, unknown],
      ),
      ['DELETE', '/api/admin/system-email', undefined],
      ['POST', `/api/admin/users/${other}/sessions/revoke`, undefined],
      ['DELETE', `/api/admin/users/${other}`, undefined],
    ];
    for (const [method, path, body] of asked)
      expect(await call(method, path, body), JSON.stringify([path, body])).toMatchObject(REAUTH);
    expect(await now()).toEqual(before);
    expect(await row(other)).toBeTruthy();
    expect((await call('PATCH', '/api/admin/settings', { custom_css: 'b{}' })).status).toBe(200);

    await call('POST', '/api/admin/backup/confirm', { password: PASSWORD });
    for (const [method, path, body] of asked)
      expect((await call(method, path, body)).status, JSON.stringify([path, body])).toBe(200);
    expect(await t.db.selectFrom('users').select('id').execute()).toEqual([{ id: self }]);
  });

  it('leave the everyday ones as they were', async () => {
    const self = await user('root', { admin: true });
    const other = await user('other');
    const call = await open(self, 'root', true, false);
    expect((await call('PATCH', `/api/admin/users/${other}`, { username: 'renamed' })).status).toBe(200);
    expect((await call('PATCH', `/api/admin/users/${other}`, { aiEnabled: false })).status).toBe(200);
    expect((await call('POST', '/api/admin/users', { username: 'new', password: OTHER })).status).toBe(200);
  });

  it('ask again after five minutes, and after the screen lock', async () => {
    const self = await user('root', { admin: true });
    const call = await open(self, 'root', true);
    const set = () => call('PATCH', `/api/admin/users/${self}`, { recoveryEmail: null });
    await call('POST', '/api/admin/backup/confirm', { password: PASSWORD });
    expect((await set()).status).toBe(200);
    clock += 5 * 60_000;
    expect(await set()).toMatchObject(REAUTH);

    await t.db
      .updateTable('users')
      .set({ lock_pin_hash: await hashPassword('1234', 4) })
      .execute();
    await call('POST', '/api/admin/backup/confirm', { password: PASSWORD });
    await call('POST', '/api/auth/lock');
    expect((await call('POST', '/api/auth/unlock', { pin: '1234' })).status).toBe(200);
    expect(await set()).toMatchObject(REAUTH);
  });
});

it('a confirmation still being checked when the screen is locked does not outlive the lock', async () => {
  const id = await user('root', { admin: true });
  await t.db
    .updateTable('users')
    .set({ lock_pin_hash: await hashPassword('1234', 4) })
    .execute();
  const sessionId = randomUUID();
  const data = { userId: id, username: 'root', isAdmin: true, sessionEpoch: 0 };
  const call = await open(id, 'root', true, true, 0, sessionId);
  const sessions = deps.sessions;
  const late = {
    ...data,
    reauthAt: clock,
    backupConfirmation: { userId: id, until: clock + 5 * 60_000, gen: 0 },
  };
  const save = () => sessions.update(sessionId, late, new Date(clock + 60 * 60_000));
  const asked = async () => {
    expect(await call('DELETE', '/api/admin/system-email')).toMatchObject(REAUTH);
    expect((await call('POST', '/api/auth/lock-pin', { pin: '9999' })).status).toBe(403);
  };
  // Saved between the lock and the PIN.
  await call('POST', '/api/auth/lock');
  await save();
  expect((await call('POST', '/api/auth/unlock', { pin: '1234' })).status).toBe(200);
  await asked();
  // Saved after the PIN.
  await save();
  expect(await call('DELETE', '/api/admin/system-email')).toMatchObject(REAUTH);
  // One given after the PIN counts.
  await call('POST', '/api/admin/backup/confirm', { password: PASSWORD });
  expect((await call('DELETE', '/api/admin/system-email')).status).toBe(200);
});

it('locking a browser also ends the confirmation of the other sessions it holds', async () => {
  const id = await user('root', { admin: true });
  const other = randomUUID();
  await deps.sessions.create(
    other,
    {
      userId: id,
      sessionEpoch: 0,
      reauthAt: clock,
      backupConfirmation: { userId: id, until: clock + 60_000 },
    },
    new Date(clock + 60 * 60_000),
  );
  const cookie = await loginCookie(deps, { userId: id, isAdmin: true, sessionEpoch: 0 }, randomUUID());
  const bundle = serializeBundleCookie([other], deps.config.sessionSecret, false, clock).split(';')[0];
  const res = await app.request('/api/auth/lock', {
    method: 'POST',
    headers: { 'X-Requested-With': 'Plimail', cookie: `${cookie}; ${bundle}` },
  });
  expect(res.status).toBe(200);
  const data = (await deps.sessions.get(other))?.data;
  expect(data).toMatchObject({ userId: id, locked: true });
  expect(data).not.toHaveProperty('reauthAt');
  expect(data).not.toHaveProperty('backupConfirmation');
});

describe('the authenticator', () => {
  for (const admin of [false, true]) {
    it(`is not replaced while one is on (admin: ${admin})`, async () => {
      const id = await user('alice', { admin, totp: true });
      const call = await open(id, 'alice', admin);
      expect(await call('GET', '/api/totp/setup')).toMatchObject({ status: 409, body: { code: 'totp_on' } });
      expect(decrypt((await row(id)).totp_secret as string, TEST_ENCRYPTION_KEY)).toBe(SECRET);
    });

    it(`is not turned on by a session alone (admin: ${admin})`, async () => {
      const id = await user('alice', { admin });
      const call = await open(id, 'alice', admin);
      const { secret } = (await call('GET', '/api/totp/setup')).body;
      const enable = async (extra: object = {}) =>
        call('POST', '/api/totp/enable', { code: await code(secret), ...extra });
      expect(await enable()).toMatchObject(REAUTH);
      expect(await enable({ password: 'wrong' })).toMatchObject({ status: 403 });
      expect((await row(id)).totp_enabled).toBe(false);
      const on = await enable({ password: PASSWORD });
      expect(on).toMatchObject({ status: 200 });
      expect(on.body.recoveryCodes).toHaveLength(10);
    });
  }

  it('turned on elsewhere during the setup stays', async () => {
    const id = await user('alice');
    const call = await open(id, 'alice', false);
    const { secret } = (await call('GET', '/api/totp/setup')).body;
    const theirs = encrypt(SECRET, TEST_ENCRYPTION_KEY);
    await t.db.updateTable('users').set({ totp_enabled: true, totp_secret: theirs }).execute();
    const late = await call('POST', '/api/totp/enable', { code: await code(secret), password: PASSWORD });
    expect(late).toMatchObject({ status: 409, body: { code: 'totp_on' } });
    expect((await row(id)).totp_secret).toBe(theirs);
  });
});

it('the recovery address is not changed by a recent sign-in alone', async () => {
  const id = await user('alice');
  const call = await open(id, 'alice', false);
  const patch = (body: object) => call('PATCH', '/api/auth/profile/recovery-email', body);
  expect(await patch({ email: 'new@example.com' })).toMatchObject(REAUTH);
  expect((await patch({ email: 'new@example.com', currentPassword: PASSWORD })).status).toBe(200);
});

it('the stored SMTP password stays with the server, the user and the encryption it was typed for', async () => {
  const id = await user('root', { admin: true });
  const call = await open(id, 'root', true);
  await call('POST', '/api/admin/backup/confirm', { password: PASSWORD });
  const mail = { host: 'smtp.example.com', port: 587, tls: 'STARTTLS', user: 'system@example.com' };
  const save = (body: object) => call('POST', '/api/admin/system-email', { ...mail, ...body });
  const stored = async () =>
    JSON.parse(
      (
        await t.db
          .selectFrom('system_settings')
          .select('value')
          .where('key', '=', 'system_email_config')
          .executeTakeFirstOrThrow()
      ).value,
    );
  expect((await save({ pass: 'smtp-secret' })).status).toBe(200);
  const before = await stored();
  for (const change of [{ host: 'smtp.elsewhere.example' }, { port: 2525 }, { user: 'x' }, { tls: 'none' }])
    for (const pass of ['', '••••••••'])
      expect(await save({ ...change, pass })).toMatchObject({
        status: 400,
        body: { code: 'password_required' },
      });
  expect(await stored()).toEqual(before);
  // The name shown to readers is not where the password goes.
  expect((await save({ host: 'SMTP.example.com', port: '587', fromName: 'Our mail' })).status).toBe(200);
  expect(await stored()).toMatchObject({ pass: before.pass, fromName: 'Our mail' });
  expect((await save({ host: 'smtp.elsewhere.example', pass: 'its-own' })).status).toBe(200);
  // An encryption an older version stored, which the form neither shows nor sends, is no change of server.
  for (const tls of ['SSL', 'none']) {
    expect((await save({ tls, pass: 'its-own' })).status).toBe(200);
    expect((await save({ tls: undefined, fromName: 'Another name' })).status).toBe(200);
    expect(await stored()).toMatchObject({ tls, fromName: 'Another name' });
  }
});

describe('a passkey', () => {
  it('confirms an administrator who lost their authenticator', async () => {
    const id = await user('root', { admin: true, totp: true });
    await addPasskey(id, 'mine');
    const call = await open(id, 'root', true, false);
    const { options, done } = await passkeyConfirm(call, 'mine');
    expect(options.body.options).toMatchObject({
      userVerification: 'required',
      allowCredentials: [{ id: 'mine' }],
    });
    expect(done.status).toBe(200);
    expect(verifyAuth.mock.calls[0]?.[0]).toMatchObject({ requireUserVerification: true });
    expect((await call('GET', '/api/admin/backup/check')).status).toBe(200);
  });

  it('turns on two-factor without the password, for anyone', async () => {
    const id = await user('alice');
    await addPasskey(id, 'mine');
    const call = await open(id, 'alice', false, false);
    const { secret } = (await call('GET', '/api/totp/setup')).body;
    expect((await passkeyConfirm(call, 'mine')).done.status).toBe(200);
    expect((await call('POST', '/api/totp/enable', { code: await code(secret) })).status).toBe(200);
  });

  it('confirms nothing when it is someone else’s, refused, or its challenge was used', async () => {
    const id = await user('root', { admin: true });
    const other = await user('other');
    const call = await open(id, 'root', true);
    expect(await call('POST', '/api/passkeys/confirm/options')).toMatchObject({
      status: 409,
      body: { code: 'noPasskey' },
    });
    await addPasskey(id, 'mine');
    await addPasskey(other, 'theirs');
    expect((await passkeyConfirm(call, 'theirs')).done).toMatchObject({
      status: 400,
      body: { code: 'rejected' },
    });
    expect(verifyAuth).not.toHaveBeenCalled();
    const verify = () =>
      call('POST', '/api/passkeys/confirm/verify', { response: { id: 'mine', response: {} } });
    expect(await verify()).toMatchObject({ status: 400, body: { code: 'challenge' } });
    await call('POST', '/api/passkeys/confirm/options');
    verifyAuth.mockResolvedValue({ verified: false } as never);
    expect(await verify()).toMatchObject({ status: 400, body: { code: 'rejected' } });
    // A sign-in challenge is not one for a confirmation.
    await call('POST', '/api/passkeys/login/options');
    expect(await verify()).toMatchObject({ status: 400, body: { code: 'challenge' } });
    expect(await call('GET', '/api/admin/backup/check')).toMatchObject(REAUTH);
  });
});

describe('a means that has just been set confirms nothing for an hour', () => {
  const HOUR = 60 * 60_000;
  const TOO_NEW = { status: 400, body: { code: 'means_too_new' } };
  const confirm = (call: Call, body: object) => call('POST', '/api/admin/backup/confirm', body);
  // A means is dated by the database, in real time, while `clock` stands still since `beforeEach`: the hour is
  // counted from the present, or a slow machine leaves the means too new.
  const pastTheHour = () => {
    clock = Date.now() + HOUR + 1000;
  };

  it('a password: the older code or passkey does', async () => {
    const id = await user('root', { admin: true });
    const call = await open(id, 'root', true);
    const changed = await call('POST', '/api/auth/password', {
      currentPassword: PASSWORD,
      newPassword: OTHER,
    });
    expect(changed.status).toBe(200);
    expect(await confirm(call, { password: OTHER })).toMatchObject(TOO_NEW);
    expect((await call('GET', '/api/admin/backup/reauth')).body).toMatchObject({
      reauth: 'password',
      confirmedUntil: null,
      newUntil: expect.any(String),
    });
    await addPasskey(id, 'mine');
    expect((await passkeyConfirm(call, 'mine')).done.status).toBe(200);
    pastTheHour();
    expect((await confirm(call, { password: OTHER })).status).toBe(200);
  });

  it('a password that somebody else ended the sign-ins of stays the old one', async () => {
    const id = await user('root', { admin: true });
    const other = await user('ann', { admin: true, totp: true });
    const call = await open(id, 'root', true);
    await confirm(call, { password: PASSWORD });
    expect((await call('POST', `/api/admin/users/${other}/totp/disable`)).status).toBe(200);
    expect((await call('POST', `/api/admin/users/${other}/sessions/revoke`)).status).toBe(200);
    const ann = await open(other, 'ann', true, false, 2);
    expect((await confirm(ann, { password: PASSWORD })).status).toBe(200);

    // One that somebody else set is new.
    expect((await call('POST', `/api/admin/users/${other}/password`, { password: OTHER })).status).toBe(200);
    const again = await open(other, 'ann', true, false, 3);
    expect(await confirm(again, { password: OTHER })).toMatchObject(TOO_NEW);
  });

  it('an authenticator, in any session: the older password does', async () => {
    const id = await user('root', { admin: true });
    const call = await open(id, 'root', true);
    const { secret } = (await call('GET', '/api/totp/setup')).body;
    await call('POST', '/api/totp/enable', { code: await code(secret), password: PASSWORD });
    clock += 30_000;
    const other = await open(id, 'root', true);
    for (const c of [call, other])
      expect((await confirm(c, { totpCode: await code(secret) })).body).toMatchObject({ reauth: 'password' });
    expect(await call('GET', '/api/admin/backup/check')).toMatchObject(REAUTH);
    expect((await confirm(call, { password: PASSWORD })).status).toBe(200);
    pastTheHour();
    expect((await confirm(other, { password: PASSWORD })).status).toBe(400);
    expect((await confirm(other, { totpCode: await code(secret) })).status).toBe(200);
  });

  it('both: nothing does, not even an API token', async () => {
    const id = await user('root', { admin: true });
    await t.db
      .insertInto('system_settings')
      .values({ key: 'api_tokens_enabled', value: 'true' })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: 'true' }))
      .execute();
    const call = await open(id, 'root', true);
    await call('POST', '/api/auth/password', { currentPassword: PASSWORD, newPassword: OTHER });
    const { secret } = (await call('GET', '/api/totp/setup')).body;
    await call('POST', '/api/totp/enable', { code: await code(secret), password: OTHER });
    clock += 30_000;
    const totpCode = await code(secret);
    expect(await confirm(call, { totpCode, password: OTHER })).toMatchObject(TOO_NEW);
    const token = { name: 'x', scopes: ['mail:read'], expiresInDays: 30, totpCode };
    expect(await call('POST', '/api/api-tokens', token)).toMatchObject({
      status: 403,
      body: { code: 'means_too_new' },
    });
    pastTheHour();
    expect((await confirm(call, { totpCode: await code(secret) })).status).toBe(200);
  });

  it('a passkey', async () => {
    const id = await user('root', { admin: true });
    await addPasskey(id, 'new', true);
    const call = await open(id, 'root', true);
    expect(await call('POST', '/api/passkeys/confirm/options')).toMatchObject({
      status: 409,
      body: { code: 'means_too_new' },
    });
    // Beside an older one, it is neither offered nor taken.
    await addPasskey(id, 'old');
    const { options, done } = await passkeyConfirm(call, 'new');
    expect(options.body.options.allowCredentials.map((p: { id: string }) => p.id)).toEqual(['old']);
    expect(done).toMatchObject(TOO_NEW);
    expect(await call('GET', '/api/admin/backup/check')).toMatchObject(REAUTH);
  });
});

it('what decides who signs in is in the person’s own security log', async () => {
  const id = await user('alice');
  await t.db.updateTable('users').set({ recovery_email: 'alice@example.com' }).execute();
  const call = await open(id, 'alice', false);
  await call('POST', '/api/auth/lock-pin', { pin: '4815' });
  await call('DELETE', '/api/auth/lock-pin', { currentPin: '4815' });
  const { secret } = (await call('GET', '/api/totp/setup')).body;
  await call('POST', '/api/totp/enable', { code: await code(secret), password: PASSWORD });
  clock += 30_000;
  await call('POST', '/api/totp/disable', { code: await code(secret), password: PASSWORD });
  await call('PATCH', '/api/auth/profile/recovery-email', { email: null, currentPassword: PASSWORD });
  await t.pool.query(
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
     VALUES ($1, encode(sha256('reset'), 'hex'), now() + interval '1 hour')`,
    [id],
  );
  const reset = await call('POST', '/api/auth/reset-password', { token: 'reset', password: OTHER });
  expect(reset.status).toBe(200);
  await backgroundIdle();
  const { rows } = await t.pool.query('SELECT event_type FROM auth_events WHERE user_id = $1', [id]);
  expect(rows.map((r: { event_type: string }) => r.event_type).sort()).toEqual([
    'lock_pin_removed',
    'lock_pin_set',
    'password_reset',
    'recovery_email_removed',
    'totp_disabled',
    'totp_enabled',
  ]);
});

describe('a pending two-factor enrollment', () => {
  const start = async () => {
    await t.db
      .insertInto('system_settings')
      .values({ key: 'mfa_enforcement', value: 'required' })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: 'required' }))
      .execute();
    const id = await user('alice');
    let cookie = '';
    const call = async (path: string, body?: unknown, method = 'POST') => {
      const res = await app.request(path, {
        method,
        headers: { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json', cookie },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      for (const c of res.headers.getSetCookie())
        if (c.startsWith('connect.sid=')) cookie = c.split(';')[0] as string;
      // biome-ignore lint/suspicious/noExplicitAny: read loosely
      return { status: res.status, body: (await res.json()) as any };
    };
    expect((await call('/api/auth/login', { username: 'alice', password: PASSWORD })).body).toMatchObject({
      requiresMFAEnrollment: true,
    });
    const { secret } = (await call('/api/auth/2fa/enrollment/setup', undefined, 'GET')).body;
    return { id, enable: async () => call('/api/auth/2fa/enrollment/enable', { code: await code(secret) }) };
  };

  it('turns on the authenticator', async () => {
    const { id, enable } = await start();
    expect((await enable()).status).toBe(200);
    expect((await row(id)).totp_enabled).toBe(true);
  });

  it('leaves an authenticator turned on meanwhile', async () => {
    const { id, enable } = await start();
    const theirs = encrypt(SECRET, TEST_ENCRYPTION_KEY);
    await t.db.updateTable('users').set({ totp_enabled: true, totp_secret: theirs }).execute();
    expect((await enable()).status).toBe(400);
    expect((await row(id)).totp_secret).toBe(theirs);
  });

  it('ends with a password change', async () => {
    const { id, enable } = await start();
    await sql`INSERT INTO user_session_epochs (user_id, epoch) VALUES (${id}::uuid, 1)`.execute(t.db);
    expect((await enable()).status).toBe(400);
    expect((await row(id)).totp_enabled).toBe(false);
  });
});
