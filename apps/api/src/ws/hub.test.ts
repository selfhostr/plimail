import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import type { WsHub } from './hub.ts';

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
