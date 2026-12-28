// A channel someone else put the caller in is new to them until they open it (specs/api/chat.md#new-channels).
import type { WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyMigrations } from '../migrations.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t?.close());

/** An org with an admin (`boss`), three members and an external person (`eve`). */
async function world() {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.com' });
  deps.db = t.db;
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (id: string, e: WsServerEvent) => {
    sent.push([id, e]);
  };
  const pushed: string[] = [];
  deps.chatPush = {
    read: async () => 0,
    notify: async (_, ids) => {
      pushed.push(...ids);
      return new Map();
    },
  };
  const { app } = createTestApp(deps);
  const cookies = new Map<string, string>();
  const user = async (name: string, instanceAdmin = false): Promise<string> => {
    const { rows } = await t.pool.query('INSERT INTO users (username) VALUES ($1) RETURNING id', [
      `${name}-new-${++n}`,
    ]);
    const id = rows[0]?.id as string;
    deps.users.add(id, instanceAdmin);
    cookies.set(id, await loginCookie(deps, { userId: id }));
    return id;
  };
  const call = (who: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        cookie: cookies.get(who) as string,
        'X-Requested-With': 'Plimail',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const root = await user('root', true);
  const { org } = await ok(root, 'POST', '/api/admin/chat/orgs', { name: `New ${++n}` });
  const set = (who: string, role: string) =>
    ok(root, 'PUT', `/api/admin/chat/orgs/${org.id}/members/${who}`, { role });
  const [boss, ann, bob, cat, eve] = [
    await user('boss'),
    await user('ann'),
    await user('bob'),
    await user('cat'),
    await user('eve'),
  ];
  await set(boss, 'admin');
  for (const m of [ann, bob, cat]) await set(m, 'member');
  await set(eve, 'external');
  const team = async (who: string, memberIds: string[], posts = false) =>
    (await ok(who, 'POST', '/api/chat/teams', { name: `Team ${++n}`, memberIds, posts })).team.id as string;
  const members = (who: string, id: string, memberIds: string[]) =>
    ok(who, 'PATCH', `/api/chat/teams/${id}`, { memberIds });
  const list = async (who: string) =>
    (await ok(who, 'GET', '/api/chat/conversations')).conversations as Row[];
  const seen = async (who: string, id: string) => (await list(who)).find((c) => c.id === id);
  const isNew = async (who: string, id: string) => (await seen(who, id))?.isNew;
  const at = (id: string, rest: string) => `/api/chat/conversations/${id}/${rest}`;
  const read = (who: string, id: string, seq = '0') => ok(who, 'POST', at(id, 'read'), { seq });
  const say = (who: string, id: string, body: Row = { text: 'hello' }) =>
    ok(who, 'POST', at(id, 'messages'), body);
  /** The kinds of the chat events `act` sends to `who`. */
  const told = async (who: string, act: () => Promise<unknown>) => {
    sent.length = 0;
    await act();
    return sent.filter(([id]) => id === who).map(([, e]) => (e as { kind?: string }).kind);
  };
  return {
    call,
    ok,
    set,
    root,
    org: org.id as string,
    boss,
    ann,
    bob,
    cat,
    eve,
    team,
    members,
    list,
    seen,
    isNew,
    at,
    read,
    say,
    told,
    pushed,
  };
}

describe('a new channel', () => {
  it('is new to whom someone else puts in, when it is made or later, and not to who does it', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    // The organisation admin is in it without being named: it is new to them too.
    expect([await w.isNew(w.ann, id), await w.isNew(w.bob, id), await w.isNew(w.boss, id)]).toEqual([
      false,
      true,
      true,
    ]);
    const told = await w.told(w.cat, () => w.members(w.ann, id, [w.ann, w.bob, w.cat, w.boss]));
    expect(told).toEqual(['conversations']);
    expect(await w.isNew(w.cat, id)).toBe(true);
    // An admin makes one, naming themselves, and puts an external person in.
    const other = await w.team(w.boss, [w.boss, w.eve]);
    expect([await w.isNew(w.boss, other), await w.isNew(w.eve, other)]).toEqual([false, true]);
  });

  it('stays opened when the members change, and is new again to someone taken out and put back', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    await w.read(w.bob, id);
    await w.members(w.ann, id, [w.ann, w.bob, w.cat, w.boss]);
    expect([await w.isNew(w.ann, id), await w.isNew(w.bob, id)]).toEqual([false, false]);
    await w.members(w.ann, id, [w.ann, w.cat, w.boss]);
    expect(await w.seen(w.bob, id)).toBeUndefined();
    await w.members(w.ann, id, [w.ann, w.bob, w.cat, w.boss]);
    expect(await w.isNew(w.bob, id)).toBe(true);
  });

  it('is none of those the server puts someone in: a new admin, the bot channel, a restart', async () => {
    const w = await world();
    const ids = [await w.team(w.ann, []), await w.team(w.ann, [w.bob])];
    await w.set(w.cat, 'admin');
    for (const id of ids) expect(await w.isNew(w.cat, id)).toBe(false);
    // Bob had not opened his: becoming an admin says nothing about that one.
    await w.set(w.bob, 'admin');
    expect([await w.isNew(w.bob, ids[0] as string), await w.isNew(w.bob, ids[1] as string)]).toEqual([
      false,
      true,
    ]);
    // The start puts back an admin who is missing (0097).
    await t.pool.query('DELETE FROM chat_conversation_members WHERE user_id = $1', [w.cat]);
    await applyMigrations(t.db);
    expect((await w.list(w.cat)).map((c) => c.isNew)).toEqual([false, false]);

    await w.ok(w.boss, 'POST', '/api/chat/bots', { name: `Bot ${++n}`, prefix: '!' });
    const bots = (await w.list(w.ann)).find((c) => c.bots);
    expect(bots?.isNew).toBe(false);
    const late = await w.ok(w.root, 'GET', `/api/admin/chat/orgs/${w.org}/members`);
    expect(late.members.length).toBe(5);
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${w.org}/members/${w.ann}`);
    await w.set(w.ann, 'member');
    expect((await w.list(w.ann)).map((c) => [c.bots, c.isNew])).toEqual([[true, false]]);
  });

  it('is no direct message', async () => {
    const w = await world();
    const { conversation } = await w.ok(w.ann, 'POST', '/api/chat/directs', { userId: w.bob });
    expect(conversation.isNew).toBe(false);
    await w.say(w.ann, conversation.id);
    expect(await w.seen(w.bob, conversation.id)).toMatchObject({ isNew: false, unread: 1 });
  });

  it('counts nowhere and pushes nothing', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    expect(await w.seen(w.bob, id)).toMatchObject({
      isNew: true,
      unread: 0,
      mentioned: false,
      hasNew: false,
    });
    expect((await w.ok(w.bob, 'GET', '/api/chat/me')).unreadTotal).toBe(0);
    expect(w.pushed).toEqual([]);
    // A message in it counts as in any other, beside the mark.
    await w.say(w.ann, id);
    expect(await w.seen(w.bob, id)).toMatchObject({ isNew: true, unread: 1 });
    expect((await w.ok(w.bob, 'GET', '/api/chat/me')).unreadTotal).toBe(1);
  });

  it('shows no mark while muted or hidden, by the default too, and has it again after', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob, w.cat]);
    const set = (body: Row) => w.ok(w.bob, 'PATCH', w.at(id, 'settings'), body);
    await set({ notifications: 'none' });
    expect(await w.isNew(w.bob, id)).toBe(false);
    await set({ notifications: 'all', hidden: true });
    expect(await w.isNew(w.bob, id)).toBe(false);
    await set({ hidden: false });
    expect(await w.isNew(w.bob, id)).toBe(true);
    await t.pool.query(`UPDATE users SET preferences = '{"chatNotifications":"none"}' WHERE id = $1`, [
      w.cat,
    ]);
    expect(await w.isNew(w.cat, id)).toBe(false);
  });
});

describe('opening a new channel', () => {
  it('without a message: chat.markRead clears the mark, for that member alone, and tells their tabs once', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob, w.cat]);
    expect(await w.told(w.bob, () => w.read(w.bob, id))).toEqual(['read', 'conversations']);
    expect([await w.isNew(w.bob, id), await w.isNew(w.cat, id)]).toEqual([false, true]);
    expect(await w.told(w.bob, () => w.read(w.bob, id))).toEqual(['read']);
    expect(await w.told(w.ann, () => w.read(w.cat, id))).toEqual([]);
  });

  it('by reading it clears the mark too, as the apps in use say no chat.markRead when all is read', async () => {
    const w = await world();
    for (const path of ['messages?limit=50', 'messages?around=1', 'posts', 'post']) {
      const id = await w.team(w.ann, [], true);
      const post = (await w.say(w.ann, id, { title: 'News', text: 'x' })).message.id;
      await w.members(w.ann, id, [w.ann, w.bob, w.boss]);
      expect(await w.seen(w.bob, id), path).toMatchObject({ isNew: true, unread: 0 });
      const open = () => w.ok(w.bob, 'GET', w.at(id, path === 'post' ? `posts/${post}` : path));
      expect(await w.told(w.bob, open), path).toEqual(['conversations']);
      expect(await w.isNew(w.bob, id), path).toBe(false);
      expect(await w.told(w.bob, open), path).toEqual([]);
    }
  });

  it('by writing in it clears the mark', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    expect(await w.told(w.bob, () => w.say(w.bob, id))).toEqual(['message', 'conversations']);
    expect(await w.isNew(w.bob, id)).toBe(false);
  });

  it('is not looking at the list, its members or its settings, nor an unknown post, nor someone outside', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob], true);
    await w.ok(w.bob, 'GET', w.at(id, 'members'));
    await w.ok(w.bob, 'PATCH', w.at(id, 'settings'), { notifications: 'phone' });
    expect((await w.call(w.bob, 'GET', w.at(id, `posts/${w.bob}`))).status).toBe(404);
    expect((await w.call(w.cat, 'POST', w.at(id, 'read'), { seq: '0' })).status).toBe(404);
    expect((await w.call(w.cat, 'GET', w.at(id, 'messages'))).status).toBe(404);
    expect(await w.isNew(w.bob, id)).toBe(true);
  });

  it('on two devices at the same moment tells the tabs once', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    const told = await w.told(w.bob, () =>
      Promise.all([1, 2, 3, 4].map(() => w.ok(w.bob, 'GET', w.at(id, 'messages')))),
    );
    expect(told).toEqual(['conversations']);
  });
});
