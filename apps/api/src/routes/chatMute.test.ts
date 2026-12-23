// Muting and hiding a conversation, hiding a voice room (specs/api/chat.md#mute-and-hide): what the caller chose is
// theirs alone, counts nowhere, reaches their other tabs, and goes with their place in the conversation. The rules of
// the push itself, device by device, are in chat/push.test.ts.
import type { ChatConversation, ChatRoom, WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_KEY, FAKE_SECRET, FakeLiveKit } from '../chat/fakeLiveKit.ts';
import { createChatPusher } from '../chat/push.ts';
import { createRooms } from '../chat/rooms.ts';
import { settingsOf } from '../chat/settings.ts';
import { unreadTotalOfUser } from '../chat/store.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

let t: TestDb;
let lk: FakeLiveKit;
let n = 0;
beforeAll(async () => {
  t = await createTestDb();
  lk = new FakeLiveKit();
  await lk.start();
});
afterAll(async () => {
  await lk?.close();
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) =>
  (await t.pool.query(text, values)).rows as Array<Record<string, unknown>>;

async function world() {
  const livekit = {
    url: lk.origin,
    publicUrl: 'wss://rtc.example.test',
    apiKey: FAKE_KEY,
    apiSecret: FAKE_SECRET,
  };
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test', livekit });
  deps.db = t.db;
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => void sent.push([userId, event]);
  deps.rooms = createRooms({ db: t.db, hub: deps.hub, log: deps.log, config: livekit, eventMs: 10 });
  // The real pusher, on senders that record who they reach.
  const pushed: string[] = [];
  let clock = 0;
  deps.chatPush = createChatPusher({
    web: {
      store: {
        list: async (userId: string) => [{ id: 1, endpoint: `web:${userId}`, p256dh: 'k', auth: 'a' }],
        removeIds: async () => {},
      } as never,
      send: async (target) => void pushed.push(target.endpoint),
    },
    fanout: {
      devices: {
        any: async () => true,
        targets: async (userId) =>
          [
            {
              id: userId,
              platform: 'ios',
              endpoint: `app:${userId}`,
              p256dh: 'k',
              auth: 'a',
              previews: false,
              xwing: null,
              features: ['chat'],
            },
          ] as never,
        removeIds: async () => {},
        touch: async () => {},
      },
      send: async (target) => void pushed.push(target.endpoint),
      log: { warn() {}, error() {} },
    },
    log: { info() {}, warn() {}, error() {} },
    attention: () => null,
    rules: async () => ({ quietHours: null }),
    settings: (id) => settingsOf(t.db, id),
    now: () => (clock += 60_000),
    env: {},
  });
  const { app } = createTestApp(deps);
  const user = async (name: string) =>
    (
      await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [`${name}${++n}`])
    )[0]?.id as string;
  const root = await user('root');
  const cookies = new Map<string, string>();
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    let cookie = cookies.get(who);
    if (!cookie) {
      deps.users.add(who, who === root);
      cookie = await loginCookie(deps, { userId: who });
      cookies.set(who, cookie);
    }
    return app.request(path, {
      method,
      headers: {
        cookie,
        'X-Requested-With': 'Plimail',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const org = async (name: string) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    const ids: string[] = [];
    for (const role of ['admin', 'member', 'member']) {
      const id = await user(name);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role });
      ids.push(id);
    }
    const [admin, ann, bob] = ids as [string, string, string];
    return { id: o.id as string, admin, ann, bob };
  };
  const team = async (who: string, memberIds: string[]) =>
    (await ok(who, 'POST', '/api/chat/teams', { name: `team ${++n}`, memberIds })).team.id as string;
  const direct = async (who: string, userId: string) =>
    (await ok(who, 'POST', '/api/chat/directs', { userId })).conversation.id as string;
  const say = async (who: string, id: string, text = 'hello') =>
    (await ok(who, 'POST', `/api/chat/conversations/${id}/messages`, { text })).message;
  const set = (who: string, id: string, body: object) =>
    ok(who, 'PATCH', `/api/chat/conversations/${id}/settings`, body);
  const seen = async (who: string, id: string) =>
    ((await ok(who, 'GET', '/api/chat/conversations')).conversations as ChatConversation[]).find(
      (c) => c.id === id,
    );
  const total = async (who: string) => (await ok(who, 'GET', '/api/chat/me')).unreadTotal as number;
  /** What `say` pushed: the send answers first, the push follows. */
  const pushesOf = async (send: () => Promise<unknown>) => {
    pushed.length = 0;
    await send();
    await new Promise((r) => setTimeout(r, 60));
    return [...pushed].sort();
  };
  return { deps, root, call, ok, org, user, team, direct, say, set, seen, total, sent, pushesOf };
}
type World = Awaited<ReturnType<typeof world>>;

