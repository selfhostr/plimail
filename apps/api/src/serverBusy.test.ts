// A user whose slow requests hold all his database connections: the next one is answered 503 server_busy, never 500,
// whatever its route does with the failure, and it is one line in the log.
import { asUser, type Database, type DB, shareConnections } from '@plimail/core';
import { Hono } from 'hono';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppEnv } from './env.ts';
import { runForUser } from './guards.ts';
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

  it('leaves an answer that means something: a message that may have gone is never "busy, try again"', async () => {
    const pool = shared();
    const db: Database = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
    const deps = createTestDeps();
    const [user] = (
      await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('sender', 'x') RETURNING id`)
    ).rows;
    deps.users.add(user.id);
    const account = await deps.mailAccounts.store.insert(user.id, {
      name: 'Ana',
      sender_name: null,
      email_address: 'ana@example.test',
      color: '#000000',
      icon: null,
      protocol: 'imap',
      imap_host: 'imap.example.test',
      imap_port: 993,
      imap_tls: true,
      imap_skip_tls_verify: false,
      smtp_host: 'smtp.example.test',
      smtp_port: 587,
      smtp_tls: 'STARTTLS',
      auth_user: 'ana',
      auth_pass: 'secret',
      smtp_auth_user: null,
      smtp_auth_pass: null,
      signature: null,
      signature_enabled: false,
    });
    deps.sendTables.addFolders(account.id);
    // Each send also meets a query that finds no connection, as its bookkeeping may.
    let cut: Record<string, unknown> = {};
    deps.send.smtp = async () => async () => {
      await sql`SELECT 1`.execute(db).catch(() => {});
      throw Object.assign(new Error('Connection closed'), cut);
    };
    const { app } = createTestApp(deps);
    const cookie = await loginCookie(deps, { userId: user.id });
    const send = () =>
      app.request('/api/mail/send', {
        method: 'POST',
        headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: account.id, to: ['b@example.test'], subject: 's', body: 'b' }),
      });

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
    // cut after the body: it may have gone
    cut = { smtpStage: { mailFromSent: true, bodyStarted: true } };
    const maybe = await send();
    expect(maybe.status).toBe(500);
    expect(await maybe.json()).toMatchObject({ code: 'check_sent' });
    // cut before: it has not, and the failure has no more to say
    cut = { smtpStage: { mailFromSent: false, bodyStarted: false } };
    const not = await send();
    expect([not.status, await not.json()]).toEqual([
      503,
      { error: 'The server is busy, try again in a moment', code: 'server_busy' },
    ]);
    // refused by the mail server: its verdict, not "busy, try again"
    for (const [message, words] of [
      ['Message failed: 550 5.1.1 no such user', 'Message was rejected by the mail server.'],
      ['Message failed: 554 not here', 'Failed to send message. Please try again.'],
    ] as const) {
      cut = {
        message,
        responseCode: Number(message.slice(16, 19)),
        smtpStage: { mailFromSent: true, bodyStarted: false },
      };
      const refused = await send();
      expect([refused.status, await refused.json()]).toEqual([500, { error: words, code: 'not_sent' }]);
    }
    release();
    await Promise.all(holding);
  });

  it.each([
    [500, { error: 'x', code: 'backup_failed' }],
    [500, { error: 'x', sent: true }],
    [502, { error: 'the mail server refused' }],
    [503, { error: 'off', code: 'smtp_disabled' }],
    [504, { error: 'the mail server is slow', timeout: true }],
    [404, { error: 'gone' }],
  ])('leaves a %i %j', async (status, body) => {
    const pool = shared();
    const app = new Hono<AppEnv>();
    const deps = createTestDeps();
    app.use(async (c, next) => {
      c.set('deps', deps);
      await runForUser(c, 'u', next);
    });
    app.get('/', async (c) => {
      const all = await Promise.allSettled([1, 2, 3, 4].map(() => pool.connect()));
      expect(all.some((r) => r.status === 'rejected')).toBe(true);
      for (const r of all) if (r.status === 'fulfilled') r.value.release();
      return c.json(body, status as 500);
    });
    const res = await app.request('/');
    expect([res.status, await res.json()]).toEqual([status, body]);
  });
});
