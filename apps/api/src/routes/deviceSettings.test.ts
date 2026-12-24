// The settings the native apps edit, signed in with a device token only (`Authorization: Bearer plmd_...`,
// no cookie, no X-Requested-With): signatures, the notification settings of an account, the lock PIN and the
// auto-lock preference, the preferences, push and the PGP routes that exist. Each answer is checked against the
// contract (`validateResponses`), which is what the generated Swift and Kotlin clients decode.
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { sanitizeSignatureHtml } from '../signatureHtml.ts';
import { PgSignatureStore } from '../signatureStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, type TestDeps, testAccountsDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const PASSWORD = 'password-123';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let token = '';
let userId = '';
let accountId = '';

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());
afterEach(() => backgroundIdle());

beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions, device_tokens CASCADE`.execute(t.db);
  deps = createTestDeps({}, t.db);
  (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, createLogger({ logLevel: 'silent' }));
  deps.mailAccounts = { ...testAccountsDeps(), store: new PgAccountStore(t.db) } as never;
  deps.signatures = new PgSignatureStore(t.db, sanitizeSignatureHtml) as never;
  ({ app } = createTestApp(deps));
  const row = await t.db
    .insertInto('users')
    .values({ username: 'ann', password_hash: await hashPassword(PASSWORD) })
    .returning('id')
    .executeTakeFirstOrThrow();
  userId = row.id;
  const acc = await t.pool.query(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Work', 'ann@example.org') RETURNING id`,
    [userId],
  );
  accountId = acc.rows[0].id;
  token = '';
  const login = await call('POST', '/api/auth/device-login', {
    username: 'ann',
    password: PASSWORD,
    deviceName: 'iPhone',
    platform: 'ios',
  });
  expect(login.status).toBe(200);
  token = login.body.token;
});

// biome-ignore lint/suspicious/noExplicitAny: answers read loosely
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null;
  return { status: res.status, body: json };
}

describe('settings with a device token', () => {
  it('reads and writes the signature library and assigns a signature to the account', async () => {
    expect(await call('GET', '/api/signatures')).toEqual({ status: 200, body: [] });
    const created = await call('POST', '/api/signatures', { name: 'Work', html: '<p>Ann</p>' });
    expect(created.status).toBe(201);
    const id = created.body.id;
    const updated = await call('PUT', `/api/signatures/${id}`, { html: '<p>Ann B.</p>' });
    expect([updated.status, updated.body.html]).toEqual([200, '<p>Ann B.</p>']);
    const assigned = await call('PUT', '/api/signatures/assignment', { accountId, signatureId: id });
    expect(assigned).toMatchObject({ status: 200, body: { accountId, signatureId: id } });
    expect((await call('DELETE', `/api/signatures/${id}`)).status).toBe(200);
    expect((await call('GET', '/api/signatures')).body).toEqual([]);
  });

  it('reads and writes the notification settings of an account (mute, notified folders)', async () => {
    const folders = await call('PUT', `/api/accounts/${accountId}/notification-folders`, {
      folders: ['INBOX', 'Work'],
    });
    expect(folders).toMatchObject({ status: 200, body: { notificationFolders: ['INBOX', 'Work'] } });
    const muted = await call('PUT', `/api/accounts/${accountId}`, { notifications_muted: true });
    expect(muted).toMatchObject({ status: 200, body: { notifications_muted: true } });
    const listed = await call('GET', '/api/accounts');
    expect(listed.status).toBe(200);
    expect(listed.body[0]).toMatchObject({
      notifications_muted: true,
      notificationFolders: ['INBOX', 'Work'],
    });
    expect((await call('GET', '/api/push/config')).status).toBe(200);
    expect((await call('GET', '/api/push/devices')).body).toMatchObject({ devices: [] });
  });

  it('sets, checks and removes the lock PIN, and stores the auto-lock delay', async () => {
    expect((await call('GET', '/api/auth/me')).body.user).toMatchObject({ hasLockPin: false, locked: false });
    expect(await call('POST', '/api/auth/lock-pin', { pin: '1234' })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect((await call('GET', '/api/auth/me')).body.user).toMatchObject({
      hasLockPin: true,
      lockPinLength: 4,
    });
    // The app checks the PIN on its own lock screen with auth.unlock; a wrong one is a 401 without `code`
    // (not `invalid_token`): the token stays valid.
    expect(await call('POST', '/api/auth/unlock', { pin: '1234' })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(await call('POST', '/api/auth/unlock', { pin: '0000' })).toEqual({
      status: 401,
      body: { error: 'Incorrect PIN', attemptsLeft: 4 },
    });
    expect((await call('GET', '/api/auth/me')).status).toBe(200);
    // The server lock is for browser sessions: the app locks itself.
    expect(await call('POST', '/api/auth/lock')).toMatchObject({
      status: 403,
      body: { code: 'device_session' },
    });
    expect((await call('PATCH', '/api/auth/preferences', { autoLockMinutes: 5 })).status).toBe(200);
    expect((await call('GET', '/api/auth/preferences')).body.autoLockMinutes).toBe('5');
    expect((await call('DELETE', '/api/auth/lock-pin', { currentPin: '1111' })).status).toBe(403);
    expect((await call('DELETE', '/api/auth/lock-pin', { currentPin: '1234' })).status).toBe(200);
    expect((await call('GET', '/api/auth/me')).body.user.hasLockPin).toBe(false);
  });

  it('says that the lock PIN changed, and nothing of it', async () => {
    const version = async () => (await call('GET', '/api/auth/me')).body.user.lockPinVersion;
    expect(await version()).toBeNull();
    await call('POST', '/api/auth/lock-pin', { pin: '1234' });
    const first = await version();
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    // The same until the PIN is set again, an unlock and a wrong try included.
    await call('POST', '/api/auth/unlock', { pin: '1234' });
    await call('POST', '/api/auth/unlock', { pin: '0000' });
    expect(await version()).toBe(first);
    expect((await call('POST', '/api/auth/lock-pin', { pin: '1234', currentPin: '1234' })).status).toBe(200);
    const second = await version();
    expect(second).toMatch(/^[0-9a-f]{16}$/);
    expect(second).not.toBe(first);
    expect((await call('DELETE', '/api/auth/lock-pin', { currentPin: '1234' })).status).toBe(200);
    expect(await version()).toBeNull();
  });

  it('refuses the session-bound set-ups (TOTP, passkey registration) with device_session', async () => {
    // Their pending state (secret, challenge) lives in the session, and a device session is never stored.
    for (const [method, path, body] of [
      ['GET', '/api/totp/setup', undefined],
      ['POST', '/api/totp/enable', { code: '123456' }],
      ['POST', '/api/passkeys/registration/options', { password: PASSWORD }],
      ['POST', '/api/passkeys/registration/verify', { response: {} }],
    ] as const) {
      expect(await call(method, path, body)).toMatchObject({ status: 400, body: { code: 'device_session' } });
    }
    const user = await t.db
      .selectFrom('users')
      .select('totp_enabled')
      .where('id', '=', userId)
      .executeTakeFirstOrThrow();
    expect(user.totp_enabled).toBe(false);
  });

  it('answers the PGP routes: the V1.1 lists empty, the key derivation salt', async () => {
    expect(await call('GET', '/api/pgp/keys')).toEqual({ status: 200, body: { keys: [] } });
    expect(await call('GET', '/api/pgp/keyring')).toEqual({ status: 200, body: { keys: [] } });
    const kdf = await call('GET', '/api/pgp/kdf');
    expect(kdf.status).toBe(200);
    expect(kdf.body.salt).toEqual(expect.any(String));
  });
});
