// The security-sensitive admin user routes (specs/api/admin.md) on a real schema: admin.updateUser,
// admin.disableUserTotp, admin.setUserPassword, admin.listUserIdentities, admin.unlinkUserIdentity,
// admin.updateOidcProvider and admin.deleteOidcProvider. Each one: a non-admin gets 403 and changes nothing,
// and the admin's call has the effects the spec gives (and no more).
import { createHash, randomUUID } from 'node:crypto';
import { encrypt } from '@plimail/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteUserAccount } from '../auth/accountDeletion.ts';
import { verifyPassword } from '../auth/password.ts';
import { addUser } from '../calendar/testDb.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, TEST_ENCRYPTION_KEY } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const NEW_PASSWORD = 'a-long-enough-password-1';
const ADMIN_ONLY = { error: 'Admin access required' };

let t: TestDb;
beforeEach(async () => {
  t = await createTestDb();
});
afterEach(() => t.close());

const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
const count = async (table: string, userId: string) =>
  (await q(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, [userId])).rows[0].n as number;
const userRow = async (id: string) => (await q('SELECT * FROM users WHERE id = $1', [id])).rows[0];
const adminEvents = async (type: string) =>
  (await q('SELECT actor_username, username FROM auth_events WHERE event_type = $1', [type])).rows;

async function build() {
  const deps = createTestDeps({}, t.db);
  const adminId = await addUser(t.db, 'root', { is_admin: true });
  const bobId = await addUser(t.db, 'bob', { password_hash: 'old-hash' });
  const carolId = await addUser(t.db, 'carol');
  // The real directory: it reads `is_admin` and the session epoch from the rows these routes change.
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, deps.log);
  const { app } = createTestApp(deps);
  const admin = await loginCookie(deps, {
    userId: adminId,
    username: 'root',
    isAdmin: true,
    sessionEpoch: 0,
    // Confirmed who they are a moment ago (stepUp.test.ts has the refusals without it).
    backupConfirmation: { userId: adminId, until: Date.now() + 60_000 },
  });
  const bob = await loginCookie(deps, { userId: bobId, username: 'bob' });
  const as = (cookie: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...XRW, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { app, deps, adminId, bobId, carolId, admin, bob, as };
}

