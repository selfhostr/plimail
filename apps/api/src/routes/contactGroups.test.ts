import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { MAX_GROUPS } from '../contacts/groups.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';
import { registerContactGroupRoutes } from './contactGroups.ts';

let pg: PgliteDb;
let app: ReturnType<typeof createTestApp>['app'];
let ann: { id: string; cookie: string };
let bob: { id: string; cookie: string };

beforeAll(async () => {
  pg = await createPgliteDb();
  const deps = createTestDeps();
  deps.db = pg.db;
  ({ app } = createTestApp(deps, { routes: [registerContactGroupRoutes] }));
  const user = async (name: string) => {
    const id = await addUser(pg.db, name);
    deps.users.add(id);
    return { id, cookie: await loginCookie(deps, { userId: id }) };
  };
  ann = await user('ann');
  bob = await user('bob');
});
afterAll(() => pg.close());
beforeEach(async () => {
  await pg.db.deleteFrom('contact_groups').execute();
  await pg.db.deleteFrom('contacts').execute();
  await pg.db.deleteFrom('address_books').execute();
});

const call = (who: { cookie: string }, path: string, method = 'GET', body?: unknown) =>
  app.request(path, {
    method,
    headers: { cookie: who.cookie, 'content-type': 'application/json', 'x-requested-with': 'test' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

async function contactOf(userId: string, name: string, email: string | null = `${name}@example.org`) {
  const book = await pg.db
    .insertInto('address_books')
    .values({ user_id: userId, name: `book-${name}-${Math.random()}` })
    .returning('id')
    .executeTakeFirstOrThrow();
  const row = await pg.db
    .insertInto('contacts')
    .values({
      address_book_id: book.id,
      user_id: userId,
      uid: `uid-${name}-${Math.random()}`,
      display_name: name,
      primary_email: email,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}
const makeGroup = async (who: { cookie: string }, name: string) =>
  (await json<{ id: string }>(await call(who, '/api/contact-groups', 'POST', { name }))).id;

describe('create, list, rename, delete', () => {
  test('creates a group, lists it with its count, renames it, deletes it', async () => {
    const res = await call(ann, '/api/contact-groups', 'POST', { name: '  Family   and friends ' });
    expect(res.status).toBe(201);
    const group = await json<{ id: string; name: string; source: string; member_count: number }>(res);
    expect(group).toMatchObject({ name: 'Family and friends', source: 'local', member_count: 0 });

    const c = await contactOf(ann.id, 'Zed');
    expect(
      (await call(ann, `/api/contact-groups/${group.id}/members`, 'POST', { contactIds: [c] })).status,
    ).toBe(200);
    expect((await json<{ groups: unknown[] }>(await call(ann, '/api/contact-groups'))).groups).toMatchObject([
      { id: group.id, member_count: 1 },
    ]);

    const renamed = await call(ann, `/api/contact-groups/${group.id}`, 'PATCH', { name: 'Family' });
    expect(await json(renamed)).toMatchObject({ name: 'Family', member_count: 1 });

    expect((await call(ann, `/api/contact-groups/${group.id}`, 'DELETE')).status).toBe(200);
    expect((await call(ann, `/api/contact-groups/${group.id}`)).status).toBe(404);
    // The contact survives its group.
    expect(await pg.db.selectFrom('contacts').select('id').where('id', '=', c).execute()).toHaveLength(1);
  });

  test('names are trimmed, bounded and unique per user without regard to case', async () => {
    expect((await call(ann, '/api/contact-groups', 'POST', { name: '   ' })).status).toBe(400);
    expect((await call(ann, '/api/contact-groups', 'POST', { name: 'x'.repeat(101) })).status).toBe(400);
    expect((await call(ann, '/api/contact-groups', 'POST', {})).status).toBe(400);
    await makeGroup(ann, 'Work');
    const dup = await call(ann, '/api/contact-groups', 'POST', { name: 'wORK' });
    expect(dup.status).toBe(409);
    expect(await json(dup)).toEqual({ error: 'A group with that name already exists' });
    // Another user may use the same name.
    expect((await call(bob, '/api/contact-groups', 'POST', { name: 'Work' })).status).toBe(201);
    const other = await makeGroup(ann, 'Other');
    expect((await call(ann, `/api/contact-groups/${other}`, 'PATCH', { name: 'work' })).status).toBe(409);
    // Its own name in another case is not a clash.
    expect((await call(ann, `/api/contact-groups/${other}`, 'PATCH', { name: 'OTHER' })).status).toBe(200);
  });

  test('refuses a group beyond the limit', async () => {
    const book = await pg.db
      .insertInto('address_books')
      .values({ user_id: ann.id, name: 'Personal' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await pg.db
      .insertInto('contact_groups')
      .values(
        Array.from({ length: MAX_GROUPS }, (_, i) => ({
          user_id: ann.id,
          address_book_id: book.id,
          uid: `u${i}`,
          name: `g${i}`,
        })),
      )
      .execute();
    const res = await call(ann, '/api/contact-groups', 'POST', { name: 'one more' });
    expect(res.status).toBe(400);
    expect((await json<{ error: string }>(res)).error).toMatch(/at most/);
    expect((await call(bob, '/api/contact-groups', 'POST', { name: 'mine' })).status).toBe(201);
  });
});

describe('members', () => {
  test('adds (idempotently), reads and removes members', async () => {
    const g = await makeGroup(ann, 'Team');
    const a = await contactOf(ann.id, 'Amy');
    const b = await contactOf(ann.id, 'Ben');
    await call(ann, `/api/contact-groups/${g}/members`, 'POST', { contactIds: [b, a] });
    const again = await call(ann, `/api/contact-groups/${g}/members`, 'POST', { contactIds: [a] });
    const detail = await json<{ members: { id: string; display_name: string }[] }>(again);
    expect(detail.members.map((m) => m.display_name)).toEqual(['Amy', 'Ben']);
    expect(await json(await call(ann, `/api/contact-groups/${g}/members/${a}`, 'DELETE'))).toEqual({
      ok: true,
    });
    const left = await json<{ members: { id: string }[] }>(await call(ann, `/api/contact-groups/${g}`));
    expect(left.members.map((m) => m.id)).toEqual([b]);
  });

  test('400 for a bad list; deleting a contact drops it from its groups', async () => {
    const g = await makeGroup(ann, 'Team');
    for (const body of [{}, { contactIds: [] }, { contactIds: 'x' }]) {
      expect((await call(ann, `/api/contact-groups/${g}/members`, 'POST', body)).status).toBe(400);
    }
    const a = await contactOf(ann.id, 'Amy');
    await call(ann, `/api/contact-groups/${g}/members`, 'POST', { contactIds: [a] });
    await pg.db.deleteFrom('contacts').where('id', '=', a).execute();
    expect(
      (await json<{ groups: { member_count: number }[] }>(await call(ann, '/api/contact-groups'))).groups[0]
        ?.member_count,
    ).toBe(0);
  });

  test('a category group is read-only', async () => {
    const book = await pg.db
      .insertInto('address_books')
      .values({ user_id: ann.id, name: 'Personal' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const g = await pg.db
      .insertInto('contact_groups')
      .values({ user_id: ann.id, address_book_id: book.id, uid: 'cat', name: 'Cat', source: 'category' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const c = await contactOf(ann.id, 'Amy');
    expect((await call(ann, '/api/contact-groups')).status).toBe(200);
    expect((await call(ann, `/api/contact-groups/${g.id}`)).status).toBe(200);
    expect((await call(ann, `/api/contact-groups/${g.id}`, 'PATCH', { name: 'x' })).status).toBe(403);
    expect((await call(ann, `/api/contact-groups/${g.id}`, 'DELETE')).status).toBe(403);
    expect((await call(ann, `/api/contact-groups/${g.id}/members`, 'POST', { contactIds: [c] })).status).toBe(
      403,
    );
    expect((await call(ann, `/api/contact-groups/${g.id}/members/${c}`, 'DELETE')).status).toBe(403);
  });
});

describe('ownership', () => {
  test("another user's group is 404 on every route and stays untouched", async () => {
    const g = await makeGroup(bob, 'Bobs');
    const bobContact = await contactOf(bob.id, 'Bobby');
    await call(bob, `/api/contact-groups/${g}/members`, 'POST', { contactIds: [bobContact] });
    const mine = await contactOf(ann.id, 'Amy');
    for (const [path, method, body] of [
      [`/api/contact-groups/${g}`, 'GET'],
      [`/api/contact-groups/${g}`, 'PATCH', { name: 'Mine now' }],
      [`/api/contact-groups/${g}`, 'DELETE'],
      [`/api/contact-groups/${g}/members`, 'POST', { contactIds: [mine] }],
      [`/api/contact-groups/${g}/members/${bobContact}`, 'DELETE'],
    ] as const) {
      const res = await call(ann, path, method, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res)).toEqual({ error: 'Group not found' });
    }
    expect((await json<{ groups: unknown[] }>(await call(ann, '/api/contact-groups'))).groups).toEqual([]);
    const intact = await json<{ name: string; members: { id: string }[] }>(
      await call(bob, `/api/contact-groups/${g}`),
    );
    expect(intact).toMatchObject({ name: 'Bobs', members: [{ id: bobContact }] });
  });

  test("another user's contact cannot be added, and nothing is half added", async () => {
    const g = await makeGroup(ann, 'Team');
    const mine = await contactOf(ann.id, 'Amy');
    const theirs = await contactOf(bob.id, 'Bobby');
    for (const ids of [[theirs], [mine, theirs], [mine, 'not-a-uuid']]) {
      const res = await call(ann, `/api/contact-groups/${g}/members`, 'POST', { contactIds: ids });
      expect(res.status).toBe(404);
      expect(await json(res)).toEqual({ error: 'Contact not found' });
    }
    expect(await pg.db.selectFrom('contact_group_members').select('contact_id').execute()).toEqual([]);
    expect((await call(ann, '/api/contact-groups/not-a-uuid')).status).toBe(404);
  });
});

describe('suggest', () => {
  test('matches names of the user only, with members that have an address', async () => {
    const g = await makeGroup(ann, 'Football club');
    await makeGroup(bob, 'Football bob');
    const a = await contactOf(ann.id, 'Amy');
    const noMail = await contactOf(ann.id, 'Nomail', null);
    await call(ann, `/api/contact-groups/${g}/members`, 'POST', { contactIds: [a, noMail] });
    const out = await json<{ groups: { name: string; members: unknown[] }[] }>(
      await call(ann, '/api/contact-groups/suggest?q=foot'),
    );
    expect(out.groups).toEqual([
      { id: g, name: 'Football club', members: [{ name: 'Amy', email: 'Amy@example.org' }] },
    ]);
    expect(await json(await call(ann, '/api/contact-groups/suggest?q=f'))).toEqual({ groups: [] });
    expect(await json(await call(ann, '/api/contact-groups/suggest?q=%25%25'))).toEqual({ groups: [] });
    expect((await call(ann, `/api/contact-groups/suggest?q=${'a'.repeat(101)}`)).status).toBe(400);
  });
});

test('refuses every route without a session', async () => {
  const res = await app.request('/api/contact-groups', { headers: { 'x-requested-with': 'test' } });
  expect(res.status).toBe(401);
});
