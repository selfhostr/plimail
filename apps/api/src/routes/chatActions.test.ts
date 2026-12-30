// Back to unread, leaving a team, and deleting a direct message for oneself (specs/api/chat.md#chatmarkunread,
// #chatleaveteam, #chatdeletedirect).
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
  const dismissed: unknown[][] = [];
  deps.chatPush = {
    read: async (...args) => {
      dismissed.push(args);
      return 0;
    },
    notify: async (_, ids) => {
      pushed.push(...ids);
      return new Map();
    },
  };
  const { app } = createTestApp(deps);
  const cookies = new Map<string, string>();
  const user = async (name: string, instanceAdmin = false): Promise<string> => {
    const { rows } = await t.pool.query('INSERT INTO users (username) VALUES ($1) RETURNING id', [
      `${name}-act-${++n}`,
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
  const { org } = await ok(root, 'POST', '/api/admin/chat/orgs', { name: `Act ${++n}` });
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
    at,
    read,
    say,
    told,
    pushed,
    dismissed,
    direct: async (who: string, peer: string) =>
      (await ok(who, 'POST', '/api/chat/directs', { userId: peer })).conversation.id as string,
    texts: async (who: string, id: string, query = '') =>
      ((await ok(who, 'GET', `${at(id, 'messages')}${query}`)).messages as Row[]).map((m) => m.text),
    total: async (who: string) => (await ok(who, 'GET', '/api/chat/me')).unreadTotal,
  };
}

describe('chat.markUnread', () => {
  it('counts the last message of someone else again, for the caller alone', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    await w.say(w.ann, id, { text: 'one' });
    await w.say(w.ann, id, { text: 'two' });
    await w.say(w.bob, id, { text: 'mine' });
    expect([(await w.seen(w.bob, id))?.unread, await w.total(w.bob)]).toEqual([0, 0]);
    expect(await w.told(w.bob, () => w.ok(w.bob, 'POST', w.at(id, 'unread')))).toEqual(['conversations']);
    expect([(await w.seen(w.bob, id))?.unread, await w.total(w.bob)]).toEqual([1, 1]);
    expect(await w.told(w.ann, () => w.ok(w.bob, 'POST', w.at(id, 'unread')))).toEqual([]);
    const last = (await w.seen(w.bob, id))?.lastMessage as Row;
    await w.read(w.bob, id, last.seq as string);
    expect((await w.seen(w.bob, id))?.unread).toBe(0);
  });

  it('never makes what is unread already read, and does nothing without a message of someone else', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    await w.say(w.ann, id);
    await w.ok(w.ann, 'POST', w.at(id, 'unread'));
    expect((await w.seen(w.ann, id))?.unread).toBe(0);
    await w.say(w.ann, id);
    await w.ok(w.bob, 'POST', w.at(id, 'unread'));
    expect((await w.seen(w.bob, id))?.unread).toBe(2);
  });

  it('is 404 for someone who is not in it', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    expect((await w.call(w.cat, 'POST', w.at(id, 'unread'))).status).toBe(404);
  });
});

describe('chat.leaveTeam', () => {
  const leave = (id: string) => `/api/chat/teams/${id}/leave`;

  it('takes the caller out, their webhooks too, and tells who was in it', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob, w.cat]);
    await w.say(w.bob, id);
    const { url } = await w.ok(w.ann, 'POST', w.at(id, 'webhooks'), { name: 'CI' });
    expect(await w.told(w.bob, () => w.ok(w.ann, 'POST', leave(id)))).toEqual(['conversations']);
    expect(await w.seen(w.ann, id)).toBeUndefined();
    expect((await w.call(w.ann, 'GET', w.at(id, 'messages'))).status).toBe(404);
    const hook = new URL(url as string).pathname;
    expect((await w.call(w.ann, 'POST', hook, { text: 'late' })).status).toBe(404);
    // Its creator is gone: the organisation admin manages it, the others stay.
    expect((await w.call(w.bob, 'DELETE', `/api/chat/teams/${id}`)).status).toBe(403);
    expect(await w.texts(w.bob, id)).toEqual(['hello']);
    await w.members(w.boss, id, [w.ann, w.bob, w.boss]);
    expect(await w.seen(w.ann, id)).toMatchObject({ unread: 0, isNew: true });
  });

  it('keeps an organisation admin in, and everyone in the bot channel', async () => {
    const w = await world();
    const id = await w.team(w.ann, [w.bob]);
    const res = await w.call(w.boss, 'POST', leave(id));
    expect([res.status, (await jsonOf(res)).code]).toEqual([409, 'chat_admin_stays']);
    await t.pool.query('INSERT INTO chat_bot_channels (org_id, conversation_id) VALUES ($1, $2)', [
      w.org,
      id,
    ]);
    const bots = await w.call(w.bob, 'POST', leave(id));
    expect([bots.status, (await jsonOf(bots)).code]).toEqual([409, 'chat_bot_channel_stays']);
    expect(await w.seen(w.bob, id)).toBeDefined();
  });

  it('is 404 for a team they are not in, one of another organisation, and a direct message', async () => {
    const [w, other] = [await world(), await world()];
    const id = await w.team(w.ann, [w.bob]);
    for (const [who, target] of [
      [w.cat, id],
      [w.bob, await other.team(other.ann, [])],
      [w.bob, await w.direct(w.bob, w.ann)],
    ] as const)
      expect((await w.call(who, 'POST', leave(target))).status).toBe(404);
    expect(await w.seen(w.bob, id)).toBeDefined();
  });
});

