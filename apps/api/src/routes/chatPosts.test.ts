// Posts channels (specs/api/chat.md#posts-channels): a team made a posts channel, posts with a title, replies,
// the list by latest activity, and that a plain channel refuses titles and replies.
import type { WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatPushMessage } from '../chat/push.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function user(name = 'u'): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `${name}${++n}`,
  ]);
  return r?.id as string;
}

async function world() {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test' });
  deps.db = t.db;
  const { app } = createTestApp(deps);
  const sent: Array<[string, WsServerEvent]> = [];
  const pushed: ChatPushMessage[] = [];
  deps.chatPush = {
    read: async () => 0,
    notify: async (m) => {
      pushed.push(m);
      return new Map();
    },
  };
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const root = await user('root');
  deps.users.add(root, true);
  const cookies = new Map<string, string>();
  const as = async (id: string) => {
    let c = cookies.get(id);
    if (!c) {
      deps.users.add(id, id === root);
      c = await loginCookie(deps, { userId: id });
      cookies.set(id, c);
    }
    return c;
  };
  const call = async (who: string, method: string, path: string, body?: unknown, headers: Row = {}) =>
    app.request(path, {
      method,
      headers: {
        cookie: await as(who),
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
  /** An org with an admin (not in the team), two members and a team of the two members. */
  const org = async (name: string, posts = true) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    const people: string[] = [];
    for (const role of ['admin', 'member', 'member']) {
      const id = await user(name);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role });
      people.push(id);
    }
    const [admin, m1, m2] = people as [string, string, string];
    const { team } = await ok(admin, 'POST', '/api/chat/teams', {
      name: `${name}-team`,
      memberIds: [m1, m2],
      posts,
    });
    return { id: o.id as string, admin, m1, m2, team: team.id as string };
  };
  const post = (who: string, conv: string, body: Row) =>
    call(who, 'POST', `/api/chat/conversations/${conv}/messages`, body);
  return { deps, call, ok, org, post, sent, pushed };
}

