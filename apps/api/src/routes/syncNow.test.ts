// sync.now (specs/api/sync.md#syncnow).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function insert(table: string, row: Row): Promise<string> {
  const cols = Object.keys(row);
  const [r] = await q(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row),
  );
  return r?.id as string;
}

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps);
  async function user(preferences: Row = {}) {
    const tag = `s-${++n}-${randomUUID().slice(0, 8)}`;
    const userId = await insert('users', {
      username: tag,
      password_hash: 'x',
      preferences: JSON.stringify(preferences),
    });
    deps.users.add(userId);
    const cookie = await loginCookie(deps, { userId });
    const account = (extra: Row = {}) =>
      insert('email_accounts', {
        user_id: userId,
        name: 'Work',
        email_address: `${tag}@example.org`,
        ...extra,
      });
    return { userId, cookie, account };
  }
  const get = (cookie: string) => app.request('/api/sync-status', { headers: { cookie } });
  return { deps, user, get };
}

const post = (
  app: { request: (u: string, i: RequestInit) => Response | Promise<Response> },
  cookie: string,
  b: unknown,
) =>
  app.request('/api/sync/now', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'plimail' },
    body: JSON.stringify(b),
  });

describe('sync.now', () => {
  it('answers 202 always, runs once during a run and not again during the cooldown', async () => {
    const deps: TestDeps = createTestDeps();
    deps.db = t.db;
    const { app } = createTestApp(deps);
    const tag = `n-${++n}-${randomUUID().slice(0, 8)}`;
    const userId = await insert('users', { username: tag, password_hash: 'x', preferences: '{}' });
    deps.users.add(userId);
    const cookie = await loginCookie(deps, { userId });
    const id = await insert('email_accounts', {
      user_id: userId,
      name: 'Work',
      email_address: `${tag}@example.org`,
    });
    let release: () => void = () => {};
    let starts = 0;
    deps.engine.syncFolder = () => {
      starts++;
      return new Promise<void>((r) => {
        release = r;
      });
    };

    for (let i = 0; i < 5; i++)
      expect((await post(app, cookie, { kind: 'mail', accountId: id })).status).toBe(202);
    expect(starts).toBe(1); // merged into the run under way
    release();
    await new Promise((r) => setTimeout(r, 20));
    for (let i = 0; i < 5; i++) expect((await post(app, cookie, { kind: 'mail' })).status).toBe(202);
    expect(starts).toBe(1); // inside the cooldown: nothing new
  });

  it("is 404 for another user's account and 400 for a bad kind", async () => {
    const deps: TestDeps = createTestDeps();
    deps.db = t.db;
    const { app } = createTestApp(deps);
    const mk = async () => {
      const tag = `n-${++n}-${randomUUID().slice(0, 8)}`;
      const userId = await insert('users', { username: tag, password_hash: 'x', preferences: '{}' });
      deps.users.add(userId);
      return { userId, tag, cookie: await loginCookie(deps, { userId }) };
    };
    const a = await mk();
    const b = await mk();
    const theirs = await insert('email_accounts', {
      user_id: b.userId,
      name: 'W',
      email_address: `${b.tag}@example.org`,
    });
    expect((await post(app, a.cookie, { kind: 'mail', accountId: theirs })).status).toBe(404);
    expect((await post(app, a.cookie, { kind: 'calendar', accountId: theirs })).status).toBe(404);
    expect((await post(app, a.cookie, { kind: 'contacts', accountId: theirs })).status).toBe(404);
    expect((await post(app, a.cookie, { kind: 'tasks' })).status).toBe(400);
  });
});