describe('muting a conversation', () => {
  let w: World;
  let a: Awaited<ReturnType<World['org']>>;
  let team: string;
  beforeEach(async () => {
    w = await world();
    a = await w.org('Acme');
    team = await w.team(a.admin, [a.admin, a.ann, a.bob]);
  });

  it('notifies everywhere until chosen otherwise, and keeps what a change leaves out', async () => {
    expect(await w.seen(a.ann, team)).toMatchObject({ notifications: 'all', hidden: false, hasNew: false });
    expect(await w.set(a.ann, team, { notifications: 'phone' })).toEqual({
      settings: { notifications: 'phone', hidden: false },
    });
    expect(await w.set(a.ann, team, { hidden: true })).toEqual({
      settings: { notifications: 'phone', hidden: true },
    });
    expect(await w.set(a.ann, team, {})).toEqual({ settings: { notifications: 'phone', hidden: true } });
    expect(
      (await w.call(a.ann, 'PATCH', `/api/chat/conversations/${team}/settings`, { notifications: 'x' }))
        .status,
    ).toBe(400);
  });

  it('follows the default of its member, except where they chose something else', async () => {
    const pair = await w.direct(a.bob, a.ann);
    await w.say(a.bob, pair);
    await w.set(a.ann, team, { notifications: 'phone' });
    const usual = (chatNotifications: string) =>
      w.ok(a.ann, 'PATCH', '/api/auth/preferences', { chatNotifications });
    const where = async (id: string) => (await w.seen(a.ann, id))?.notifications;
    w.sent.length = 0;
    await usual('none');
    // Their other tabs read the list again; nobody else is told.
    expect(w.sent).toEqual([[a.ann, { type: 'chat', kind: 'conversations' }]]);
    expect([await where(pair), await where(team)]).toEqual(['none', 'phone']);
    // Muted by the default is muted: no count, no push. The others are as they were.
    expect(await w.seen(a.ann, pair)).toMatchObject({ unread: 0, hasNew: true });
    expect(await w.pushesOf(() => w.say(a.bob, pair))).toEqual([]);
    expect(await w.pushesOf(() => w.say(a.bob, team))).toEqual(
      [`app:${a.ann}`, `app:${a.admin}`, `web:${a.admin}`].sort(),
    );
    expect(await w.total(a.ann)).toBe(1);

    // « Everywhere » is an exception to that default, and is kept when something else changes.
    expect(await w.set(a.ann, pair, { notifications: 'all' })).toEqual({
      settings: { notifications: 'all', hidden: false },
    });
    await w.set(a.ann, pair, { hidden: false });
    expect(await where(pair)).toBe('all');
    expect(await w.pushesOf(() => w.say(a.bob, pair))).toEqual([`app:${a.ann}`, `web:${a.ann}`]);

    // Choosing the default is no choice: the conversation follows it from then on.
    await w.set(a.ann, pair, { notifications: 'none' });
    await usual('computer');
    expect([await where(pair), await where(team)]).toEqual(['computer', 'phone']);
    expect(await w.pushesOf(() => w.say(a.bob, pair))).toEqual([`web:${a.ann}`]);
    // A conversation made later too.
    const later = await w.team(a.admin, [a.admin, a.ann]);
    expect(await where(later)).toBe('computer');
    await usual('all');
    expect([await where(pair), await where(team)]).toEqual(['all', 'phone']);
  });

  it('reaches the chosen devices of that member only, a mention included', async () => {
    const admin = [`app:${a.admin}`, `web:${a.admin}`];
    const [bobUser] = await q('SELECT username FROM users WHERE id = $1', [a.bob]);
    const say = () => w.say(a.ann, team, `@${bobUser?.username} look`);
    expect(await w.pushesOf(say)).toEqual([...admin, `app:${a.bob}`, `web:${a.bob}`].sort());
    await w.set(a.bob, team, { notifications: 'phone' });
    expect(await w.pushesOf(say)).toEqual([...admin, `app:${a.bob}`].sort());
    await w.set(a.bob, team, { notifications: 'computer' });
    expect(await w.pushesOf(say)).toEqual([...admin, `web:${a.bob}`].sort());
    await w.set(a.bob, team, { notifications: 'none' });
    expect(await w.pushesOf(say)).toEqual(admin.sort());
    await w.set(a.bob, team, { notifications: 'all', hidden: true });
    expect(await w.pushesOf(say)).toEqual(admin.sort());
  });

  it('gives the push the very count of chat.me: a muted or hidden conversation is left out, the new message is in', async () => {
    const other = await w.team(a.admin, [a.admin, a.ann]);
    const push = (who: string) => unreadTotalOfUser(t.db, who);
    await w.say(a.admin, team, 'one');
    await w.say(a.admin, other, 'two');
    expect(await push(a.ann)).toBe(2);
    expect(await push(a.ann)).toBe(await w.total(a.ann));
    await w.set(a.ann, team, { notifications: 'none' });
    expect(await push(a.ann)).toBe(1);
    expect(await push(a.ann)).toBe(await w.total(a.ann));
    await w.set(a.ann, other, { hidden: true });
    expect(await push(a.ann)).toBe(0);
    expect(await push(a.ann)).toBe(await w.total(a.ann));
    // A message announced by a push is already counted, and Bob's own count is his alone.
    await w.say(a.admin, team, 'three');
    expect(await push(a.ann)).toBe(0);
    expect(await push(a.bob)).toBe(2);
  });

  it('counts in no badge while muted, says there is more, and counts again once unmuted', async () => {
    const other = await w.team(a.admin, [a.admin, a.ann]);
    const [annUser] = await q('SELECT username FROM users WHERE id = $1', [a.ann]);
    await w.say(a.admin, team, `@${annUser?.username} one`);
    await w.say(a.admin, team, 'two');
    await w.say(a.admin, other);
    expect(await w.total(a.ann)).toBe(3);
    // One kind of device only: the badge stays.
    for (const notifications of ['phone', 'computer']) {
      await w.set(a.ann, team, { notifications });
      expect(await w.total(a.ann)).toBe(3);
      expect(await w.seen(a.ann, team)).toMatchObject({ unread: 2, mentioned: true, hasNew: false });
    }
    await w.set(a.ann, team, { notifications: 'none' });
    expect(await w.total(a.ann)).toBe(1);
    expect(await w.seen(a.ann, team)).toMatchObject({ unread: 0, mentioned: false, hasNew: true });
    // Bob, who chose nothing, is not concerned.
    expect(await w.seen(a.bob, team)).toMatchObject({ unread: 2, notifications: 'all', hasNew: false });
    const { seq } = await w.say(a.admin, team, 'three');
    await w.set(a.ann, team, { notifications: 'all' });
    expect(await w.total(a.ann)).toBe(4);
    await w.set(a.ann, team, { notifications: 'none' });
    await w.ok(a.ann, 'POST', `/api/chat/conversations/${team}/read`, { seq });
    expect(await w.seen(a.ann, team)).toMatchObject({ unread: 0, hasNew: false });
  });

  it('tells the member’s own tabs, and nobody else', async () => {
    w.sent.length = 0;
    await w.set(a.ann, team, { notifications: 'none' });
    await w.set(a.ann, team, { hidden: true });
    const event = { type: 'chat', kind: 'conversations' };
    expect(w.sent).toEqual([
      [a.ann, event],
      [a.ann, event],
    ]);
  });

  it('is for one’s own conversations: anyone else gets a 404 and stores nothing', async () => {
    const b = await w.org('Beta');
    const lone = await w.user('lone');
    const pair = await w.direct(a.admin, a.ann);
    const tries: Array<[string, string]> = [
      [b.admin, team],
      [lone, team],
      [a.bob, pair],
      [a.bob, '00000000-0000-4000-8000-000000000000'],
    ];
    for (const [who, id] of tries) {
      const res = await w.call(who, 'PATCH', `/api/chat/conversations/${id}/settings`, { hidden: true });
      expect(res.status).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Not found', code: 'chat_not_found' });
    }
    expect(
      await q('SELECT 1 FROM chat_conversation_settings WHERE conversation_id = ANY($1)', [[team, pair]]),
    ).toEqual([]);
  });

  it('forgets the choice of who is taken out of the team, and keeps the others’', async () => {
    await w.set(a.ann, team, { notifications: 'none', hidden: true });
    await w.set(a.bob, team, { notifications: 'phone' });
    await w.ok(a.admin, 'PATCH', `/api/chat/teams/${team}`, { memberIds: [a.admin, a.bob] });
    await w.ok(a.admin, 'PATCH', `/api/chat/teams/${team}`, { memberIds: [a.admin, a.ann, a.bob] });
    expect(await w.seen(a.ann, team)).toMatchObject({ notifications: 'all', hidden: false });
    expect(await w.seen(a.bob, team)).toMatchObject({ notifications: 'phone' });
  });
});

