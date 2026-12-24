// A search whose reader is gone, over a real HTTP connection and a real PostgreSQL. The search is held by a lock on
// `messages`, so it cannot end by itself.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { createDb } from '@plimail/core';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiLogger } from '../src/logging.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../src/testing.ts';

describe.skipIf(!testDatabaseUrl())('a search nobody waits for (postgres)', () => {
  let t: TestDb;
  let made: ReturnType<typeof createDb>;
  let locker: pg.Client;
  let server: Server;
  let base = '';
  let cookie = '';
  const lines: Array<{ level: string; msg: string }> = [];

  beforeAll(async () => {
    t = await createTestDb();
    const url = new URL(testDatabaseUrl() as string);
    url.pathname = `/${(await t.pool.query('SELECT current_database() AS d')).rows[0].d}`;
    const log = createApiLogger({ logLevel: 'info' }, { write: (s) => void lines.push(JSON.parse(s)) });
    made = createDb({ databaseUrl: url.toString() }, log);
    locker = new pg.Client({ connectionString: url.toString() });
    await locker.connect();
    const deps = createTestDeps({}, made.db);
    deps.log = log;
    const { app } = createTestApp(deps);
    const user = (
      await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('s', 'x') RETURNING id`)
    ).rows[0].id;
    await t.pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'A', 'a@x.test')`,
      [user],
    );
    deps.users.add(user);
    cookie = await loginCookie(deps, { userId: user });
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as Server;
    await new Promise<void>((r) => (server.listening ? r() : server.once('listening', r)));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server?.closeAllConnections();
    server?.close();
    await locker?.end();
    await made?.db.destroy();
    await t?.close();
  });
  beforeEach(async () => {
    lines.length = 0;
    await locker.query('BEGIN; LOCK TABLE messages IN ACCESS EXCLUSIVE MODE');
  });
  afterEach(() => locker.query('ROLLBACK'));

  const get = (path: string, signal?: AbortSignal) => fetch(base + path, { headers: { cookie }, signal });
  /** Queries on `messages` waiting for the lock. */
  const held = async () =>
    (
      await locker.query(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted
        AND relation = 'messages'::regclass`)
    ).rows[0].n;

  it.each(['/api/search?q=facture', '/api/search?q=from:bob', '/api/search/contacts?q=bob'])(
    '%s stops in PostgreSQL when the connection closes, and the log says nothing',
    async (path) => {
      const gone = new AbortController();
      const res = get(path, gone.signal).catch((e) => e.name);
      await expect.poll(held).toBe(1);
      gone.abort();
      expect(await res).toBe('AbortError');
      await expect.poll(held, { timeout: 1_000 }).toBe(0);
      expect(lines.filter((l) => l.level !== 'info')).toEqual([]);
    },
  );

  it('a newer search of the same window ends the older one, not that of another window or of a phone', async () => {
    const older = get('/api/search?q=facture&window=tab1:list');
    const otherTab = get('/api/search?q=facture&window=tab2:list');
    const phone = get('/api/search?q=facture');
    await expect.poll(held).toBe(3);
    const newer = get('/api/search?q=factures&window=tab1:list');
    const res = await older;
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'A newer search took its place', code: 'search_replaced' });
    await expect.poll(held).toBe(3);
    await locker.query('COMMIT; BEGIN');
    expect((await Promise.all([otherTab, phone, newer])).map((r) => r.status)).toEqual([200, 200, 200]);
    expect(lines.filter((l) => l.level !== 'info')).toEqual([]);
  });
});
