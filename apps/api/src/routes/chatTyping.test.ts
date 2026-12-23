// « … is typing » (specs/api/chat.md#typing): real sockets on the hub, the memberships in the database. Who receives
// a signal, who may send one, the limits, and the message that overtakes a signal still being checked.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CHAT_TYPING_MIN_MS, type WsServerEvent } from '@plimail/contract';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { ChatTyping, TYPING_TARGETS_MAX } from '../chat/typing.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import type { WsHub } from '../ws/hub.ts';

let t: TestDb;
let n = 0;
const servers: Server[] = [];
const hubs: WsHub[] = [];
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});
afterEach(async () => {
  for (const h of hubs.splice(0)) for (const ws of h.wss.clients) ws.terminate();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

type Frame = { type: string; [k: string]: unknown };
type Socket = { ws: WebSocket; frames: Frame[]; typing: () => Frame[] };
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

async function until(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function user(name: string): Promise<string> {
  const { rows } = await t.pool.query(
    "INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id",
    [`${name}-${++n}`],
  );
  return rows[0].id as string;
}

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps);
  const server = createServer((_req, res) => res.end());
  servers.push(server);
  hubs.push(deps.hub);
  deps.hub.attach(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;

  const root = await user('root');
  deps.users.add(root, true);
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: {
        cookie: await loginCookie(deps, { userId: who }, `http-${who}`),
        'X-Requested-With': 'Plimail',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const { org } = await ok(root, 'POST', '/api/admin/chat/orgs', { name: `Org ${++n}` });
  const add = async (name: string, role: string, orgId: string = org.id) => {
    const id = await user(name);
    deps.users.add(id);
    await ok(root, 'PUT', `/api/admin/chat/orgs/${orgId}/members/${id}`, { role });
    return id;
  };
  const boss = await add('boss', 'admin');
  const team = async (memberIds: string[], posts = false) =>
    (await ok(boss, 'POST', '/api/chat/teams', { name: `t${++n}`, memberIds, posts })).team.id as string;
  const say = async (who: string, id: string, body: object) =>
    (await ok(who, 'POST', `/api/chat/conversations/${id}/messages`, body)).message.id as string;
  let session = 0;
  const open = async (who: string): Promise<Socket> => {
    const cookie = await loginCookie(deps, { userId: who }, `ws-${who}-${++session}`);
    const ws = new WebSocket(url, { headers: { cookie } });
    const frames: Frame[] = [];
    ws.on('message', (d) => frames.push(JSON.parse(d.toString())));
    ws.on('error', () => {});
    await until(() => frames.length > 0, 'connected');
    return { ws, frames, typing: () => frames.filter((f) => f.type === 'chat_typing') };
  };
  const type = (s: Socket, conversationId: string, parentId?: string | null) =>
    s.ws.send(
      JSON.stringify({ type: 'typing', conversationId, ...(parentId === undefined ? {} : { parentId }) }),
    );
  return { deps, ok, org, root, add, boss, team, say, open, type };
}

describe('chat typing', () => {
  it('reaches every device of the other members, never the sender’s, nor anyone else', async () => {
    const w = await world();
    const [ann, bob, out] = [
      await w.add('ann', 'member'),
      await w.add('bob', 'member'),
      await w.add('out', 'member'),
    ];
    await t.pool.query("UPDATE users SET display_name = 'Ann A.' WHERE id = $1", [ann]);
    const id = await w.team([ann, bob]);
    const [a1, a2, b1, b2, o] = [
      await w.open(ann),
      await w.open(ann),
      await w.open(bob),
      await w.open(bob),
      await w.open(out),
    ];
    w.type(a1, id);
    await until(() => b1.typing().length > 0 && b2.typing().length > 0, 'typing');
    const event = { type: 'chat_typing', conversationId: id, parentId: null, userId: ann, name: 'Ann A.' };
    expect(b1.typing()).toEqual([event]);
    expect(b2.typing()).toEqual([event]);
    // A message after it: whatever was going to come has come.
    await w.say(ann, id, { text: 'hi' });
    await until(() => a2.frames.some((f) => f.kind === 'message'), 'message');
    expect([a1, a2, o].flatMap((s) => s.typing())).toEqual([]);
  });

  it('is refused from someone who is not, or no longer, in the conversation', async () => {
    const w = await world();
    const [ann, bob, out] = [
      await w.add('ann', 'member'),
      await w.add('bob', 'member'),
      await w.add('out', 'member'),
    ];
    const id = await w.team([ann, bob]);
    const other = await w.ok(w.root, 'POST', '/api/admin/chat/orgs', { name: `Org ${++n}` });
    const stranger = await w.add('stranger', 'member', other.org.id);
    const b = await w.open(bob);
    for (const who of [out, stranger]) w.type(await w.open(who), id);
    w.type(await w.open(out), UNKNOWN);
    // Ann leaves the team with her socket open: the next signal is checked again.
    const a = await w.open(ann);
    await w.ok(w.boss, 'PATCH', `/api/chat/teams/${id}`, { memberIds: [bob, w.boss] });
    w.type(a, id);
    w.type(await w.open(w.boss), id);
    await until(() => b.typing().length > 0, 'the boss');
    await new Promise((r) => setTimeout(r, 200));
    expect(b.typing().map((f) => f.userId)).toEqual([w.boss]);
  });

  it('an external person sends and receives it in their conversations only', async () => {
    const w = await world();
    const [ann, ext] = [await w.add('ann', 'member'), await w.add('ext', 'external')];
    const inside = await w.team([ann]);
    const shared = await w.team([ann, ext]);
    const [a, e] = [await w.open(ann), await w.open(ext)];
    w.type(e, inside);
    w.type(a, inside);
    w.type(e, shared);
    w.type(a, shared);
    await until(() => a.typing().length > 0 && e.typing().length > 0, 'typing');
    await new Promise((r) => setTimeout(r, 200));
    expect(a.typing().map((f) => [f.conversationId, f.userId])).toEqual([[shared, ext]]);
    expect(e.typing().map((f) => [f.conversationId, f.userId])).toEqual([[shared, ann]]);
    // Nothing tells them that anyone is external.
    expect(JSON.stringify(e.typing())).not.toContain('external');
  });

  it('in a posts channel, only for a reply, and names its post', async () => {
    const w = await world();
    const [ann, bob] = [await w.add('ann', 'member'), await w.add('bob', 'member')];
    const posts = await w.team([ann, bob], true);
    const plain = await w.team([ann, bob]);
    const post = await w.say(bob, posts, { title: 'One', text: 'x' });
    const reply = await w.say(bob, posts, { parentId: post, text: 'y' });
    const elsewhere = await w.say(bob, plain, { text: 'z' });
    const [a, b] = [await w.open(ann), await w.open(bob)];
    w.type(a, posts);
    w.type(a, posts, reply);
    w.type(a, posts, elsewhere);
    w.type(a, plain, post);
    w.type(a, posts, post);
    await until(() => b.typing().length > 0, 'typing');
    await new Promise((r) => setTimeout(r, 200));
    expect(b.typing().map((f) => [f.conversationId, f.parentId])).toEqual([[posts, post]]);
  });

  it('is not shown for someone who appears offline', async () => {
    const w = await world();
    const [ann, bob] = [await w.add('ann', 'member'), await w.add('bob', 'member')];
    const id = await w.team([ann, bob, w.boss]);
    const [a, b] = [await w.open(ann), await w.open(bob)];
    await w.ok(ann, 'PATCH', '/api/chat/presence/settings', { status: 'offline' });
    w.type(a, id);
    w.type(await w.open(w.boss), id);
    await until(() => b.typing().length > 0, 'the boss');
    await new Promise((r) => setTimeout(r, 200));
    expect(b.typing().map((f) => f.userId)).toEqual([w.boss]);
  });
});

describe('chat typing: limits', () => {
  async function setup() {
    const w = await world();
    const [ann, bob] = [await w.add('ann', 'member'), await w.add('bob', 'member')];
    const sent: Array<[string, WsServerEvent]> = [];
    let now = 1_000_000;
    let gate: Promise<void> | null = null;
    const typing = new ChatTyping({
      db: () => t.db,
      hub: { send: (id: string, e: WsServerEvent) => void sent.push([id, e]) },
      log: w.deps.log,
      visible: async () => {
        await gate;
        return true;
      },
      now: () => now,
    });
    return {
      ...w,
      ann,
      bob,
      sent,
      typing,
      later: (ms: number) => {
        now += ms;
      },
      hold: () => {
        let release = () => {};
        gate = new Promise((r) => {
          release = r;
        });
        return release;
      },
    };
  }

  it('drops a signal too close to the last one of the same conversation, whatever the device', async () => {
    const s = await setup();
    const id = await s.team([s.ann, s.bob]);
    const to = () => s.sent.filter(([who]) => who === s.bob).length;
    await s.typing.signal(s.ann, { type: 'typing', conversationId: id });
    await s.typing.signal(s.ann, { type: 'typing', conversationId: id.toUpperCase() });
    s.later(CHAT_TYPING_MIN_MS - 1);
    await s.typing.signal(s.ann, { type: 'typing', conversationId: id });
    expect(to()).toBe(1);
    s.later(1);
    await s.typing.signal(s.ann, { type: 'typing', conversationId: id });
    expect(to()).toBe(2);
    // Another member has a limit of their own.
    await s.typing.signal(s.bob, { type: 'typing', conversationId: id });
    expect(s.sent.filter(([who]) => who === s.ann)).toHaveLength(1);
  });

  it('counts the refused ones too: past ten targets in 10 s, nothing is read any more', async () => {
    const s = await setup();
    const id = await s.team([s.ann, s.bob]);
    for (let i = 0; i < TYPING_TARGETS_MAX; i++) {
      await s.typing.signal(s.ann, { type: 'typing', conversationId: UNKNOWN.replace(/.$/, String(i)) });
    }
    await s.typing.signal(s.ann, { type: 'typing', conversationId: id });
    expect(s.sent).toEqual([]);
    s.later(10_000);
    await s.typing.signal(s.ann, { type: 'typing', conversationId: id });
    expect(s.sent.filter(([who]) => who === s.bob)).toHaveLength(1);
  });

  it('a signal still being checked when the message goes out is dropped', async () => {
    const s = await setup();
    const id = await s.team([s.ann, s.bob]);
    const release = s.hold();
    const pending = s.typing.signal(s.ann, { type: 'typing', conversationId: id });
    s.typing.posted(s.ann, id, null);
    release();
    await pending;
    expect(s.sent).toEqual([]);
  });

  it('sending a message says so to the signals of its author', async () => {
    const w = await world();
    const [ann, bob] = [await w.add('ann', 'member'), await w.add('bob', 'member')];
    const id = await w.team([ann, bob]);
    const seen: unknown[] = [];
    const posted = ChatTyping.prototype.posted;
    ChatTyping.prototype.posted = function (...args) {
      seen.push(args);
      return posted.apply(this, args);
    };
    try {
      await w.say(ann, id, { text: 'hi' });
    } finally {
      ChatTyping.prototype.posted = posted;
    }
    expect(seen).toEqual([[ann, id, undefined]]);
  });
});
