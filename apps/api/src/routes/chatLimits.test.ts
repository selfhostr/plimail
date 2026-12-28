// What one person may do in the chat in a while, how many of their files travel at once, and the room an organisation
// has for its files (specs/api/chat.md#limits, #files).
import type { Server } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DOWNLOADS_AT_ONCE, FILE_SLICE_BYTES, readUpload, STALL_MS } from '../chat/fileTransfer.ts';
import { CHAT_LIMITS } from '../chat/limits.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t?.close());

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function world() {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test' });
  deps.db = t.db;
  const { app } = createTestApp(deps);
  deps.hub.send = () => {};
  const cookies = new Map<string, string>();
  const user = async (name: string, admin = false) => {
    const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
      `${name}-lim-${++n}`,
    ]);
    const id = r?.id as string;
    deps.users.add(id, admin);
    cookies.set(id, await loginCookie(deps, { userId: id }));
    return id;
  };
  const call = async (who: string, method: string, path: string, body?: unknown, headers: Row = {}) =>
    app.request(path, {
      method,
      headers: {
        cookie: cookies.get(who) as string,
        'X-Requested-With': 'Plimail',
        ...(body === undefined || body instanceof Uint8Array ? {} : { 'content-type': 'application/json' }),
        ...(headers as Record<string, string>),
      },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
    });
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const root = await user('root', true);
  const org = (await ok(root, 'POST', '/api/admin/chat/orgs', { name: `Limits ${++n}` })).org.id as string;
  const join = async (role: string) => {
    const id = await user(role);
    await ok(root, 'PUT', `/api/admin/chat/orgs/${org}/members/${id}`, { role });
    return id;
  };
  const [admin, ann, bob, ext] = [
    await join('admin'),
    await join('member'),
    await join('member'),
    await join('external'),
  ];
  const { team } = await ok(admin, 'POST', '/api/chat/teams', { name: 'Team', memberIds: [ann, bob, ext] });
  const base = `/api/chat/conversations/${team.id}`;
  const upload = (who: string, data: Uint8Array, name = 'a.bin', headers: Row = {}) =>
    call(who, 'POST', `${base}/attachments`, data, {
      'x-filename': name,
      'content-type': 'application/octet-stream',
      ...headers,
    });
  /** A file of the team, sent by `who`; its URL. */
  const file = async (who: string, data: Uint8Array) => {
    const { attachment } = await jsonOf(await upload(who, data));
    await ok(who, 'POST', `${base}/messages`, { text: '', attachmentIds: [attachment.id] });
    return attachment.url as string;
  };
  return { deps, app, call, ok, root, org, join, admin, ann, bob, ext, team, base, upload, file, cookies };
}

/** Counts `times` hits of a limit without the requests. */
const spend = (w: Awaited<ReturnType<typeof world>>, who: string, action: string, times: number) => {
  for (let i = 0; i < times; i++)
    w.deps.auth.limiter.consume(`chat-${action}:${who}`, Number.POSITIVE_INFINITY, 60_000);
};
const refused = async (res: Response) => {
  expect(res.status).toBe(429);
  expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  expect((await jsonOf(res)).code).toBe('rate_limited');
};

