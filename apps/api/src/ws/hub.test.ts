import { createServer, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import type { EngineEvent } from '@plimail/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { WS_FRAME_LIMIT, WS_STALE_MS, type WsHub } from './hub.ts';

type Opened = { ws: WebSocket; frames: unknown[]; closed: Promise<{ code: number; reason: string }> };

const servers: Server[] = [];
const hubs: WsHub[] = [];
afterEach(async () => {
  for (const h of hubs.splice(0)) for (const ws of h.wss.clients) ws.terminate();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

async function start(
  deps: TestDeps = createTestDeps(),
): Promise<{ deps: TestDeps; hub: WsHub; url: string }> {
  const server = createServer((_req, res) => res.end());
  servers.push(server);
  // The signed-in users of these tests; the hub refuses a session whose user row is gone.
  for (const id of ['u1', 'u9', 'a', 'b']) if (!(await deps.users.find(id))) deps.users.add(id);
  hubs.push(deps.hub);
  deps.hub.attach(server);
  deps.hub.relay(deps.bus);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { deps, hub: deps.hub, url: `ws://127.0.0.1:${port}` };
}

function open(url: string, headers: Record<string, string> = {}): Opened {
  const ws = new WebSocket(url, { headers });
  const frames: unknown[] = [];
  ws.on('message', (d) => frames.push(JSON.parse(d.toString())));
  ws.on('error', () => {});
  const closed = new Promise<{ code: number; reason: string }>((r) =>
    ws.on('close', (code, reason) => r({ code, reason: reason.toString() })),
  );
  return { ws, frames, closed };
}

async function until(check: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function connected(url: string, cookie: string): Promise<Opened> {
  const o = open(`${url}/ws`, { cookie });
  await until(() => o.frames.length > 0);
  expect(o.frames[0]).toEqual({ type: 'connected' });
  return o;
}

describe('WsHub handshake', () => {
  it('refuses a socket without a signed-in session with 1008 Unauthorized', async () => {
    const { url, deps } = await start();
    expect(await open(`${url}/ws`).closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    const pending = await loginCookie(deps, { pendingUserId: 'u1' });
    expect(await open(`${url}/ws`, { cookie: pending }).closed).toEqual({
      code: 1008,
      reason: 'Unauthorized',
    });
  });

  it('refuses a socket opened for another user than the session’s (`?uid=`, switched in another tab)', async () => {
    const { url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'u1' });
    expect(await open(`${url}/ws?uid=u9`, { cookie }).closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    const o = open(`${url}/ws?uid=u1`, { cookie });
    await until(() => o.frames.length > 0);
    expect(o.frames[0]).toEqual({ type: 'connected' });
    o.ws.close();
  });

  it('refuses a locked session with 1008 Locked', async () => {
    const { url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'u1', locked: true });
    expect(await open(`${url}/ws`, { cookie }).closed).toEqual({ code: 1008, reason: 'Locked' });
  });

  it('refuses a foreign origin with 1008 Forbidden, before the session', async () => {
    const { url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'u1' });
    const o = open(`${url}/ws`, { cookie, Origin: 'https://evil.example' });
    expect(await o.closed).toEqual({ code: 1008, reason: 'Forbidden' });
    const same = await connected(url, cookie);
    same.ws.close();
  });

  it('refuses any browser origin in production without APP_URL', async () => {
    const deps = createTestDeps({ appUrl: null, production: true });
    const { url } = await start(deps);
    const cookie = await loginCookie(deps, { userId: 'u1' });
    const o = open(`${url}/ws`, { cookie, Origin: 'http://localhost:3000' });
    expect(await o.closed).toEqual({ code: 1008, reason: 'Forbidden' });
  });

  it('answers 1011 when the session store fails, so the browser retries', async () => {
    const deps = createTestDeps();
    deps.sessions.get = async () => {
      throw new Error('db down');
    };
    const { url } = await start(deps);
    const o = open(`${url}/ws`, { cookie: await loginCookie(deps, { userId: 'u1' }) });
    expect(await o.closed).toEqual({ code: 1011, reason: 'Session unavailable' });
  });

  it('only upgrades /ws', async () => {
    const { url, deps } = await start();
    const o = open(`${url}/other`, { cookie: await loginCookie(deps, { userId: 'u1' }) });
    const err = await new Promise<Error>((r) => o.ws.on('error', r));
    expect(err.message).toMatch(/404/);
  });

  it.each(['//', '//[', '//a:b', '/%', '*', '/ws?uid=%', 'http://', '//ws'])(
    'refuses an upgrade on the target %j without a throw, and goes on serving',
    async (target) => {
      const { url, deps } = await start();
      const thrown = vi.fn();
      process.on('uncaughtException', thrown);
      process.on('unhandledRejection', thrown);
      try {
        const { hostname, port } = new URL(url);
        const upgrade = (end: 'read' | 'reset') =>
          new Promise<string>((resolve) => {
            const socket = connect(Number(port), hostname, () => {
              socket.write(
                `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
              );
              if (end === 'reset') setImmediate(() => socket.resetAndDestroy());
            });
            let got = '';
            socket.on('data', (d) => {
              got += d.toString('latin1');
              if (got.includes('\r\n\r\n')) socket.destroy();
            });
            socket.on('error', () => {});
            socket.on('close', () => resolve(got));
          });
        const answer = await upgrade('read');
        expect(answer).toMatch(target.startsWith('/ws?') ? /^HTTP\/1\.1 101/ : /^HTTP\/1\.1 40[04]/);
        for (let i = 0; i < 20; i++) await upgrade('reset');
        const o = await connected(url, await loginCookie(deps, { userId: 'u1' }));
        o.ws.close();
        expect(thrown).not.toHaveBeenCalled();
      } finally {
        process.off('uncaughtException', thrown);
        process.off('unhandledRejection', thrown);
      }
    },
  );

  it('answers ping with pong and ignores everything else', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'u1' }));
    o.ws.send('not json');
    o.ws.send(JSON.stringify({ type: 'subscribe' }));
    o.ws.send(JSON.stringify({ type: 'ping' }));
    await until(() => o.frames.length === 2);
    expect(o.frames[1]).toEqual({ type: 'pong' });
    o.ws.close();
  });

  it('closes on a client frame over 16 KiB', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'u1' }));
    o.ws.send('x'.repeat(16 * 1024 + 1));
    expect((await o.closed).code).toBe(1009);
  });

  it('starts the accounts of the user once the socket is authenticated', async () => {
    const started: string[] = [];
    const deps = createTestDeps();
    const { WsHub: Hub } = await import('./hub.ts');
    deps.hub = new Hub({
      sessions: deps.sessions,
      sessionSecret: deps.config.sessionSecret,
      appUrl: deps.config.appUrl,
      production: false,
      log: deps.log,
      onConnect: async (userId) => {
        started.push(userId);
      },
    });
    const { url } = await start(deps);
    const o = await connected(url, await loginCookie(deps, { userId: 'u9' }));
    expect(started).toEqual(['u9']);
    o.ws.close();
  });
});

describe('WsHub delivery', () => {
  it('relays bus events to every socket of that user and to nobody else', async () => {
    const { url, deps } = await start();
    const a1 = await connected(url, await loginCookie(deps, { userId: 'a' }));
    const a2 = await connected(url, await loginCookie(deps, { userId: 'a' }));
    const b = await connected(url, await loginCookie(deps, { userId: 'b' }));
    deps.bus.publish('a', { type: 'exists_hint', accountId: 'acc1', delta: 1 });
    deps.bus.publish('a', { type: 'folders_synced', accountId: 'acc1' });
    deps.bus.publish('a', {
      type: 'account_error',
      accountId: 'acc1',
      error: 'Authentication failed',
      code: 'auth_failed',
    });
    await until(() => a1.frames.length === 3 && a2.frames.length === 3);
    expect(a1.frames.slice(1)).toEqual([
      { type: 'folders_synced', accountId: 'acc1' },
      { type: 'account_error', accountId: 'acc1', error: 'Authentication failed', code: 'auth_failed' },
    ]);
    await new Promise((r) => setTimeout(r, 20));
    expect(b.frames).toEqual([{ type: 'connected' }]);
    for (const o of [a1, a2, b]) o.ws.close();
  });

  it('coalesces folder_counts per account', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    for (let i = 0; i < 3; i++) deps.bus.publish('a', { type: 'folder_counts', accountId: 'acc1' });
    deps.bus.publish('a', { type: 'folder_counts', accountId: 'acc2' });
    await until(() => o.frames.length === 3);
    await new Promise((r) => setTimeout(r, 30));
    expect(o.frames.slice(1)).toEqual([
      { type: 'folder_counts', accountId: 'acc1' },
      { type: 'folder_counts', accountId: 'acc2' },
    ]);
    o.ws.close();
  });

  it('sends frames from routes with send()', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    deps.hub.send('a', { type: 'message_flags', changes: [{ id: 'm1', is_read: true }] });
    await until(() => o.frames.length === 2);
    expect(o.frames[1]).toEqual({ type: 'message_flags', changes: [{ id: 'm1', is_read: true }] });
    o.ws.close();
  });
});

describe('WsHub limits of one socket', () => {
  it('cuts a client that stopped reading, and goes on serving the others', async () => {
    const { url, deps } = await start();
    const stalled = await connected(url, await loginCookie(deps, { userId: 'a' }, 's1'));
    const reading = await connected(url, await loginCookie(deps, { userId: 'a' }, 's2'));
    stalled.ws.pause();
    const error = 'x'.repeat(200_000);
    // Forty megabytes: far more than the system keeps for a connection by itself.
    for (let i = 0; i < 200 && deps.hub.count('a') === 2; i++) {
      deps.hub.send('a', { type: 'account_error', accountId: 'acc1', error });
      await until(() => reading.frames.length === i + 2, 5000);
    }
    await until(() => deps.hub.count('a') === 1);
    expect(deps.hub.onlineUsers()).toEqual(['a']);
    reading.ws.close();
  });

  it.each([
    ['frames', (ws: WebSocket) => ws.send(JSON.stringify({ type: 'ping' }))],
    ['pings of the protocol', (ws: WebSocket) => ws.ping()],
  ])('closes a socket that sends too many %s', async (_name, one) => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    for (let i = 0; i < WS_FRAME_LIMIT.max; i++) one(o.ws);
    o.ws.send(JSON.stringify({ type: 'activity', visible: true }));
    expect(await o.closed).toEqual({ code: 1008, reason: 'Too many frames' });
    expect(o.frames.length).toBeLessThanOrEqual(WS_FRAME_LIMIT.max + 1);
  });

  it.each([
    ['logged out', 'Unauthorized', (hub: WsHub) => hub.closeSession('s1', 'Unauthorized')],
    ['locked', 'Locked', (hub: WsHub) => hub.closeSession('s1', 'Locked')],
    ['revoked with the others of its user', 'Unauthorized', (hub: WsHub) => hub.closeUser('a', 's2')],
  ])('refuses a socket whose session is %s while it is looked up', async (_name, reason, end) => {
    const { url, deps } = await start();
    const find = deps.users.find.bind(deps.users);
    let go = () => {};
    const gate = new Promise<void>((r) => {
      go = r;
    });
    const asked = vi.fn();
    deps.users.find = async (id) => {
      asked();
      const user = await find(id);
      await gate;
      return user;
    };
    const o = open(`${url}/ws`, { cookie: await loginCookie(deps, { userId: 'a' }, 's1') });
    await until(() => asked.mock.calls.length > 0);
    end(deps.hub);
    await new Promise((r) => setImmediate(r));
    go();
    await until(() => o.frames.length > 0 || o.ws.readyState === WebSocket.CLOSED);
    expect(o.frames).toEqual([]);
    expect(await o.closed).toEqual({ code: 1008, reason });
  });
});

describe('WsHub presence (team chat)', () => {
  it('tells the first socket of a user and the close of their last one, nothing in between', async () => {
    const { url, deps } = await start();
    const seen: Array<[string, boolean]> = [];
    const off = deps.hub.onPresence((userId, online) => seen.push([userId, online]));
    deps.hub.onPresence(() => {
      throw new Error('a broken listener');
    });
    const one = await connected(url, await loginCookie(deps, { userId: 'a' }, 's1'));
    const two = await connected(url, await loginCookie(deps, { userId: 'a' }, 's2'));
    expect(seen).toEqual([['a', true]]);
    expect(deps.hub.onlineUsers()).toEqual(['a']);
    one.ws.close();
    await one.closed;
    await until(() => deps.hub.count('a') === 1);
    expect(seen).toEqual([['a', true]]);
    two.ws.close();
    await until(() => seen.length === 2);
    expect(seen).toEqual([
      ['a', true],
      ['a', false],
    ]);
    expect(deps.hub.onlineUsers()).toEqual([]);
    off();
    const three = await connected(url, await loginCookie(deps, { userId: 'a' }, 's3'));
    expect(seen).toHaveLength(2);
    three.ws.close();
  });
});

describe('WsHub activity (chat pushes, specs/ws.md#activity)', () => {
  const CONV = 'c1';
  /** Sends frames, then a ping, and waits for its pong: the frames before it were handled. */
  async function tell(o: Opened, ...frames: unknown[]): Promise<void> {
    for (const f of frames) o.ws.send(JSON.stringify(f));
    const pongs = o.frames.filter((f) => (f as { type: string }).type === 'pong').length;
    o.ws.send(JSON.stringify({ type: 'ping' }));
    await until(() => o.frames.filter((f) => (f as { type: string }).type === 'pong').length > pongs);
  }

  it('an open socket alone, hidden or from an older client, holds nothing back', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    expect(deps.hub.chatAttention('a', CONV)).toBeNull();
    await tell(o, { type: 'activity', visible: false, conversationId: CONV });
    expect(deps.hub.chatAttention('a', CONV)).toBeNull();
    expect(deps.hub.chatAttention('nobody', CONV)).toBeNull();
    o.ws.close();
  });

  it('active on a visible page for 2 minutes, then away; no answer to an activity', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    await tell(o, { type: 'activity', visible: true });
    expect(o.frames.map((f) => (f as { type: string }).type)).toEqual(['connected', 'pong']);
    const t = Date.now();
    expect(deps.hub.chatAttention('a', CONV, t)).toBe('active');
    expect(deps.hub.chatAttention('a', CONV, t + 119_000)).toBe('active');
    expect(deps.hub.chatAttention('a', CONV, t + 121_000)).toBeNull();
    expect(deps.hub.chatAttention('b', CONV, t)).toBeNull();
    await tell(o, { type: 'activity', visible: false });
    expect(deps.hub.chatAttention('a', CONV)).toBeNull();
    o.ws.close();
  });

  it('the conversation open on a visible page is told apart from the others, for 2 minutes', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    await tell(o, { type: 'activity', visible: true, conversationId: CONV });
    const t = Date.now();
    expect(deps.hub.chatAttention('a', CONV, t + 119_000)).toBe('foreground');
    expect(deps.hub.chatAttention('a', 'c2', t + 119_000)).toBe('active');
    expect(deps.hub.chatAttention('a', CONV, t + 121_000)).toBeNull();
    // the conversation closed (another page): back to the plain activity rule
    await tell(o, { type: 'activity', visible: true, conversationId: null });
    expect(deps.hub.chatAttention('a', CONV)).toBe('active');
    o.ws.close();
  });

  it('sends a push only to the pages that show the notifications themselves, one id for the tabs of a browser', async () => {
    const { url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'a' }, 's1');
    const [one, two] = [await connected(url, cookie), await connected(url, cookie)];
    const other = await connected(url, await loginCookie(deps, { userId: 'a' }, 's2'));
    const stranger = await connected(url, await loginCookie(deps, { userId: 'b' }, 's3'));
    const pushes = (o: Opened) => o.frames.filter((f) => (f as { type: string }).type === 'push');
    await tell(other, { type: 'activity', visible: false });
    await tell(stranger, { type: 'activity', visible: false, notify: true });
    expect(deps.hub.wantsPush('a')).toBe(false);
    expect(deps.hub.sendPush('a', { title: 'x' })).toBe(0);
    await tell(one, { type: 'activity', visible: false, notify: true });
    await tell(two, { type: 'activity', visible: false, notify: true });
    expect(deps.hub.wantsPush('a')).toBe(true);
    // Two tabs, one browser.
    expect(deps.hub.sendPush('a', { title: 'x' })).toBe(1);
    await until(() => pushes(one).length === 1 && pushes(two).length === 1);
    expect(pushes(one)[0]).toEqual({ type: 'push', id: expect.any(String), payload: { title: 'x' } });
    expect(pushes(two)).toEqual(pushes(one));
    await tell(other);
    await tell(stranger);
    expect([...pushes(other), ...pushes(stranger)]).toEqual([]);
    // Web Push works there again.
    await tell(one, { type: 'activity', visible: false });
    await tell(two, { type: 'activity', visible: true });
    expect(deps.hub.wantsPush('a')).toBe(false);
    for (const o of [one, two, other, stranger]) o.ws.close();
  });

  it('over all sockets: a background tab does not silence, a visible one does, until it closes', async () => {
    const { url, deps } = await start();
    const hidden = await connected(url, await loginCookie(deps, { userId: 'a' }, 's1'));
    const shown = await connected(url, await loginCookie(deps, { userId: 'a' }, 's2'));
    await tell(hidden, { type: 'activity', visible: false });
    expect(deps.hub.chatAttention('a', CONV)).toBeNull();
    await tell(shown, { type: 'activity', visible: true, conversationId: 'c2' });
    expect(deps.hub.chatAttention('a', CONV)).toBe('active');
    shown.ws.close();
    await until(() => deps.hub.count('a') === 1);
    expect(deps.hub.chatAttention('a', CONV)).toBeNull();
    hidden.ws.close();
  });

  it('ignores an activity that does not match the contract', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    await tell(
      o,
      { type: 'activity' },
      { type: 'activity', visible: 'yes' },
      { type: 'activity', visible: true, conversationId: 'x'.repeat(65) },
    );
    expect(deps.hub.chatAttention('a', CONV)).toBeNull();
    o.ws.close();
  });
});

describe('WsHub server-initiated close', () => {
  it('closes the sockets of one session on logout or lock', async () => {
    const { url, deps } = await start();
    const mine = await connected(url, await loginCookie(deps, { userId: 'a' }, 'sess-1'));
    const other = await connected(url, await loginCookie(deps, { userId: 'a' }, 'sess-2'));
    deps.hub.closeSession('sess-1', 'Locked');
    expect(await mine.closed).toEqual({ code: 1008, reason: 'Locked' });
    expect(other.ws.readyState).toBe(WebSocket.OPEN);
    other.ws.close();
  });

  it('closes every socket of a user except the kept session', async () => {
    const { url, deps } = await start();
    const kept = await connected(url, await loginCookie(deps, { userId: 'a' }, 'keep'));
    const gone = await connected(url, await loginCookie(deps, { userId: 'a' }, 'gone'));
    const stranger = await connected(url, await loginCookie(deps, { userId: 'b' }, 'b1'));
    deps.hub.closeUser('a', 'keep');
    expect(await gone.closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    expect(kept.ws.readyState).toBe(WebSocket.OPEN);
    expect(stranger.ws.readyState).toBe(WebSocket.OPEN);
    await until(() => deps.hub.count('a') === 1);
    kept.ws.close();
    stranger.ws.close();
  });

  it('closes everything on shutdown with 1001', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    deps.hub.closeAll(1001, 'Shutting down');
    expect(await o.closed).toEqual({ code: 1001, reason: 'Shutting down' });
  });
});

describe('INV-22: no live mail on a socket without a valid, unlocked session', () => {
  const newMail: EngineEvent = {
    type: 'new_messages',
    accountId: 'acc',
    folder: 'INBOX',
    messages: [],
    count: 0,
    alertMessages: [],
    alertCount: 0,
  };

  it('INV-22: a refused socket gets no frame, not even an event published while it was refused', async () => {
    const failing = createTestDeps();
    failing.sessions.get = async () => {
      throw new Error('db down');
    };
    const cases: Array<[string, () => Promise<{ o: Opened; deps: TestDeps }>, number]> = [
      [
        'no cookie',
        async () => {
          const { url, deps } = await start();
          return { o: open(`${url}/ws`), deps };
        },
        1008,
      ],
      [
        'locked',
        async () => {
          const { url, deps } = await start();
          const cookie = await loginCookie(deps, { userId: 'u1', locked: true });
          return { o: open(`${url}/ws`, { cookie }), deps };
        },
        1008,
      ],
      [
        'foreign origin',
        async () => {
          const { url, deps } = await start();
          const cookie = await loginCookie(deps, { userId: 'u1' });
          return { o: open(`${url}/ws`, { cookie, Origin: 'https://evil.example' }), deps };
        },
        1008,
      ],
      [
        'session store down',
        async () => {
          const { url, deps } = await start(failing);
          const cookie = await loginCookie(deps, { userId: 'u1' });
          return { o: open(`${url}/ws`, { cookie }), deps };
        },
        1011,
      ],
    ];
    for (const [name, make, code] of cases) {
      const { o, deps } = await make();
      // the upgrade is complete, the hub is still deciding about the session
      await new Promise<void>((r) => o.ws.once('open', () => r()));
      deps.bus.publish('u1', newMail);
      deps.hub.send('u1', { type: 'sync_complete', accountId: 'acc' });
      const closed = await o.closed;
      expect(closed.code, name).toBe(code);
      expect(o.frames, name).toEqual([]);
      expect(deps.hub.count(), name).toBe(0);
    }
  });

  it('INV-22: a session locked after the upgrade stops receiving mail', async () => {
    const { url, deps } = await start();
    const mine = await connected(url, await loginCookie(deps, { userId: 'u1' }, 'sess'));
    const { app } = createTestApp(deps);
    deps.users.add('u1');
    const lock = await app.request('/api/auth/lock', {
      method: 'POST',
      headers: {
        'X-Requested-With': 'Plimail',
        'Content-Type': 'application/json',
        Cookie: await cookieOf(deps, 'sess'),
      },
      body: '{}',
    });
    expect(lock.status).toBe(200);
    expect(await mine.closed).toEqual({ code: 1008, reason: 'Locked' });
    deps.bus.publish('u1', newMail);
    await new Promise((r) => setTimeout(r, 30));
    expect(mine.frames).toEqual([{ type: 'connected' }]);
  });

  it('INV-22: logging out closes the sockets of that session only', async () => {
    const { url, deps } = await start();
    const out = await connected(url, await loginCookie(deps, { userId: 'u1' }, 'out'));
    const other = await connected(url, await loginCookie(deps, { userId: 'u1' }, 'other'));
    const { app } = createTestApp(deps);
    deps.users.add('u1');
    const res = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: {
        'X-Requested-With': 'Plimail',
        'Content-Type': 'application/json',
        Cookie: await cookieOf(deps, 'out'),
      },
      body: '{}',
    });
    expect(res.status).toBe(200);
    expect(await out.closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    expect(other.ws.readyState).toBe(WebSocket.OPEN);
    other.ws.close();
  });

  it('INV-22: events reach only the sockets of the user they concern', async () => {
    const { url, deps } = await start();
    const a1 = await connected(url, await loginCookie(deps, { userId: 'a' }));
    const a2 = await connected(url, await loginCookie(deps, { userId: 'a' }));
    const b = await connected(url, await loginCookie(deps, { userId: 'b' }));
    deps.bus.publish('a', newMail);
    deps.hub.send('a', { type: 'sync_complete', accountId: 'acc' });
    await until(() => a1.frames.length === 3 && a2.frames.length === 3);
    await new Promise((r) => setTimeout(r, 30));
    expect(b.frames).toEqual([{ type: 'connected' }]);
    for (const o of [a1, a2, b]) o.ws.close();
  });

  it('INV-22: a user whose sessions are all ended loses every socket', async () => {
    const { url, deps } = await start();
    const s1 = await connected(url, await loginCookie(deps, { userId: 'a' }, 's1'));
    const s2 = await connected(url, await loginCookie(deps, { userId: 'a' }, 's2'));
    deps.hub.closeUser('a');
    expect((await s1.closed).code).toBe(1008);
    expect((await s2.closed).code).toBe(1008);
  });

  it('INV-22: a client frame over 16 KiB, or in several fragments, closes the socket unparsed', async () => {
    const { url, deps } = await start();
    const big = await connected(url, await loginCookie(deps, { userId: 'u1' }));
    big.ws.send(JSON.stringify({ type: 'ping', pad: 'x'.repeat(20 * 1024) }));
    expect((await big.closed).code).toBe(1009);
    expect(big.frames).toEqual([{ type: 'connected' }]);

    const split = await connected(url, await loginCookie(deps, { userId: 'u1' }));
    split.ws.send(JSON.stringify({ type: 'ping' }), { fin: false });
    split.ws.send('', { fin: true });
    expect([1002, 1008, 1009]).toContain((await split.closed).code);
    expect(split.frames).toEqual([{ type: 'connected' }]);
  });
});

/** The cookie header of a session already stored under `id`. */
async function cookieOf(deps: TestDeps, id: string): Promise<string> {
  const stored = deps.sessions.sessions.get(id);
  if (!stored) throw new Error(`no session ${id}`);
  return loginCookie(deps, stored.data, id);
}

describe('WsHub session re-check (security audit, findings 1 and 9)', () => {
  it('refuses a session revoked by a password change, though its row is still there', async () => {
    const { url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'a' }, 'old');
    deps.users.bumpEpoch('a');
    expect(await open(`${url}/ws`, { cookie }).closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    const fresh = await connected(url, await loginCookie(deps, { userId: 'a', sessionEpoch: 1 }, 'new'));
    fresh.ws.close();
  });

  it('refuses a session whose user is gone', async () => {
    const { url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'ghost' });
    expect(await open(`${url}/ws`, { cookie }).closed).toEqual({ code: 1008, reason: 'Unauthorized' });
  });

  it('closes open sockets whose session expired, ended, was revoked or locked', async () => {
    const { url, deps } = await start();
    const expired = await connected(url, await loginCookie(deps, { userId: 'a' }, 'expired'));
    const revoked = await connected(url, await loginCookie(deps, { userId: 'b' }, 'revoked'));
    const locked = await connected(url, await loginCookie(deps, { userId: 'u1' }, 'locked'));
    const alive = await connected(url, await loginCookie(deps, { userId: 'u9' }, 'alive'));
    // Expiry after 7 idle days; the socket kept no request going to roll it.
    (deps.sessions.sessions.get('expired') as { expiresAt: Date }).expiresAt = new Date(Date.now() - 1);
    deps.users.bumpEpoch('b');
    await deps.sessions.update('locked', { userId: 'u1', locked: true }, new Date(Date.now() + 60_000));
    await deps.hub.recheck();
    expect(await expired.closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    expect(await revoked.closed).toEqual({ code: 1008, reason: 'Unauthorized' });
    expect(await locked.closed).toEqual({ code: 1008, reason: 'Locked' });
    expect(alive.ws.readyState).toBe(WebSocket.OPEN);
    alive.ws.close();
  });

  it('keeps the sockets when the store fails during a re-check', async () => {
    const { url, deps } = await start();
    const o = await connected(url, await loginCookie(deps, { userId: 'a' }));
    deps.sessions.get = async () => {
      throw new Error('down');
    };
    await deps.hub.recheck();
    expect(o.ws.readyState).toBe(WebSocket.OPEN);
    o.ws.close();
  });
});

describe('WsHub error listeners (INV-21)', () => {
  it('logs an error of the WebSocket server instead of crashing', async () => {
    const { hub, deps } = await start();
    const spy = vi.spyOn(deps.log, 'error');
    expect(hub.wss.listenerCount('error')).toBeGreaterThan(0);
    expect(() => hub.wss.emit('error', new Error('boom'))).not.toThrow();
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ err: expect.any(Error) }), expect.any(String));
  });

  it('closes only the socket that errored', async () => {
    const { hub, url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'u1' });
    const a = await connected(url, cookie);
    const b = await connected(url, cookie);
    await until(() => hub.count('u1') === 2);
    const [victim] = [...hub.wss.clients];
    expect(() => victim?.emit('error', new Error('reset'))).not.toThrow();
    await until(() => hub.count('u1') === 1);
    const closed = await Promise.race([a.closed, b.closed]);
    expect(closed).toBeDefined();
    expect(hub.count('u1')).toBe(1);
    const survivor = a.ws.readyState === a.ws.OPEN ? a : b;
    expect(survivor.ws.readyState).toBe(survivor.ws.OPEN);
  });
});

describe('WsHub socket cap', () => {
  it('closes a user past 10 sockets with 1008 Too many connections, and leaves others alone', async () => {
    const { url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'a' });
    const held: Opened[] = [];
    for (let i = 0; i < 10; i++) held.push(await connected(url, cookie));
    expect(await open(`${url}/ws`, { cookie }).closed).toEqual({
      code: 1008,
      reason: 'Too many connections',
    });
    const b = await connected(url, await loginCookie(deps, { userId: 'b' }));
    // a socket that closes gives its place back
    held[0]?.ws.close();
    await held[0]?.closed;
    await until(() => [...deps.hub.wss.clients].length === 10);
    held.push(await connected(url, cookie));
    for (const o of [...held, b]) o.ws.close();
  });

  it('at the cap, drops the sockets that went silent (half-open) before refusing a live one', async () => {
    const { url, deps } = await start();
    const cookie = await loginCookie(deps, { userId: 'a' });
    const held: Opened[] = [];
    for (let i = 0; i < 10; i++) held.push(await connected(url, cookie));
    // nine of them go quiet; the last keeps pinging
    const real = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + WS_STALE_MS + 1_000);
    try {
      const live = held[9] as Opened;
      live.ws.send(JSON.stringify({ type: 'ping' }));
      await until(() => live.frames.length > 1);
      const fresh = await connected(url, cookie);
      for (const o of held.slice(0, 9)) expect((await o.closed).code).toBe(1006);
      expect(live.ws.readyState).toBe(WebSocket.OPEN);
      fresh.ws.close();
      live.ws.close();
    } finally {
      clock.mockRestore();
    }
  });
});
