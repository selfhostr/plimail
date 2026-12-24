// A user whose slow requests hold all his database connections: the next one is answered 503 server_busy, never 500,
// whatever its route does with the failure, and it is one line in the log.
import { asUser, type Database, type DB, shareConnections } from '@plimail/core';
import { Kysely, PostgresDialect } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiLogger } from './logging.ts';
import { createTestDb, type TestDb } from './testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from './testing.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t?.close());

/** The production sharing of connections over the test database; a request waits 50 ms instead of 10 s. */
function shared() {
  const pool = {
    connect: async () => ({
      query: (text: string, values: unknown[]) => t.pool.query(text, values),
      release() {},
    }),
    end: async () => {},
    options: {},
  };
  return shareConnections(pool as never, 10, 50);
}

describe('503 server_busy', () => {
  it('answers a read whose route has its own failure, one that has none; logs each once', async () => {
    const pool = shared();
    const db: Database = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
    const deps = createTestDeps({}, db);
    const lines: Array<{ level: string; msg: string }> = [];
    deps.log = createApiLogger({ logLevel: 'info' }, { write: (s) => void lines.push(JSON.parse(s)) });
    const { app } = createTestApp(deps);
    const [user] = (
      await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('busy', 'x') RETURNING id`)
    ).rows;
    deps.users.add(user.id);
    const cookie = await loginCookie(deps, { userId: user.id });
    const get = (path: string) => app.request(path, { headers: { cookie } });

    let release = () => {};
    const slow = new Promise<void>((r) => {
      release = r;
    });
    const holding = [1, 2, 3].map(() =>
      asUser(user.id, async () => {
        const c = await pool.connect();
        await slow;
        c.release();
      }),
    );
    lines.length = 0;
    // `search failed` and the like are answers of the route (500), others are not caught
    for (const path of ['/api/search?q=hello', '/api/labels', '/api/contact-groups']) {
      const res = await get(path);
      expect(res.status, path).toBe(503);
      expect(res.headers.get('retry-after')).toBe('5');
      expect(await res.json()).toEqual({
        error: 'The server is busy, try again in a moment',
        code: 'server_busy',
      });
    }
    expect(lines.map((l) => l.level)).toEqual(['warn', 'warn', 'warn']);
    release();
    await Promise.all(holding);
    lines.length = 0;
    expect((await get('/api/search?q=hello')).status).toBe(200);
    expect(lines).toEqual([]);
  });
});