describe('chat: limits per person', () => {
  it('messages: sixty in a row for an external person, twice that for a member, and nobody else is held', async () => {
    const w = await world();
    const send = (who: string) => w.call(who, 'POST', `${w.base}/messages`, { text: 'x' });
    for (let i = 0; i < CHAT_LIMITS.messages.external; i++) expect((await send(w.ext)).status).toBe(201);
    await refused(await send(w.ext));
    for (let i = 0; i <= CHAT_LIMITS.messages.external; i++) expect((await send(w.ann)).status).toBe(201);
    spend(w, w.ann, 'messages', CHAT_LIMITS.messages.max - CHAT_LIMITS.messages.external - 1);
    await refused(await send(w.ann));
    expect((await send(w.bob)).status).toBe(201);
  });

  it('edits and deletions together, reactions put and taken off together', async () => {
    const w = await world();
    const { message } = await w.ok(w.ann, 'POST', `${w.base}/messages`, { text: 'one' });
    const at = `${w.base}/messages/${message.id}`;
    const heart = `${at}/reactions/${encodeURIComponent('👍')}`;
    spend(w, w.ann, 'edits', CHAT_LIMITS.edits.max - 1);
    await w.ok(w.ann, 'PATCH', at, { text: 'two' });
    await refused(await w.call(w.ann, 'PATCH', at, { text: 'three' }));
    await refused(await w.call(w.ann, 'DELETE', at));
    spend(w, w.ann, 'reactions', CHAT_LIMITS.reactions.max - 1);
    await w.ok(w.ann, 'PUT', heart);
    await refused(await w.call(w.ann, 'DELETE', heart));
    await refused(await w.call(w.ann, 'PUT', heart));
  });

  it('new teams, and new direct messages: opening one that exists again stays free', async () => {
    const w = await world();
    await w.ok(w.ext, 'POST', '/api/chat/directs', { userId: w.ann });
    spend(w, w.ext, 'directs', CHAT_LIMITS.directs.external);
    await refused(await w.call(w.ext, 'POST', '/api/chat/directs', { userId: w.bob }));
    await w.ok(w.ext, 'POST', '/api/chat/directs', { userId: w.ann });
    spend(w, w.ann, 'teams', CHAT_LIMITS.teams.max);
    await refused(await w.call(w.ann, 'POST', '/api/chat/teams', { name: 'More', memberIds: [] }));
  });
});

describe('chat: limits of the webhooks of one person', () => {
  it('counts what they post together, the deleted ones included, and how many are made', async () => {
    const w = await world();
    const hooks = `${w.base}/webhooks`;
    const make = async (who: string) => {
      const { webhook, url } = await w.ok(who, 'POST', hooks, { name: 'h' });
      return { id: webhook.id as string, path: new URL(url).pathname };
    };
    const post = (path: string) =>
      w.app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'alert' }),
      });
    // An honest one uses all of its thirty a minute; three others, each deleted after its thirty, use the rest.
    for (let k = 0; k < 4; k++) {
      const h = await make(w.ann);
      for (let i = 0; i < 30; i++) expect((await post(h.path)).status).toBe(201);
      await refused(await post(h.path));
      await w.ok(w.ann, 'DELETE', `${hooks}/${h.id}`);
    }
    const fifth = await make(w.ann);
    await refused(await post(fifth.path));
    // Those of someone else go on.
    expect((await post((await make(w.bob)).path)).status).toBe(201);
    spend(w, w.ann, 'webhooks', CHAT_LIMITS.webhooks.max - 5);
    await refused(await w.call(w.ann, 'POST', hooks, { name: 'again' }));
  });
});

describe('chat: room for files', () => {
  it('refuses a new file past the organisation limit an admin sets, keeps the old ones, and says what is used', async () => {
    const w = await world();
    const path = '/api/admin/chat/files';
    expect(await w.ok(w.root, 'GET', path)).toEqual({ limitGb: 20 });
    expect((await w.call(w.admin, 'GET', path)).status).toBe(403);
    expect((await w.call(w.root, 'PUT', path, { limitGb: 0 })).status).toBe(400);
    const url = await w.file(w.ann, Buffer.alloc(1000, 1));
    await w.ok(w.root, 'PUT', path, { limitGb: 1 });
    // As if the organisation had sent files up to the last hundred bytes.
    await q('UPDATE chat_attachments SET size = $1 WHERE org_id = $2', [1024 ** 3 - 100, w.org]);
    const full = await w.upload(w.bob, Buffer.alloc(101, 1));
    expect([full.status, (await jsonOf(full)).code]).toEqual([413, 'chat_files_full']);
    expect((await w.upload(w.bob, Buffer.alloc(100, 1))).status).toBe(201);
    const { orgs } = await w.ok(w.root, 'GET', '/api/admin/chat/orgs');
    expect(orgs.find((o: Row) => o.id === w.org).fileBytes).toBe(1024 ** 3);
    // Another organisation has its own room; a larger limit is in force at once; nothing was removed.
    const other = await world();
    expect((await other.upload(other.ann, Buffer.alloc(200, 1))).status).toBe(201);
    await w.ok(w.root, 'PUT', path, { limitGb: 20 });
    expect((await w.upload(w.bob, Buffer.alloc(200, 1))).status).toBe(201);
    await q('UPDATE chat_attachments SET size = octet_length(data) WHERE org_id = $1', [w.org]);
    expect((await w.call(w.bob, 'GET', url)).status).toBe(200);
  });
});