describe('chat.deleteDirect', () => {
  const remove = (id: string) => `/api/chat/directs/${id}`;

  it('empties it for the caller alone, in the list, the pages, the search and the counts', async () => {
    const w = await world();
    const id = await w.direct(w.ann, w.bob);
    await w.say(w.ann, id, { text: 'secret plan' });
    await w.say(w.bob, id, { text: 'secret answer' });
    expect(await w.told(w.bob, () => w.ok(w.ann, 'DELETE', remove(id)))).toEqual([]);
    expect(await w.seen(w.ann, id)).toBeUndefined();
    expect(await w.total(w.ann)).toBe(0);
    for (const page of ['', '?after=0', '?around=1', '?before=999999999'])
      expect(await w.texts(w.ann, id, page)).toEqual([]);
    expect((await w.ok(w.ann, 'GET', '/api/chat/search?q=secret')).messages).toEqual([]);
    expect(w.dismissed.at(-1)?.slice(0, 2)).toEqual([w.ann, id]);
    // The other person keeps everything.
    expect(await w.texts(w.bob, id)).toEqual(['secret plan', 'secret answer']);
    expect((await w.ok(w.bob, 'GET', '/api/chat/search?q=secret')).messages).toHaveLength(2);
    expect((await w.seen(w.bob, id))?.unread).toBe(0);
  });

  it('comes back with the next message, holding that one only', async () => {
    const w = await world();
    const id = await w.direct(w.ann, w.bob);
    await w.say(w.ann, id, { text: 'before' });
    await w.ok(w.ann, 'DELETE', remove(id));
    await w.say(w.bob, id, { text: 'after' });
    expect(await w.seen(w.ann, id)).toMatchObject({
      unread: 1,
      hidden: false,
      lastMessage: { excerpt: 'after' },
    });
    expect(await w.texts(w.ann, id)).toEqual(['after']);
    const page = await w.ok(w.ann, 'GET', w.at(id, 'messages'));
    expect(page).toMatchObject({ hasBefore: false, hasAfter: false });
    // Unread again stops at what is still there.
    await w.ok(w.ann, 'DELETE', remove(id));
    await w.ok(w.ann, 'POST', w.at(id, 'unread'));
    expect(await w.total(w.ann)).toBe(0);
  });

  it('comes back empty when the caller opens it again', async () => {
    const w = await world();
    const id = await w.direct(w.ann, w.bob);
    await w.say(w.bob, id, { text: 'before' });
    await w.ok(w.ann, 'DELETE', remove(id));
    expect(await w.direct(w.ann, w.bob)).toBe(id);
    expect(await w.seen(w.ann, id)).toMatchObject({ hidden: false, lastMessage: null, lastMessageAt: null });
    expect(await w.texts(w.ann, id)).toEqual([]);
  });

  it('is 404 for a team, and for a direct message of two others', async () => {
    const w = await world();
    const id = await w.direct(w.ann, w.bob);
    await w.say(w.ann, id);
    expect((await w.call(w.cat, 'DELETE', remove(id))).status).toBe(404);
    const team = await w.team(w.ann, [w.bob]);
    await w.say(w.ann, team);
    expect((await w.call(w.ann, 'DELETE', remove(team))).status).toBe(404);
    expect(await w.texts(w.ann, team)).toEqual(['hello']);
    expect(await w.texts(w.ann, id)).toEqual(['hello']);
  });
});
