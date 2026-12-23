// The organisation admins are in every team and closed voice room (specs/api/chat.md#organisation-admins): put in by
// whoever makes one, by becoming an admin, and never taken out. The races are in test/chat-admins.pg.test.ts.
import type { WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t?.close());

async function world() {
  const deps: TestDeps = createTestDeps({
    appUrl: 'https://mail.example.test',
    livekit: { url: 'http://127.0.0.1:9', publicUrl: 'wss://rtc.example.test', apiKey: 'k', apiSecret: 's' },
  });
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
      `${name}-${++n}`,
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
  const { org } = await ok(root, 'POST', '/api/admin/chat/orgs', { name: `Org ${++n}` });
  const set = (who: string, role: string) =>
    ok(root, 'PUT', `/api/admin/chat/orgs/${org.id}/members/${who}`, { role });
  const [boss, chief, ann, bob] = [
    await user('boss'),
    await user('chief'),
    await user('ann'),
    await user('bob'),
  ];
  await set(boss, 'admin');
  await set(chief, 'admin');
  await set(ann, 'member');
  await set(bob, 'member');
  const team = async (who: string, name: string, memberIds: string[], posts = false) =>
    (await ok(who, 'POST', '/api/chat/teams', { name, memberIds, posts })).team as {
      id: string;
      memberIds: string[];
    };
  const room = async (who: string, name: string, access: string, memberIds: string[] = []) =>
    (await ok(who, 'POST', '/api/chat/rooms', { name, access, memberIds })).room as {
      id: string;
      memberIds: string[];
    };
  const inTeam = async (who: string, id: string) =>
    ((await ok(who, 'GET', `/api/chat/conversations/${id}/members`)).members as Row[])
      .map((m) => m.id)
      .sort();
  const rooms = async (who: string) => (await ok(who, 'GET', '/api/chat/rooms')).rooms as Row[];
  return { call, ok, set, root, boss, chief, ann, bob, team, room, inTeam, rooms, sent, pushed };
}