/** What an intruder could have left on an account: every row a password set or a 2FA reset must clear. */
async function seedSecrets(userId: string, tag: string) {
  const provider = randomUUID();
  await q(
    `INSERT INTO oidc_providers (id, name, slug, issuer_url, client_id, client_secret)
     VALUES ($1, $2, $2, 'https://id.example.com', 'plimail', $3)`,
    [provider, `p-${tag}`, encrypt('oidc-secret', TEST_ENCRYPTION_KEY)],
  );
  await q(
    `INSERT INTO user_identities (user_id, provider_id, issuer, subject) VALUES ($1, $2, 'https://id.example.com', $3)`,
    [userId, provider, `sub-${tag}`],
  );
  await q(`INSERT INTO trusted_devices (user_id, token_hash) VALUES ($1, $2)`, [userId, `td-${tag}`]);
  await q(
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [userId, `rt-${tag}`],
  );
  await q(
    `INSERT INTO email_otp_tokens (user_id, code_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
    [userId, `otp-${tag}`],
  );
  await q(
    `INSERT INTO api_tokens (user_id, name, token_hash, expires_at, confirmed_with)
     VALUES ($1, 't', $2, now() + interval '1 day', 'password')`,
    [userId, `at-${tag}`],
  );
  await q(`INSERT INTO totp_recovery_codes (user_id, code_hash, secret_hash) VALUES ($1, $2, 's')`, [
    userId,
    `rc-${tag}`,
  ]);
}

const SECRET_TABLES = [
  'user_identities',
  'trusted_devices',
  'password_reset_tokens',
  'email_otp_tokens',
  'api_tokens',
  'totp_recovery_codes',
];
const counts = async (userId: string) =>
  Object.fromEntries(await Promise.all(SECRET_TABLES.map(async (n) => [n, await count(n, userId)])));

describe('admin.setUserPassword', () => {
  it('sets the hash, clears what could let an intruder back in, and ends every session of that user', async () => {
    const { as, admin, bob, bobId, carolId, adminId, deps } = await build();
    await seedSecrets(bobId, 'b');
    await seedSecrets(carolId, 'c');
    const bobSecond = await loginCookie(deps, { userId: bobId, username: 'bob' }, 'bob-second');
    const res = await as(admin, 'POST', `/api/admin/users/${bobId}/password`, { password: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ok: true });
    expect(await verifyPassword(NEW_PASSWORD, (await userRow(bobId)).password_hash)).toBe(true);
    // Recovery codes are a second factor, not a sign-in: they stay.
    expect(await counts(bobId)).toEqual({
      user_identities: 0,
      trusted_devices: 0,
      password_reset_tokens: 0,
      email_otp_tokens: 0,
      api_tokens: 0,
      totp_recovery_codes: 1,
    });
    // Carol's rows are untouched.
    expect(Object.values(await counts(carolId))).toEqual([1, 1, 1, 1, 1, 1]);
    expect((await as(bob, 'GET', '/api/auth/me')).status).toBe(401);
    expect((await as(bobSecond, 'GET', '/api/auth/me')).status).toBe(401);
    expect((await as(admin, 'GET', '/api/auth/me')).status).toBe(200);
    expect((await q('SELECT epoch FROM user_session_epochs WHERE user_id = $1', [bobId])).rows[0].epoch).toBe(
      1,
    );
    expect(await adminEvents('admin_password_set')).toEqual([{ actor_username: 'root', username: 'bob' }]);
    expect(await adminEvents('identity_unlinked')).toEqual([{ actor_username: 'root', username: 'bob' }]);
    expect((await userRow(adminId)).password_hash).toBeNull();
  });

  it("on the admin's own account keeps the admin's session and ends the others", async () => {
    const { as, admin, adminId, deps } = await build();
    const other = await loginCookie(deps, { userId: adminId, username: 'root', isAdmin: true }, 'root-2');
    const res = await as(admin, 'POST', `/api/admin/users/${adminId}/password`, { password: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect((await as(admin, 'GET', '/api/auth/me')).status).toBe(200);
    expect((await as(other, 'GET', '/api/auth/me')).status).toBe(401);
  });

  it('refuses a non-admin (403), a weak password and a bad id (400), an unknown user (404), changing nothing', async () => {
    const { as, admin, bob, bobId, carolId } = await build();
    await seedSecrets(carolId, 'c');
    const denied = await as(bob, 'POST', `/api/admin/users/${carolId}/password`, { password: NEW_PASSWORD });
    expect(denied.status).toBe(403);
    expect(await jsonOf(denied)).toEqual(ADMIN_ONLY);
    // Not even on their own account through the admin route.
    expect(
      (await as(bob, 'POST', `/api/admin/users/${bobId}/password`, { password: NEW_PASSWORD })).status,
    ).toBe(403);
    expect(
      (await as(admin, 'POST', `/api/admin/users/${carolId}/password`, { password: 'short' })).status,
    ).toBe(400);
    expect(
      await jsonOf(await as(admin, 'POST', '/api/admin/users/nope/password', { password: NEW_PASSWORD })),
    ).toEqual({ error: 'Invalid id' });
    const unknown = await as(admin, 'POST', `/api/admin/users/${randomUUID()}/password`, {
      password: NEW_PASSWORD,
    });
    expect(unknown.status).toBe(404);
    expect(await jsonOf(unknown)).toEqual({ error: 'User not found' });
    const pgp = await as(admin, 'POST', `/api/admin/users/${carolId}/password`, {
      password: NEW_PASSWORD,
      pgpKeys: [],
    });
    expect(await jsonOf(pgp)).toEqual({ error: 'Only your own keys can be re-encrypted' });
    expect((await userRow(carolId)).password_hash).toBeNull();
    expect((await userRow(bobId)).password_hash).toBe('old-hash');
    expect(Object.values(await counts(carolId))).toEqual([1, 1, 1, 1, 1, 1]);
    expect((await as(bob, 'GET', '/api/auth/me')).status).toBe(200);
  });
});

describe('admin.updateUser', () => {
  it('changes admin status, AI access, name and recovery address in one go, and logs it', async () => {
    const { as, admin, bobId } = await build();
    await q(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, 'rt', now() + interval '1 hour')`,
      [bobId],
    );
    const res = await as(admin, 'PATCH', `/api/admin/users/${bobId}`, {
      isAdmin: true,
      aiEnabled: false,
      username: '  Robert ',
      recoveryEmail: ' Robert@Example.org ',
    });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ok: true });
    const row = await userRow(bobId);
    expect(row).toMatchObject({
      is_admin: true,
      ai_enabled: false,
      username: 'robert',
      recovery_email: 'robert@example.org',
    });
    // A new recovery address voids a reset link sent to the old one.
    expect(await count('password_reset_tokens', bobId)).toBe(0);
    expect(await adminEvents('admin_user_update')).toEqual([{ actor_username: 'root', username: 'robert' }]);
  });

  it('refuses a non-admin (403) even on their own account: no self-promotion', async () => {
    const { as, bob, bobId, carolId } = await build();
    for (const id of [bobId, carolId]) {
      const res = await as(bob, 'PATCH', `/api/admin/users/${id}`, { isAdmin: true });
      expect(res.status).toBe(403);
      expect(await jsonOf(res)).toEqual(ADMIN_ONLY);
    }
    expect((await userRow(bobId)).is_admin).toBe(false);
    expect((await userRow(carolId)).is_admin).toBe(false);
  });

  it('keeps the admin from removing their own admin status', async () => {
    const { as, admin, adminId } = await build();
    const res = await as(admin, 'PATCH', `/api/admin/users/${adminId}`, { isAdmin: false });
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toEqual({ error: 'Cannot remove your own admin status' });
    expect((await userRow(adminId)).is_admin).toBe(true);
  });

  it('answers 409 on a taken name or recovery address and rolls back every other column', async () => {
    const { as, admin, bobId, carolId } = await build();
    await q(`UPDATE users SET recovery_email = 'carol@example.org' WHERE id = $1`, [carolId]);
    const name = await as(admin, 'PATCH', `/api/admin/users/${bobId}`, {
      username: 'Carol',
      aiEnabled: false,
    });
    expect(name.status).toBe(409);
    expect(await jsonOf(name)).toEqual({ error: 'Username already taken' });
    const email = await as(admin, 'PATCH', `/api/admin/users/${bobId}`, {
      isAdmin: true,
      recoveryEmail: 'CAROL@example.org',
    });
    expect(email.status).toBe(409);
    const row = await userRow(bobId);
    expect(row).toMatchObject({ username: 'bob', is_admin: false, ai_enabled: true, recovery_email: null });
    expect(await adminEvents('admin_user_update')).toEqual([]);
  });

  it('refuses an empty change, bad types and a bad id (400), and an unknown user (404)', async () => {
    const { as, admin, bobId } = await build();
    const patch = (id: string, body: unknown) => as(admin, 'PATCH', `/api/admin/users/${id}`, body);
    expect(await jsonOf(await patch(bobId, {}))).toEqual({ error: 'Nothing to change' });
    expect(await jsonOf(await patch(bobId, { isAdmin: 'yes' }))).toEqual({
      error: 'isAdmin must be true or false',
    });
    expect(await jsonOf(await patch(bobId, { aiEnabled: 1 }))).toEqual({
      error: 'aiEnabled must be true or false',
    });
    expect((await patch(bobId, { recoveryEmail: 'not-an-address' })).status).toBe(400);
    expect(await jsonOf(await patch('nope', { isAdmin: true }))).toEqual({ error: 'Invalid id' });
    const unknown = await patch(randomUUID(), { isAdmin: true });
    expect(unknown.status).toBe(404);
    expect((await userRow(bobId)).is_admin).toBe(false);
  });
});

