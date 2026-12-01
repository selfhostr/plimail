// The client against the real apps/api, in process: Hono app on a real HTTP port, the WebSocket hub, a
// PGlite database with the production schema (or PLIMAIL_TEST_DATABASE_URL), and the API's fake engine.
// Login → list folders → an engine event pushed over /ws → the client's cache invalidated → refetch.
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { hashPassword } from '@plimail/api/src/auth/password.ts';
import { bridgeEngineToBus } from '@plimail/api/src/engineBridge.ts';
import { createTestDb, type TestDb } from '@plimail/api/src/testing/db.ts';
import { createTestApp, createTestDeps, type TestDeps } from '@plimail/api/src/testing.ts';
import { PgUserDirectory } from '@plimail/api/src/users.ts';
import type { WsServerEvent } from '@plimail/contract';
import { createLogger } from '@plimail/core';
import { QueryClient } from '@tanstack/query-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  AuthError,
  applyEvent,
  createApiClient,
  createWsClient,
  type FetchLike,
  invalidateAll,
  queryOptionsFor,
  routes,
  type WebSocketLike,
} from '../src/index.ts';

const PASSWORD = 'password-123';

let testDb: TestDb;
let deps: TestDeps;
let server: ReturnType<typeof serve>;
let base: string;
let userId: string;
let accountId: string;

beforeAll(async () => {
  testDb = await createTestDb();
  const { db } = testDb;
  deps = createTestDeps({}, db);
  (deps as { users: unknown }).users = new PgUserDirectory(db, createLogger({ logLevel: 'silent' }));
  const { app } = createTestApp(deps);

  const user = await db
    .insertInto('users')
    .values({ username: 'alice', password_hash: await hashPassword(PASSWORD) })
    .returning('id')
    .executeTakeFirstOrThrow();
  userId = user.id;
  const account = await db
    .insertInto('email_accounts')
    .values({ user_id: userId, name: 'Lab', email_address: 'alice@lab.test' })
    .returning('id')
    .executeTakeFirstOrThrow();
  accountId = account.id;
  await db
    .insertInto('folders')
    .values([
      { account_id: accountId, path: 'INBOX', name: 'INBOX' },
      { account_id: accountId, path: 'Archive', name: 'Archive' },
    ])
    .execute();

  bridgeEngineToBus(
    deps.engine,
    (u, e) => deps.bus.publish(u, e),
    (id) => (id === accountId ? userId : undefined),
  );
  deps.hub.relay(deps.bus);
  server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  deps.hub.attach(server as never);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  deps?.hub.closeAll(1001, 'Shutting down', 0);
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  await testDb?.close();
});

/** Node's fetch with a cookie jar: what the browser does for `credentials: 'include'`. */
function browserFetch(): { fetch: FetchLike; cookie: () => string } {
  const jar = new Map<string, string>();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const fetchFn: FetchLike = async (url, init) => {
    const headers: Record<string, string> = { ...init.headers };
    if (jar.size) headers.Cookie = cookie();
    const res = await fetch(url, { method: init.method, headers, body: init.body, signal: init.signal });
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0] as string;
      const eq = pair.indexOf('=');
      jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return res;
  };
  return { fetch: fetchFn, cookie };
}

describe('client against apps/api', () => {
  it('login → folders → WS event → cache refetch', async () => {
    const browser = browserFetch();
    const api = createApiClient({ baseUrl: base, fetch: browser.fetch });

    await expect(api.call(routes.auth.me)).rejects.toBeInstanceOf(AuthError);

    const login = await api.call(routes.auth.login, { body: { username: 'alice', password: PASSWORD } });
    expect(login).toMatchObject({ user: { username: 'alice' } });
    const me = await api.call(routes.auth.me);
    expect(me.user.id).toBe(userId);

    const qc = new QueryClient();
    const foldersQuery = queryOptionsFor(api, routes.mail.listFolders, { params: { id: accountId } });
    const folders = await qc.fetchQuery(foldersQuery);
    expect(folders.map((f) => f.path)).toEqual(['Archive', 'INBOX']);
    const foldersState = () => qc.getQueryCache().find({ queryKey: foldersQuery.queryKey })?.state;
    expect(foldersState()?.isInvalidated).toBe(false);

    const received: WsServerEvent[] = [];
    const warnings: string[] = [];
    const ws = createWsClient({
      url: `${base.replace('http', 'ws')}/ws`,
      createSocket: (url) =>
        new WebSocket(url, {
          headers: { Cookie: browser.cookie(), Origin: deps.config.appUrl ?? '' },
        }) as unknown as WebSocketLike,
      log: { warn: (m) => warnings.push(m) },
    });
    ws.onEvent((e) => {
      received.push(e);
      void applyEvent(qc, e);
    });
    ws.onReconnected(() => void invalidateAll(qc));
    const opened = new Promise<void>((resolve) => ws.onState((s) => s.status === 'open' && resolve()));
    ws.start();
    await opened;

    // The engine's folder sync, started through the API, comes back over the socket.
    const synced = new Promise<void>((resolve) => ws.on('folders_synced', () => resolve()));
    await expect(api.call(routes.mail.syncFolders, { body: { accountId } })).resolves.toEqual({ ok: true });
    await synced;
    expect(received.map((e) => e.type)).toContain('folders_synced');
    expect(warnings).toEqual([]);

    // The event invalidated that account's folders; a new folder shows up on the next fetch.
    await expect.poll(() => foldersState()?.isInvalidated).toBe(true);
    await testDb.db
      .insertInto('folders')
      .values({ account_id: accountId, path: 'Sent', name: 'Sent' })
      .execute();
    expect((await qc.fetchQuery(foldersQuery)).map((f) => f.path)).toEqual(['Archive', 'INBOX', 'Sent']);

    // Server restart closes the socket: the client reconnects and asks for a full refetch.
    const reconnected = new Promise<void>((resolve) => ws.onReconnected(() => resolve()));
    deps.hub.closeAll(1012, 'Restarting', 0);
    deps.hub.relay(deps.bus);
    await reconnected;
    expect(foldersState()?.isInvalidated).toBe(true);
    ws.stop();

    await api.call(routes.auth.logout);
    await expect(api.call(routes.auth.me)).rejects.toBeInstanceOf(AuthError);
  });
});