describe('the organisation admins', () => {
  it('are in what anyone makes, with its creator, and not in a direct message', async () => {
    const w = await world();
    // An admin who names nobody: they see their own team, and so does the other admin.
    const alone = await w.team(w.boss, 'Test', []);
    expect(alone.memberIds.sort()).toEqual([w.boss, w.chief].sort());
    expect(await w.inTeam(w.boss, alone.id)).toEqual([w.boss, w.chief].sort());
    const posts = await w.team(w.ann, 'News', [w.bob], true);
    expect(await w.inTeam(w.chief, posts.id)).toEqual([w.ann, w.bob, w.boss, w.chief].sort());
    // Each was told of the team they are in.
    for (const who of [w.ann, w.bob, w.boss, w.chief])
      expect(w.sent.filter(([id]) => id === who).map(([, e]) => e)).toContainEqual({
        type: 'chat',
        kind: 'conversations',
      });
    for (const access of ['members', 'hidden']) {
      const made = await w.room(w.ann, access, access, [w.bob]);
      expect([...made.memberIds].sort()).toEqual([w.ann, w.bob, w.boss, w.chief].sort());
    }
    expect((await w.rooms(w.chief)).every((r) => r.canJoin && r.canManage)).toBe(true);

    const { conversation } = await w.ok(w.ann, 'POST', '/api/chat/directs', { userId: w.bob });
    expect((await w.call(w.boss, 'GET', `/api/chat/conversations/${conversation.id}/messages`)).status).toBe(
      404,
    );
    // The instance admin is not of the organisation.
    expect((await w.call(w.root, 'GET', `/api/chat/conversations/${alone.id}/messages`)).status).toBe(404);
  });

  it('are not taken out, by anyone or by themselves, and nothing else of the change is done', async () => {
    const w = await world();
    const team = await w.team(w.ann, 'Pair', [w.bob]);
    const room = await w.room(w.ann, 'Booth', 'members', [w.bob]);
    for (const path of [`/api/chat/teams/${team.id}`, `/api/chat/rooms/${room.id}`]) {
      for (const [who, memberIds] of [
        [w.ann, [w.ann, w.boss]],
        [w.chief, [w.ann, w.boss]],
        [w.boss, []],
      ] as const) {
        const res = await w.call(who, 'PATCH', path, { name: 'Other', memberIds });
        expect(res.status).toBe(409);
        expect((await jsonOf(res)).code).toBe('chat_admin_stays');
      }
      await w.ok(w.ann, 'PATCH', path, { memberIds: [w.ann, w.boss, w.chief] });
    }
    expect(await w.inTeam(w.ann, team.id)).toEqual([w.ann, w.boss, w.chief].sort());
    const { conversations } = await w.ok(w.ann, 'GET', '/api/chat/conversations');
    expect(conversations.map((c: Row) => c.name)).toContain('Pair');
    expect((await w.rooms(w.ann)).map((r) => [r.name, [...(r.memberIds as string[])].sort()])).toEqual([
      ['Booth', [w.ann, w.boss, w.chief].sort()],
    ]);
  });

  it('are in a room that closes, whether or not the change names them', async () => {
    const w = await world();
    for (const [name, body] of [
      ['one', { access: 'members' }],
      ['two', { access: 'hidden', memberIds: [w.ann] }],
    ] as const) {
      const { id } = await w.room(w.ann, name, 'org');
      const { room } = await w.ok(w.ann, 'PATCH', `/api/chat/rooms/${id}`, body);
      expect([...room.memberIds].sort()).toEqual([w.ann, w.boss, w.chief].sort());
      expect((await w.ok(w.ann, 'PATCH', `/api/chat/rooms/${id}`, { access: 'org' })).room.memberIds).toEqual(
        [],
      );
    }
  });

  it('enter everything on becoming one, all read and without a push, and stay when a member again', async () => {
    const w = await world();
    const team = await w.team(w.ann, 'Pair', []);
    const room = await w.room(w.ann, 'Booth', 'hidden');
    for (let i = 0; i < 3; i++)
      await w.ok(w.ann, 'POST', `/api/chat/conversations/${team.id}/messages`, { text: `old ${i} @bob` });
    const { conversation: direct } = await w.ok(w.ann, 'POST', '/api/chat/directs', { userId: w.chief });
    expect((await w.call(w.bob, 'GET', `/api/chat/conversations/${team.id}/messages`)).status).toBe(404);
    w.sent.length = 0;
    w.pushed.length = 0;
    await w.set(w.bob, 'admin');
    const mine = async () => (await w.ok(w.bob, 'GET', '/api/chat/conversations')).conversations as Row[];
    expect((await mine()).find((c) => c.id === team.id)).toMatchObject({ unread: 0, mentioned: false });
    expect((await mine()).map((c) => c.id)).not.toContain(direct.id);
    expect((await w.ok(w.bob, 'GET', '/api/chat/me')).unreadTotal).toBe(0);
    expect((await w.rooms(w.bob)).find((r) => r.id === room.id)).toMatchObject({ canJoin: true });
    expect(w.pushed).toEqual([]);
    expect(w.sent.some(([, e]) => e.type === 'chat' && e.kind === 'message')).toBe(false);
    // The others see one more person in their lists.
    expect(w.sent.filter(([id]) => id === w.ann).map(([, e]) => e)).toContainEqual({
      type: 'chat',
      kind: 'conversations',
    });
    // What comes next counts.
    await w.ok(w.ann, 'POST', `/api/chat/conversations/${team.id}/messages`, { text: 'new' });
    expect((await mine()).find((c) => c.id === team.id)?.unread).toBe(1);

    await w.set(w.bob, 'member');
    expect((await mine()).map((c) => c.id)).toContain(team.id);
    await w.ok(w.ann, 'PATCH', `/api/chat/teams/${team.id}`, { memberIds: [w.ann, w.boss, w.chief] });
    await w.ok(w.ann, 'PATCH', `/api/chat/rooms/${room.id}`, { memberIds: [w.ann, w.boss, w.chief] });
    expect((await mine()).map((c) => c.id)).not.toContain(team.id);
    expect((await w.rooms(w.bob)).map((r) => r.id)).not.toContain(room.id);
  });

  it('may mute or hide what they are put in, and keep that choice through a change of the channel', async () => {
    const w = await world();
    const team = await w.team(w.ann, 'Pair', [w.bob]);
    const room = await w.room(w.ann, 'Booth', 'members');
    await w.ok(w.boss, 'PATCH', `/api/chat/conversations/${team.id}/settings`, {
      notifications: 'none',
      hidden: true,
    });
    await w.ok(w.boss, 'PATCH', `/api/chat/rooms/${room.id}/settings`, { hidden: true });
    // The members change, and they are named an admin once more: neither brings it back.
    await w.ok(w.ann, 'PATCH', `/api/chat/teams/${team.id}`, { memberIds: [w.ann, w.boss, w.chief] });
    await w.ok(w.ann, 'PATCH', `/api/chat/rooms/${room.id}`, { access: 'hidden' });
    await w.set(w.boss, 'admin');
    await w.ok(w.ann, 'POST', `/api/chat/conversations/${team.id}/messages`, { text: 'one more' });
    const shown = async (who: string) =>
      ((await w.ok(who, 'GET', '/api/chat/conversations')).conversations as Row[]).find(
        (c) => c.id === team.id,
      );
    expect(await shown(w.boss)).toMatchObject({
      notifications: 'none',
      hidden: true,
      unread: 0,
      hasNew: true,
    });
    expect(await shown(w.chief)).toMatchObject({ notifications: 'all', hidden: false, unread: 1 });
    expect((await w.rooms(w.boss)).find((r) => r.id === room.id)).toMatchObject({
      hidden: true,
      canJoin: true,
    });
    // Still in it: whoever hides a channel has not left it.
    expect(await w.inTeam(w.ann, team.id)).toContain(w.boss);
  });

  it('leave everything on becoming external', async () => {
    const w = await world();
    const team = await w.team(w.ann, 'Pair', []);
    await w.room(w.ann, 'Booth', 'members');
    await w.set(w.chief, 'external');
    expect((await w.ok(w.chief, 'GET', '/api/chat/conversations')).conversations).toEqual([]);
    expect(await w.rooms(w.chief)).toEqual([]);
    expect(await w.inTeam(w.ann, team.id)).toEqual([w.ann, w.boss].sort());
  });
});