describe('throwing someone out', () => {
  it('a new password and "revoke sessions" both void the recovery address waiting for its link', async () => {
    const { as, admin, bobId, carolId, app } = await build();
    const pending = (id: string, token: string) =>
      q(
        `INSERT INTO recovery_email_changes (user_id, email, previous_email, token_hash, expires_at)
         VALUES ($1, $2, NULL, $3, now() + interval '1 day')`,
        [id, `${token.slice(0, 1)}@example.com`, createHash('sha256').update(token).digest('hex')],
      );
    const [b, c] = ['b'.repeat(64), 'c'.repeat(64)];
    await pending(bobId, b);
    await pending(carolId, c);
    await seedSecrets(carolId, 'c');
    await as(admin, 'POST', `/api/admin/users/${bobId}/password`, { password: NEW_PASSWORD });
    await as(admin, 'POST', `/api/admin/users/${carolId}/sessions/revoke`);
    for (const token of [b, c])
      expect((await app.request(`/recovery-email/confirm?token=${token}`, { method: 'POST' })).status).toBe(
        400,
      );
    expect((await q('SELECT 1 FROM users WHERE recovery_email IS NOT NULL')).rows).toEqual([]);
    expect(await counts(carolId)).toMatchObject({ password_reset_tokens: 0, email_otp_tokens: 0 });
  });
});

