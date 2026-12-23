// The avatar colour of a user (specs/api/auth.md#avatar-colour): given by the database when the account is
// made, served on `auth.me`, `chat.members` and the admin list, and writable by no route.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { AVATAR_COLOR_COUNT } from '../migrations.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };

let t: TestDb;
beforeEach(async () => {
  t = await createTestDb();
});
afterEach(() => t.close());

const colourOf = async (id: string) =>
  (await t.pool.query('SELECT avatar_color FROM users WHERE id = $1', [id])).rows[0].avatar_color as number;

async function build() {
  const deps = createTestDeps({}, t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, deps.log);
  const { app } = createTestApp(deps);
  const adminId = await addUser(t.db, 'root', { is_admin: true });
  const admin = await loginCookie(deps, {
    userId: adminId,
    username: 'root',
    isAdmin: true,
    sessionEpoch: 0,
  });
  const as = (cookie: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...XRW, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { deps, adminId, admin, as };
}

describe('avatar colour', () => {
  it('goes to the least used index, the lowest first, through the admin route and a plain insert alike', async () => {
    const { admin, adminId, as } = await build();
    expect(await colourOf(adminId)).toBe(0);
    const made = await as(admin, 'POST', '/api/admin/users', {
      username: 'amy',
      password: 'a-long-enough-password-1',
    });
    const amy = (await jsonOf(made)).user;
    expect(amy.avatarColor).toBe(1);
    expect(await colourOf(amy.id)).toBe(1);
    const bob = await addUser(t.db, 'bob');
    expect(await colourOf(bob)).toBe(2);
  });

  it('never repeats while a free index remains, and fills the palette evenly after', async () => {
    const { adminId } = await build();
    const ids = [adminId];
    for (let i = 1; i < AVATAR_COLOR_COUNT * 2; i++) ids.push(await addUser(t.db, `u${i}`));
    const got = await Promise.all(ids.map(colourOf));
    expect(new Set(got.slice(0, AVATAR_COLOR_COUNT)).size).toBe(AVATAR_COLOR_COUNT);
    for (let c = 0; c < AVATAR_COLOR_COUNT; c++) expect(got.filter((x) => x === c)).toHaveLength(2);
  });

  it('is in auth.me and in the admin list', async () => {
    const { admin, adminId, as } = await build();
    const bob = await addUser(t.db, 'bob');
    const me = await jsonOf(await as(admin, 'GET', '/api/auth/me'));
    expect(me.user.avatarColor).toBe(await colourOf(adminId));
    const { users } = await jsonOf(await as(admin, 'GET', '/api/admin/users'));
    expect(users.find((u: { id: string }) => u.id === bob).avatarColor).toBe(await colourOf(bob));
  });

  it('is in chat.members, for the member and the peer of a direct conversation', async () => {
    const { admin, adminId, as } = await build();
    const bob = await addUser(t.db, 'bob');
    const org = (await jsonOf(await as(admin, 'POST', '/api/admin/chat/orgs', { name: 'Org' }))).org.id;
    for (const [id, role] of [
      [adminId, 'admin'],
      [bob, 'member'],
    ]) {
      expect((await as(admin, 'PUT', `/api/admin/chat/orgs/${org}/members/${id}`, { role })).status).toBe(
        200,
      );
    }
    const { members } = await jsonOf(await as(admin, 'GET', '/api/chat/members'));
    for (const m of members) expect(m.avatarColor).toBe(await colourOf(m.id));
    expect(members.map((m: { avatarColor: number }) => m.avatarColor).sort()).toEqual([0, 1]);
    const { conversation } = await jsonOf(await as(admin, 'POST', '/api/chat/directs', { userId: bob }));
    expect(conversation.peer.avatarColor).toBe(await colourOf(bob));
    const listed = await jsonOf(await as(admin, 'GET', `/api/admin/chat/orgs/${org}/members`));
    expect(listed.members.find((m: { userId: string }) => m.userId === bob).avatarColor).toBe(
      await colourOf(bob),
    );
  });

  it('is changed by no route', async () => {
    const { admin, adminId, as } = await build();
    const bob = await addUser(t.db, 'bob');
    const before = [await colourOf(adminId), await colourOf(bob)];
    await as(admin, 'PATCH', '/api/auth/profile', { displayName: 'Root', avatarColor: 9 });
    await as(admin, 'PATCH', `/api/admin/users/${bob}`, { aiEnabled: false, avatarColor: 9 });
    await as(admin, 'PATCH', `/api/admin/users/${adminId}`, { avatar_color: 9, avatarColor: 9 });
    expect([await colourOf(adminId), await colourOf(bob)]).toEqual(before);
  });
});
