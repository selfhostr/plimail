// The live path end to end, on the lab: a mail delivered by LMTP into Dovecot is synced by the real IMAP
// engine, pushed by apps/api over /ws, applied to the cache by `applyEvent`, and shows up in the message
// list that is on screen (an observed query), with no refetch asked by the test: no reload.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { hashPassword } from '@plimail/api/src/auth/password.ts';
import { createTestDb, type TestDb } from '@plimail/api/src/testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '@plimail/api/src/testing.ts';
import { PgUserDirectory } from '@plimail/api/src/users.ts';
import type { WsServerEvent } from '@plimail/contract';
import { createLogger, encrypt } from '@plimail/core';
import { createMailEngine, type ImapMailEngine } from '@plimail/imap';
import { deliver, lab, labUser } from '@plimail/lab';
import { QueryClient, QueryObserver } from '@tanstack/query-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  applyEvent,
  createClient,
  createWsManager,
  route,
  type WebSocketLike,
  type WsManager,
} from '../src/index.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const PASSWORD = 'password-123';
const lease = labUser('client-live');
const log = createLogger({ logLevel: 'silent' });

describe.skipIf(!url)('live updates against apps/api and the lab', () => {
  let testDb: TestDb;
  let deps: TestDeps;
  let engine: ImapMailEngine;
  let server: ReturnType<typeof serve>;
  let base = '';
  let accountId = '';
  let manager: WsManager | undefined;

  beforeAll(async () => {
    testDb = await createTestDb();
    const { db } = testDb;
    deps = createTestDeps({}, db);
    // One user directory for the routes and the hub, as main.ts wires it. The hub keeps the directory it
    // was built with, so the Postgres one goes behind that object rather than replacing it: a hub left on
    // the empty in-memory one refuses alice's socket (1008) on every reconnect, and the list then only
    // catches up through the reconnect's refetch, never through `new_messages`.
    const users = new PgUserDirectory(db, log);
    deps.users.find = (id) => users.find(id);
    deps.users.touchLastSeen = (id) => users.touchLastSeen(id);
    engine = createMailEngine({
      db,
      config: { encryptionKey: TEST_ENCRYPTION_KEY },
      log,
      // The lab serves plain IMAP on a private address.
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      bus: deps.bus,
      env: {},
    });
    (deps as { engine: unknown }).engine = engine;
    const { app } = createTestApp(deps);

    const user = await db
      .insertInto('users')
      .values({ username: 'alice', password_hash: await hashPassword(PASSWORD) })
      .returning('id')
      .executeTakeFirstOrThrow();
    const account = await db
      .insertInto('email_accounts')
      .values({
        user_id: user.id,
        name: 'Lab',
        email_address: `${lease.user}@lab.test`,
        imap_host: lab.host,
        imap_port: lab.imap.port,
        imap_tls: false,
        auth_user: lease.user,
        auth_pass: encrypt(lab.password, TEST_ENCRYPTION_KEY),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    accountId = account.id;

    deps.hub.relay(deps.bus);
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    deps.hub.attach(server as never);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await engine.start(accountId);
    await vi.waitFor(() => expect(engine.health(accountId).idling).toBe(true), {
      timeout: 20_000,
      interval: 50,
    });
  }, 60_000);

  afterAll(async () => {
    manager?.stop();
    await engine?.shutdown();
    deps?.hub.closeAll(1001, 'Shutting down', 0);
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await testDb?.close();
    await lease.dispose();
  });

  it('a mail delivered by LMTP appears in the list on screen without a reload', {
    timeout: 120_000,
  }, async () => {
    // Node's fetch with a cookie jar, as the browser sends the session cookie.
    const jar = new Map<string, string>();
    const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const api = createClient({
      baseUrl: base,
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (jar.size) headers.set('Cookie', cookie());
        const res = await fetch(input, { ...init, headers });
        for (const c of res.headers.getSetCookie()) {
          const pair = c.split(';')[0] as string;
          jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
        }
        return res;
      },
    });
    await api.call(route('auth.login'), { body: { username: 'alice', password: PASSWORD } });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const query = { accountId, folder: 'INBOX' };
    const list = new QueryObserver(qc, {
      queryKey: ['mail.listMessages', query],
      queryFn: ({ signal }) => api.call(route('mail.listMessages'), { query }, { signal }),
      staleTime: Number.POSITIVE_INFINITY,
    });
    const off = list.subscribe(() => {});
    const subjects = () => (list.getCurrentResult().data?.messages ?? []).map((m) => m.subject);
    await expect.poll(() => list.getCurrentResult().isSuccess).toBe(true);
    const fetchesBefore = qc.getQueryState(['mail.listMessages', query])?.dataUpdateCount ?? 0;

    const events: WsServerEvent[] = [];
    const invalid: string[] = [];
    const statuses: string[] = [];
    let opened!: () => void;
    const open = new Promise<void>((r) => {
      opened = r;
    });
    manager = createWsManager({
      url: `${base.replace('http', 'ws')}/ws`,
      createSocket: (u) =>
        new WebSocket(u, {
          headers: { Cookie: cookie(), Origin: deps.config.appUrl ?? '' },
        }) as never as WebSocketLike,
      onEvent: (e) => {
        events.push(e);
        void applyEvent(qc, e);
      },
      invalidateAll: () => void qc.invalidateQueries(),
      onInvalidFrame: (_raw, reason) => invalid.push(reason),
      onStatus: (s) => {
        statuses.push(s);
        if (s === 'open') opened();
      },
    });
    manager.start();
    await open;

    const subject = `live ${randomBytes(4).toString('hex')}`;
    await deliver(
      lease.user,
      [
        `Message-ID: <${randomBytes(8).toString('hex')}@lab.test>`,
        'From: Bob <bob@lab.test>',
        `To: ${lease.user}@lab.test`,
        `Subject: ${subject}`,
        `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Hello',
        '',
      ].join('\r\n'),
    );

    // IDLE usually brings it within a second; when the server's EXISTS is missed, the next sync tick
    // (60 s, the engine's default interval) does. Either way the client must show it with no reload.
    await expect.poll(subjects, { timeout: 75_000, interval: 100 }).toContain(subject);
    const news = events.find((e) => e.type === 'new_messages');
    expect(news).toMatchObject({ accountId, folder: 'INBOX' });
    expect(qc.getQueryState(['mail.listMessages', query])?.dataUpdateCount).toBeGreaterThan(fetchesBefore);
    expect(invalid).toEqual([]);
    // The socket stayed up: the mail came over it, not through a reconnect's catch-up.
    expect(statuses).toEqual(['connecting', 'open']);
    off();
  });
});