describe('two administrators against each other', () => {
  const admins = async () => (await q('SELECT username FROM users WHERE is_admin')).rows.length;

  it('one always remains, whichever way each removes the other', async () => {
    for (const how of ['demote', 'delete'] as const) {
      const { as, admin, adminId, deps, carolId } = await build();
      await q('UPDATE users SET is_admin = (id = $1 OR id = $2)', [adminId, carolId]);
      const carol = await loginCookie(deps, {
        userId: carolId,
        username: 'carol',
        isAdmin: true,
        sessionEpoch: 0,
        backupConfirmation: { userId: carolId, until: Date.now() + 60_000 },
      });
      const done = await Promise.all([
        as(admin, 'PATCH', `/api/admin/users/${carolId}`, { isAdmin: false }),
        how === 'demote'
          ? as(carol, 'PATCH', `/api/admin/users/${adminId}`, { isAdmin: false })
          : as(carol, 'DELETE', `/api/admin/users/${adminId}`),
      ]);
      expect(
        done.map((r) => r.status).filter((s) => s === 200),
        how,
      ).toHaveLength(1);
      expect(await admins(), how).toBe(1);
      await q('DELETE FROM users');
    }
  });

  it('an administrator who no longer is one when the rows are locked deletes nobody', async () => {
    const { deps, bobId, carolId } = await build();
    expect(await deleteUserAccount(deps, carolId, { by: bobId })).toEqual({ outcome: 'not_admin' });
    expect(await userRow(carolId)).toBeTruthy();
  });
});

describe('the security log', () => {
  it('says what an administrator changed', async () => {
    const { as, admin, bobId } = await build();
    await as(admin, 'PATCH', `/api/admin/users/${bobId}`, { isAdmin: true, recoveryEmail: 'b@example.com' });
    await as(admin, 'PATCH', `/api/admin/users/${bobId}`, { username: 'robert' });
    await as(admin, 'POST', '/api/admin/users', { username: 'dave', password: NEW_PASSWORD, isAdmin: true });
    const system = { host: '93.184.216.34', user: 'sys', pass: 'smtp-secret' };
    await as(admin, 'POST', '/api/admin/system-email', system);
    await as(admin, 'POST', '/api/admin/system-email', { ...system, port: 465 });
    await as(admin, 'DELETE', '/api/admin/system-email');
    // The refused key is last: the one before it is saved, and logged.
    await as(admin, 'PATCH', '/api/admin/settings', { api_tokens_enabled: true, mfa_enforcement: 'x' });
    await as(admin, 'PATCH', '/api/admin/settings', { api_tokens_enabled: true });
    const { events } = await jsonOf(await as(admin, 'GET', '/api/admin/auth-events?kind=admin'));
    const said = events.map((e: { event_type: string; detail: string | null }) => [e.event_type, e.detail]);
    expect(said.reverse()).toEqual([
      ['admin_user_update', 'administrator: yes, recovery address changed'],
      ['admin_user_update', 'username: bob → robert'],
      ['admin_user_create', 'administrator: yes'],
      ['admin_system_email_update', '93.184.216.34:587, sys'],
      ['admin_system_email_update', '93.184.216.34:587 → 93.184.216.34:465, sys'],
      ['admin_system_email_delete', null],
      ['admin_settings_update', expect.stringMatching(/^api_tokens_enabled: .+ → true$/)],
    ]);
    expect(JSON.stringify(events)).not.toContain('smtp-secret');
  });
});

