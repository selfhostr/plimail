// admin.createUser and admin.revokeUserSessions (specs/api/admin.md), on a real schema.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };

let t: TestDb;
beforeEach(async () => {
  t = await createTestDb();
});
afterEach(() => t.close());

async function build() {
  const deps = createTestDeps({}, t.db);
  const adminId = await addUser(t.db, 'root', { is_admin: true });
  const bobId = await addUser(t.db, 'bob');
  deps.users.add(adminId, true);
  deps.users.add(bobId, false);
  const { app } = createTestApp(deps);
  const admin = await loginCookie(deps, {
    userId: adminId,
    username: 'root',
    isAdmin: true,
    backupConfirmation: { userId: adminId, until: Date.now() + 60_000 },
  });
  const bob = await loginCookie(deps, { userId: bobId, username: 'bob' });
  const as = (cookie: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...XRW, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { app, deps, adminId, bobId, admin, bob, as };
}

describe('admin.createUser', () => {
  it('makes the account, lets it sign in, and logs the action with the admin as actor', async () => {
    const { as, admin, bob } = await build();
    const res = await as(admin, 'POST', '/api/admin/users', {
      username: '  Carol ',
      password: 'a-long-enough-password-1',
      isAdmin: true,
    });
    expect(res.status).toBe(200);
    const body = await jsonOf(res);
    expect(body).toMatchObject({
      ok: true,
      user: { username: 'carol', isAdmin: true, hasPassword: true, totpEnabled: false, recoveryEmail: null },
    });
    const row = (await t.pool.query("SELECT is_admin, password_hash FROM users WHERE username = 'carol'"))
      .rows[0];
    expect(row.is_admin).toBe(true);
    expect(row.password_hash).toMatch(/^\$|^scrypt|:/);
    const events = (
      await t.pool.query("SELECT actor_username FROM auth_events WHERE event_type = 'admin_user_create'")
    ).rows;
    expect(events).toEqual([{ actor_username: 'root' }]);
    // Listed like any other account.
    const list = await jsonOf(await as(admin, 'GET', '/api/admin/users'));
    expect(list.users.map((u: { username: string }) => u.username)).toContain('carol');
    // Not for a user who is not an admin.
    expect(
      (await as(bob, 'POST', '/api/admin/users', { username: 'dave', password: 'a-long-enough-password-1' }))
        .status,
    ).toBe(403);
  });

  it('refuses a taken name (409), a weak password and a bad name (400), and adds nothing', async () => {
    const { as, admin } = await build();
    const make = (b: object) => as(admin, 'POST', '/api/admin/users', b);
    const before = (await t.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
    expect(await jsonOf(await make({ username: 'BOB', password: 'a-long-enough-password-1' }))).toEqual({
      error: 'Username already taken',
    });
    expect((await make({ username: 'BOB', password: 'a-long-enough-password-1' })).status).toBe(409);
    expect((await make({ username: 'erin', password: 'short' })).status).toBe(400);
    expect((await make({ username: '', password: 'a-long-enough-password-1' })).status).toBe(400);
    expect((await make({ username: 'x'.repeat(121), password: 'a-long-enough-password-1' })).status).toBe(
      400,
    );
    expect((await make({ username: 'a\nb', password: 'a-long-enough-password-1' })).status).toBe(400);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(before);
  });
});

describe('admin.revokeUserSessions', () => {
  it('signs the user out everywhere and says how many sessions it ended', async () => {
    const { as, admin, bob, bobId, adminId, deps } = await build();
    const second = await loginCookie(deps, { userId: bobId, username: 'bob' }, 'bob-second');
    expect((await as(bob, 'GET', '/api/auth/me')).status).toBe(200);
    // a browser of bob's that skips the second factor, and one of the admin's that must stay
    await t.pool.query(`INSERT INTO trusted_devices (user_id, token_hash) VALUES ($1, 'b'), ($2, 'a')`, [
      bobId,
      adminId,
    ]);
    const res = await as(admin, 'POST', `/api/admin/users/${bobId}/sessions/revoke`);
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ok: true, revoked: 2 });
    expect((await as(bob, 'GET', '/api/auth/me')).status).toBe(401);
    expect((await as(second, 'GET', '/api/auth/me')).status).toBe(401);
    // The admin keeps theirs.
    expect((await as(admin, 'GET', '/api/auth/me')).status).toBe(200);
    expect(
      (
        await t.pool.query(
          "SELECT actor_username FROM auth_events WHERE event_type = 'admin_sessions_revoke'",
        )
      ).rows,
    ).toEqual([{ actor_username: 'root' }]);
    const epoch = (await t.pool.query('SELECT epoch FROM user_session_epochs WHERE user_id = $1', [bobId]))
      .rows[0];
    expect(epoch.epoch).toBeGreaterThan(0);
    const trusted = await t.pool.query('SELECT user_id FROM trusted_devices');
    expect(trusted.rows).toEqual([{ user_id: adminId }]);
  });

  it('refuses your own id (400), a bad id (400), an unknown user (404) and a non-admin (403)', async () => {
    const { as, admin, bob, adminId, bobId } = await build();
    const own = await as(admin, 'POST', `/api/admin/users/${adminId}/sessions/revoke`);
    expect(own.status).toBe(400);
    expect(await jsonOf(own)).toEqual({ error: 'Use your account settings to end your own sessions.' });
    expect(await jsonOf(await as(admin, 'POST', '/api/admin/users/nope/sessions/revoke'))).toEqual({
      error: 'Invalid id',
    });
    const none = await as(
      admin,
      'POST',
      '/api/admin/users/00000000-0000-4000-8000-000000000000/sessions/revoke',
    );
    expect(none.status).toBe(404);
    expect(await jsonOf(none)).toEqual({ error: 'User not found' });
    expect((await as(bob, 'POST', `/api/admin/users/${adminId}/sessions/revoke`)).status).toBe(403);
    expect((await as(admin, 'GET', '/api/auth/me')).status).toBe(200);
    expect((await as(bob, 'GET', '/api/auth/me')).status).toBe(200);
    void bobId;
  });
});
