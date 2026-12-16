// Multi-tenant isolation of the settings that take no id (specs/invariants.md, INV-24): the routes that take
// an id are walked by routes/ownership.test.ts; these ones act on the session's user only. Ann changes each of
// them, and Bob's are what they were. An id or a `userId` smuggled into the body changes nothing for Bob.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };

let t: TestDb;
beforeEach(async () => {
  t = await createTestDb();
});
afterEach(() => t.close());

async function build() {
  const deps = createTestDeps({}, t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, deps.log);
  const annId = await addUser(t.db, 'ann');
  const bobId = await addUser(t.db, 'bob');
  const { app } = createTestApp(deps);
  const ann = await loginCookie(deps, { userId: annId, username: 'ann', sessionEpoch: 0 });
  const bob = await loginCookie(deps, { userId: bobId, username: 'bob', sessionEpoch: 0 });
  const as = async (cookie: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { ...XRW, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      body: res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null,
    };
  };
  return { annId, bobId, ann, bob, as };
}

const row = async (id: string) =>
  (await t.pool.query('SELECT preferences, display_name FROM users WHERE id = $1', [id])).rows[0];

describe("one user's settings never reach another's", () => {
  it('preferences, the remote image allowlist and the profile change for the signed-in user only', async () => {
    const { annId, bobId, ann, bob, as } = await build();
    const bobBefore = await as(bob, 'GET', '/api/auth/preferences');
    const bobRow = await row(bobId);
    expect(bobBefore.status).toBe(200);

    const patch = await as(ann, 'PATCH', '/api/auth/preferences', {
      undoSendDelay: 30,
      shortcutsEnabled: false,
      userId: bobId,
    });
    expect(patch.status).toBe(200);
    expect(
      (await as(ann, 'POST', '/api/auth/preferences/whitelist-add', { type: 'domain', value: 'ann.example' }))
        .status,
    ).toBe(200);
    expect((await as(ann, 'PATCH', '/api/auth/profile', { displayName: 'Ann A.', id: bobId })).status).toBe(
      200,
    );

    const annNow = await as(ann, 'GET', '/api/auth/preferences');
    expect(annNow.body).toMatchObject({ undoSendDelay: 30, shortcutsEnabled: false });
    expect(JSON.stringify(annNow.body)).toContain('ann.example');
    expect((await row(annId)).display_name).toBe('Ann A.');

    // Bob's answer and row are what they were.
    expect(await as(bob, 'GET', '/api/auth/preferences')).toEqual(bobBefore);
    expect(await row(bobId)).toEqual(bobRow);
    const me = await as(bob, 'GET', '/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ user: { username: 'bob', displayName: null } });
  });
});