describe('admin.disableUserTotp', () => {
  it("turns the user's two-factor off and drops their API tokens and recovery codes, nobody else's", async () => {
    const { as, admin, bob, bobId, carolId } = await build();
    for (const id of [bobId, carolId]) {
      await q(`UPDATE users SET totp_secret = 'enc', totp_enabled = true WHERE id = $1`, [id]);
      await seedSecrets(id, id);
    }
    const res = await as(admin, 'POST', `/api/admin/users/${bobId}/totp/disable`);
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ok: true });
    expect(await userRow(bobId)).toMatchObject({ totp_enabled: false, totp_secret: null });
    expect(await count('api_tokens', bobId)).toBe(0);
    expect(await count('totp_recovery_codes', bobId)).toBe(0);
    expect(await userRow(carolId)).toMatchObject({ totp_enabled: true });
    expect(Object.values(await counts(carolId))).toEqual([1, 1, 1, 1, 1, 1]);
    // Whoever turned it on may still be signed in: every sign-in of that user ends.
    expect(await count('trusted_devices', bobId)).toBe(0);
    expect((await as(bob, 'GET', '/api/auth/me')).status).toBe(401);
    expect(await adminEvents('admin_totp_disable')).toEqual([{ actor_username: 'root', username: 'bob' }]);
  });

  it("refuses a non-admin (403), the admin's own account and a bad id (400), an unknown user (404)", async () => {
    const { as, admin, bob, adminId, carolId } = await build();
    await q(`UPDATE users SET totp_secret = 'enc', totp_enabled = true WHERE id = $1`, [carolId]);
    const denied = await as(bob, 'POST', `/api/admin/users/${carolId}/totp/disable`);
    expect(denied.status).toBe(403);
    expect(await jsonOf(denied)).toEqual(ADMIN_ONLY);
    expect((await userRow(carolId)).totp_enabled).toBe(true);
    const own = await as(admin, 'POST', `/api/admin/users/${adminId}/totp/disable`);
    expect(await jsonOf(own)).toEqual({ error: 'Use your account settings to manage your own 2FA.' });
    expect((await as(admin, 'POST', '/api/admin/users/nope/totp/disable')).status).toBe(400);
    expect((await as(admin, 'POST', `/api/admin/users/${randomUUID()}/totp/disable`)).status).toBe(404);
  });
});

describe('admin.listUserIdentities and admin.unlinkUserIdentity (V1.1-empty)', () => {
  it('list nothing and unlink nothing, even with a stored identity, and only for an admin', async () => {
    const { as, admin, bob, bobId, carolId } = await build();
    await seedSecrets(carolId, 'c');
    const identity = (await q('SELECT id FROM user_identities WHERE user_id = $1', [carolId])).rows[0].id;
    expect(await jsonOf(await as(admin, 'GET', `/api/admin/users/${carolId}/identities`))).toEqual({
      identities: [],
    });
    const unlink = await as(admin, 'DELETE', `/api/admin/users/${carolId}/identities/${identity}`);
    expect(unlink.status).toBe(404);
    expect(await jsonOf(unlink)).toEqual({ error: 'Identity not found' });
    expect(await count('user_identities', carolId)).toBe(1);
    for (const [method, path] of [
      ['GET', `/api/admin/users/${carolId}/identities`],
      ['DELETE', `/api/admin/users/${carolId}/identities/${identity}`],
      ['GET', `/api/admin/users/${bobId}/identities`],
    ] as const) {
      const res = await as(bob, method, path);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await jsonOf(res)).toEqual(ADMIN_ONLY);
    }
    expect(await count('user_identities', carolId)).toBe(1);
    expect(await jsonOf(await as(admin, 'GET', '/api/admin/users/nope/identities'))).toEqual({
      error: 'Invalid id',
    });
    expect(await jsonOf(await as(admin, 'DELETE', `/api/admin/users/${carolId}/identities/nope`))).toEqual({
      error: 'Invalid identityId',
    });
    expect((await as(admin, 'GET', `/api/admin/users/${randomUUID()}/identities`)).status).toBe(404);
  });
});

describe('admin.updateOidcProvider and admin.deleteOidcProvider (V1.1-empty)', () => {
  it('change and delete nothing, even a stored provider, and only answer an admin', async () => {
    const { as, admin, bob, carolId } = await build();
    await seedSecrets(carolId, 'c');
    const provider = (await q('SELECT id FROM oidc_providers')).rows[0].id;
    const before = (await q('SELECT * FROM oidc_providers')).rows;
    const patch = await as(admin, 'PATCH', `/api/admin/oidc/${provider}`, { enabled: false, name: 'x' });
    expect(patch.status).toBe(404);
    expect(await jsonOf(patch)).toEqual({ error: 'Provider not found' });
    const del = await as(admin, 'DELETE', `/api/admin/oidc/${provider}`);
    expect(del.status).toBe(404);
    for (const [method, path] of [
      ['PATCH', `/api/admin/oidc/${provider}`],
      ['DELETE', `/api/admin/oidc/${provider}`],
    ] as const) {
      const res = await as(bob, method, path, method === 'PATCH' ? { enabled: false } : undefined);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await jsonOf(res)).toEqual(ADMIN_ONLY);
    }
    expect((await q('SELECT * FROM oidc_providers')).rows).toEqual(before);
    expect(await count('user_identities', carolId)).toBe(1);
  });
});