/** A server of 1 GB: room for five of the largest files on their way, and little more. */
async function onOneGigabyte() {
  const memory = vi.spyOn(process, 'constrainedMemory').mockReturnValue(1024 ** 3);
  try {
    return await world();
  } finally {
    memory.mockRestore();
  }
}

describe('chat: files on their way', () => {
  it('gives a file of several slices whole, read slice by slice', async () => {
    const w = await world();
    const data = Buffer.alloc(FILE_SLICE_BYTES * 2 + 12_345);
    for (let i = 0; i < data.length; i += 997) data[i] = i % 251;
    const url = await w.file(w.ann, data);
    const res = await w.call(w.bob, 'GET', url);
    expect(res.headers.get('content-length')).toBe(String(data.length));
    expect(Buffer.from(await res.arrayBuffer()).equals(data)).toBe(true);
  });

  it('does not read a body without a declared length past the limit', async () => {
    let given = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          given += 1000;
          c.enqueue(new Uint8Array(1000));
        },
      },
      { highWaterMark: 0 },
    );
    const req = new Request('http://x/', { method: 'POST', body, duplex: 'half' } as RequestInit);
    expect((await readUpload(req, 5000)).length).toBe(6000);
    expect(given).toBeLessThan(10_000);
  });

  /** The app on a real port, and a way to send an upload by hand. */
  async function listening(w: Awaited<ReturnType<typeof world>>) {
    const server = serve({ fetch: w.app.fetch, port: 0, hostname: '127.0.0.1' }) as Server;
    await new Promise<void>((r) => (server.listening ? r() : server.once('listening', r)));
    const { port } = server.address() as AddressInfo;
    const sockets: Socket[] = [];
    const start = (who: string, size: number) => {
      const s = connect(port, '127.0.0.1');
      sockets.push(s);
      s.on('error', () => {});
      const status = new Promise<number>((r) => {
        s.once('data', (d) => r(Number(d.toString().split(' ')[1])));
      });
      s.write(
        `POST ${w.base}/attachments HTTP/1.1\r\nHost: x\r\nCookie: ${w.cookies.get(who)}\r\n` +
          `X-Requested-With: Plimail\r\nX-Filename: a.bin\r\nContent-Type: application/octet-stream\r\n` +
          `Content-Length: ${size}\r\n\r\n`,
      );
      return { socket: s, status };
    };
    const close = async () => {
      for (const s of sockets) s.destroy();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    };
    return { start, close };
  }

  it('five slow uploads of one person all move at once: none is held for the others', async () => {
    const w = await world();
    const net = await listening(w);
    const size = 8 * 1024 * 1024;
    const pieces = 32;
    const piece = Buffer.alloc(size / pieces, 1);
    let longest = 0;
    try {
      const all = Array.from({ length: 5 }, () => net.start(w.ann, size));
      await Promise.all(
        all.map(async ({ socket }) => {
          for (let i = 0; i < pieces; i++) {
            const at = Date.now();
            await new Promise((r) => socket.write(piece, r));
            longest = Math.max(longest, Date.now() - at);
            // Nothing of the others ends before each has sent nearly all: a place kept for later would show.
            await new Promise((r) => setTimeout(r, 100));
          }
        }),
      );
      expect(await Promise.all(all.map((u) => u.status))).toEqual([201, 201, 201, 201, 201]);
      expect(longest).toBeLessThan(2000);
    } finally {
      await net.close();
    }
  }, 60_000);

  it('on a server of 1 GB, a file there is no room for is told to try again in less than 10 s', async () => {
    const w = await onOneGigabyte();
    const net = await listening(w);
    try {
      const large = Array.from({ length: 5 }, () => net.start(w.ann, 26_214_400));
      for (const { socket } of large) socket.write(Buffer.alloc(1000));
      await new Promise((r) => setTimeout(r, 300));
      const at = Date.now();
      const refusedOne = w.upload(w.bob, Buffer.alloc(5 * 1024 * 1024), 'b.bin', {
        'content-length': String(5 * 1024 * 1024),
      });
      // What is small still passes meanwhile.
      expect((await w.upload(w.bob, Buffer.alloc(1000), 'c.bin', { 'content-length': '1000' })).status).toBe(
        201,
      );
      const res = await refusedOne;
      expect(Date.now() - at).toBeLessThan(10_000);
      expect([res.status, res.headers.get('retry-after'), (await jsonOf(res)).code]).toEqual([
        503,
        '0',
        'chat_upload_busy',
      ]);
      // The five go on, and the place of one that leaves serves the next try.
      for (const { socket } of large.slice(0, 1)) socket.destroy();
      const again = await w.upload(w.bob, Buffer.alloc(5 * 1024 * 1024), 'b.bin', {
        'content-length': String(5 * 1024 * 1024),
      });
      expect(again.status).toBe(201);
    } finally {
      await net.close();
    }
  }, 60_000);

  it('cuts an upload that went silent, and gives its place back at once', async () => {
    const w = await onOneGigabyte();
    const net = await listening(w);
    const before = STALL_MS.upload;
    STALL_MS.upload = 1000;
    try {
      // Five of the largest files: all that one person may have on their way.
      const silent = Array.from({ length: 5 }, () => net.start(w.ann, 26_214_400));
      for (const { socket } of silent) socket.write(Buffer.alloc(1000));
      await new Promise((r) => setTimeout(r, 300));
      const next = net.start(w.ann, 1000);
      next.socket.write(Buffer.alloc(1000, 1));
      expect(await Promise.all(silent.map((u) => u.status))).toEqual([408, 408, 408, 408, 408]);
      expect(await next.status).toBe(201);
    } finally {
      STALL_MS.upload = before;
      await net.close();
    }
  }, 30_000);

  it('a person who reads nothing holds their own places only, and gives them back when gone', async () => {
    const w = await world();
    const url = await w.file(w.ann, Buffer.alloc(24 * 1024 * 1024, 7));
    const server = serve({ fetch: w.app.fetch, port: 0, hostname: '127.0.0.1' }) as Server;
    await new Promise<void>((r) => (server.listening ? r() : server.once('listening', r)));
    const { port } = server.address() as AddressInfo;
    const sockets: Socket[] = [];
    // In the order of the answers: the server may take the connections in another order than they were opened.
    const answered: Socket[] = [];
    /** Asks for the file and takes the first bytes of the answer only. */
    const stall = (who: string) => {
      const s = connect(port, '127.0.0.1');
      sockets.push(s);
      s.on('error', () => {});
      s.once('data', () => {
        answered.push(s);
        s.pause();
      });
      s.write(`GET ${url} HTTP/1.1\r\nHost: x\r\nCookie: ${w.cookies.get(who)}\r\n\r\n`);
    };
    const until = async (count: number) => {
      // Up to 30 s, returning as soon as they are there: a loaded machine is slow to hand the places on.
      for (let i = 0; i < 1200 && answered.length < count; i++) await new Promise((r) => setTimeout(r, 25));
    };
    try {
      for (let i = 0; i < DOWNLOADS_AT_ONCE.perUser + 4; i++) stall(w.ext);
      await until(DOWNLOADS_AT_ONCE.perUser);
      await new Promise((r) => setTimeout(r, 300));
      expect(answered.length).toBe(DOWNLOADS_AT_ONCE.perUser);
      const other = await fetch(`http://127.0.0.1:${port}${url}`, {
        headers: { cookie: w.cookies.get(w.bob) as string },
      });
      expect((await other.arrayBuffer()).byteLength).toBe(24 * 1024 * 1024);
      for (const s of answered.slice(0, DOWNLOADS_AT_ONCE.perUser)) s.destroy();
      await until(DOWNLOADS_AT_ONCE.perUser + 4);
      expect(answered.length).toBe(DOWNLOADS_AT_ONCE.perUser + 4);
    } finally {
      for (const s of sockets) s.destroy();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  }, 60_000);
});