describe('hiding a conversation', () => {
  it('keeps a hidden team hidden when a message comes in: no badge, no push, still a member', async () => {
    const w = await world();
    const a = await w.org('Acme');
    const team = await w.team(a.admin, [a.admin, a.ann]);
    await w.set(a.ann, team, { hidden: true });
    expect(await w.pushesOf(() => w.say(a.admin, team))).toEqual([]);
    expect(await w.seen(a.ann, team)).toMatchObject({ hidden: true, unread: 0, hasNew: true });
    expect(await w.total(a.ann)).toBe(0);
    expect(await w.seen(a.admin, team)).toMatchObject({ hidden: false });
    // They can still read it, write in it, and show it again.
    await w.say(a.ann, team);
    expect(await w.seen(a.ann, team)).toMatchObject({ hidden: true });
    await w.set(a.ann, team, { hidden: false });
    expect(await w.seen(a.ann, team)).toMatchObject({ hidden: false });
  });

  it('brings a hidden direct message back with the next message, which notifies and counts', async () => {
    const w = await world();
    const a = await w.org('Acme');
    const pair = await w.direct(a.ann, a.bob);
    await w.set(a.ann, pair, { hidden: true });
    expect(await w.pushesOf(() => w.say(a.bob, pair))).toEqual([`app:${a.ann}`, `web:${a.ann}`]);
    expect(await w.seen(a.ann, pair)).toMatchObject({ hidden: false, unread: 1 });
    // Muted too: it is back on the list, and stays silent.
    await w.set(a.ann, pair, { hidden: true, notifications: 'none' });
    expect(await w.pushesOf(() => w.say(a.bob, pair))).toEqual([]);
    expect(await w.seen(a.ann, pair)).toMatchObject({ hidden: false, notifications: 'none', hasNew: true });
  });

  it('shows a hidden direct message again to the one who opens it, and not to the other', async () => {
    const w = await world();
    const a = await w.org('Acme');
    const pair = await w.direct(a.ann, a.bob);
    // An empty one is listed to the person who opened it only.
    await w.say(a.ann, pair);
    await w.set(a.ann, pair, { hidden: true });
    await w.set(a.bob, pair, { hidden: true });
    await w.direct(a.ann, a.bob);
    expect(await w.seen(a.ann, pair)).toMatchObject({ hidden: false });
    expect(await w.seen(a.bob, pair)).toMatchObject({ hidden: true });
  });
});