describe('chat posts', () => {
  it('a posts channel lists posts by latest activity with their reply counts', async () => {
    const w = await world();
    const a = await w.org('P1');
    const first = (await jsonOf(await w.post(a.m1, a.team, { title: 'First', text: '# Body one' }))).message;
    const second = (await jsonOf(await w.post(a.m2, a.team, { title: 'Second', text: 'two' }))).message;
    expect(first).toMatchObject({ title: 'First', parentId: null, text: '# Body one' });
    let list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`);
    expect(list.posts.map((p: Row) => p.title)).toEqual(['Second', 'First']);
    const reply = (await jsonOf(await w.post(a.m2, a.team, { parentId: first.id, text: 'a **reply**' })))
      .message;
    expect(reply).toMatchObject({ title: null, parentId: first.id });
    list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`);
    expect(list.posts.map((p: Row) => [p.title, p.replyCount])).toEqual([
      ['First', 1],
      ['Second', 0],
    ]);
    expect(list.posts[0]).toMatchObject({
      authorName: expect.any(String),
      excerpt: 'Body one',
      deleted: false,
    });
    expect(list.hasMore).toBe(false);
    const view = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts/${first.id}`);
    expect(view.post.id).toBe(first.id);
    expect(view.replies.map((r: Row) => r.id)).toEqual([reply.id]);
    // The post of the list is not the reply, and a reply is not a post.
    expect((await w.call(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts/${reply.id}`)).status).toBe(
      404,
    );
    // Pages: before the last activity of the previous page.
    const page = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts?limit=1`);
    expect(page).toMatchObject({ hasMore: true });
    const next = await w.ok(
      a.m1,
      'GET',
      `/api/chat/conversations/${a.team}/posts?limit=1&before=${encodeURIComponent(page.posts[0].lastActivityAt)}`,
    );
    expect(next.posts.map((p: Row) => p.id)).toEqual([second.id]);
    expect(next.hasMore).toBe(false);
  });

  it('a deleted post loses its title; replies and counts stay consistent', async () => {
    const w = await world();
    const a = await w.org('P2');
    const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'Gone', text: 'x' }))).message;
    const r = (await jsonOf(await w.post(a.m2, a.team, { parentId: p.id, text: 'r' }))).message;
    await w.ok(a.m2, 'DELETE', `/api/chat/conversations/${a.team}/messages/${r.id}`);
    await w.ok(a.m1, 'DELETE', `/api/chat/conversations/${a.team}/messages/${p.id}`);
    const list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`);
    expect(list.posts[0]).toMatchObject({ title: null, deleted: true, replyCount: 0, excerpt: '' });
    const view = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts/${p.id}`);
    expect(view.post).toMatchObject({ title: null, deletedAt: expect.any(String) });
  });

  it('refuses titles and replies in a plain channel, and bad replies in a posts channel', async () => {
    const w = await world();
    const plain = await w.org('P3', false);
    const res = await w.post(plain.m1, plain.team, { title: 'T', text: 'x' });
    expect(res.status).toBe(400);
    expect((await jsonOf(res)).code).toBe('chat_not_posts');
    expect((await w.post(plain.m1, plain.team, { text: 'plain' })).status).toBe(201);
    expect((await w.call(plain.m1, 'GET', `/api/chat/conversations/${plain.team}/posts`)).status).toBe(400);
    const a = await w.org('P4');
    const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'T', text: 'x' }))).message;
    const r = (await jsonOf(await w.post(a.m1, a.team, { parentId: p.id, text: 'r' }))).message;
    expect((await w.post(a.m1, a.team, { parentId: r.id, text: 'nested' })).status).toBe(400);
    expect((await w.post(a.m1, a.team, { parentId: p.id, title: 'no', text: 'r' })).status).toBe(400);
    // A post of another org's channel is not a post here.
    const b = await w.org('P5');
    expect((await w.post(b.m1, b.team, { parentId: p.id, text: 'r' })).status).toBe(400);
    // An old client posts a plain message: it is a post without a title.
    const old = (await jsonOf(await w.post(a.m1, a.team, { text: 'old client' }))).message;
    expect(old).toMatchObject({ title: null, parentId: null });
    const list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`);
    expect(list.posts.some((x: Row) => x.id === old.id && x.title === null)).toBe(true);
  });

  it('the creator or an admin switches a team to posts; others may not; non-members see nothing', async () => {
    const w = await world();
    const a = await w.org('P6', false);
    expect((await w.call(a.m2, 'PATCH', `/api/chat/teams/${a.team}`, { posts: true })).status).toBe(403);
    const { team } = await w.ok(a.admin, 'PATCH', `/api/chat/teams/${a.team}`, { posts: true });
    expect(team.posts).toBe(true);
    const { conversations } = await w.ok(a.m1, 'GET', '/api/chat/conversations');
    expect(conversations.find((c: Row) => c.id === a.team)?.posts).toBe(true);
    const b = await w.org('P7');
    expect((await w.call(b.m1, 'GET', `/api/chat/conversations/${a.team}/posts`)).status).toBe(404);
    const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'T', text: 'x' }))).message;
    expect((await w.call(b.m1, 'GET', `/api/chat/conversations/${b.team}/posts/${p.id}`)).status).toBe(404);
  });

  it('shows a post as the last message of the conversation by its title', async () => {
    const w = await world();
    const a = await w.org('P8');
    await w.post(a.m1, a.team, { title: 'Release plan', text: 'long body' });
    const { conversations } = await w.ok(a.m2, 'GET', '/api/chat/conversations');
    expect(conversations.find((c: Row) => c.id === a.team)?.lastMessage.excerpt).toBe('Release plan');
  });

  it('says a post without its Markdown marks in the list, the last message and the push; a plain channel keeps them', async () => {
    const w = await world();
    const a = await w.org('P9');
    const text = '**Failles exploitées** - PHP\n\n- voir [exemple.com](https://exemple.com/x)';
    const plain = 'Failles exploitées - PHP voir exemple.com';
    await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, { text });
    const { posts } = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/posts`);
    expect(posts[0]).toMatchObject({ title: null, excerpt: plain });
    const last = async (id: string) =>
      (await w.ok(a.m2, 'GET', '/api/chat/conversations')).conversations.find((c: Row) => c.id === id)
        .lastMessage.excerpt;
    expect(await last(a.team)).toBe(plain);
    await vi.waitFor(() => expect(w.pushed.map((m) => m.excerpt)).toEqual([plain]));
    // The message itself is what was written.
    const view = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/posts/${posts[0].id}`);
    expect(view.post.text).toBe(text);
    await w.ok(a.admin, 'PATCH', `/api/chat/teams/${a.team}`, { posts: false });
    expect(await last(a.team)).toBe(
      '**Failles exploitées** - PHP - voir [exemple.com](https://exemple.com/x)',
    );
  });
});