describe('hiding a voice room', () => {
  const rooms = async (w: World, who: string) =>
    (await w.ok(who, 'GET', '/api/chat/rooms')).rooms as ChatRoom[];
  const make = async (w: World, who: string, body: object) =>
    (await w.ok(who, 'POST', '/api/chat/rooms', { name: `room ${++n}`, ...body })).room.id as string;
  const hide = (w: World, who: string, id: string, hidden = true) =>
    w.call(who, 'PATCH', `/api/chat/rooms/${id}/settings`, { hidden });

  it('is for the caller only, twice is once, and tells their own tabs', async () => {
    const w = await world();
    const a = await w.org('Acme');
    const id = await make(w, a.admin, { access: 'org' });
    await new Promise((r) => setTimeout(r, 60));
    w.sent.length = 0;
    expect(await jsonOf(await hide(w, a.ann, id))).toEqual({ settings: { hidden: true } });
    expect((await hide(w, a.ann, id)).status).toBe(200);
    expect(new Set(w.sent.map(([who]) => who))).toEqual(new Set([a.ann]));
    expect(w.sent[0]?.[1]).toEqual({ type: 'chat', kind: 'rooms' });
    expect((await rooms(w, a.ann))[0]).toMatchObject({ id, hidden: true, canJoin: true });
    expect((await rooms(w, a.bob))[0]).toMatchObject({ id, hidden: false });
    await hide(w, a.ann, id, false);
    expect((await rooms(w, a.ann))[0]).toMatchObject({ hidden: false });
  });

  it('answers 404 for a room of another org or one the caller does not see', async () => {
    const w = await world();
    const a = await w.org('Acme');
    const b = await w.org('Beta');
    const id = await make(w, a.admin, { access: 'hidden', memberIds: [a.ann] });
    for (const who of [b.admin, a.bob, await w.user('lone')])
      expect((await hide(w, who, id)).status).toBe(404);
    expect(await q('SELECT 1 FROM chat_room_hidden WHERE room_id = $1', [id])).toEqual([]);
  });

  it('forgets it for who is taken out of the room, or no longer sees it', async () => {
    const w = await world();
    const a = await w.org('Acme');
    const hidden = async (id: string) =>
      (await q('SELECT user_id FROM chat_room_hidden WHERE room_id = $1', [id])).map((r) => r.user_id).sort();
    const closed = await make(w, a.admin, { access: 'members', memberIds: [a.ann, a.bob] });
    await hide(w, a.ann, closed);
    await hide(w, a.bob, closed);
    await w.ok(a.admin, 'PATCH', `/api/chat/rooms/${closed}`, { memberIds: [a.bob] });
    expect(await hidden(closed)).toEqual([a.bob]);
    // A rename keeps it.
    await w.ok(a.admin, 'PATCH', `/api/chat/rooms/${closed}`, { name: `renamed ${++n}` });
    expect(await hidden(closed)).toEqual([a.bob]);
    const open = await make(w, a.admin, { access: 'org' });
    for (const who of [a.admin, a.ann, a.bob]) await hide(w, who, open);
    await w.ok(a.admin, 'PATCH', `/api/chat/rooms/${open}`, { access: 'hidden', memberIds: [a.bob] });
    expect(await hidden(open)).toEqual([a.admin, a.bob].sort());
  });

  it('forgets every choice of who leaves the organisation, back in it or not', async () => {
    const w = await world();
    const a = await w.org('Acme');
    const id = await make(w, a.admin, { access: 'org' });
    const pair = await w.direct(a.ann, a.bob);
    await hide(w, a.ann, id);
    await w.set(a.ann, pair, { notifications: 'none' });
    const member = `/api/admin/chat/orgs/${a.id}/members/${a.ann}`;
    await w.ok(w.root, 'DELETE', member);
    await w.ok(w.root, 'PUT', member, { role: 'member' });
    await w.direct(a.ann, a.bob);
    expect((await rooms(w, a.ann))[0]).toMatchObject({ id, hidden: false });
    expect(await w.seen(a.ann, pair)).toMatchObject({ notifications: 'all' });
  });
});
