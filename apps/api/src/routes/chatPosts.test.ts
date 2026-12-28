// Posts channels (specs/api/chat.md#posts-channels): a team made a posts channel, posts with a title, replies,
// the list by latest activity, and that a plain channel refuses titles and replies.
import type { WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatPushMessage } from '../chat/push.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

const GIF = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 3, 0, 0, 0, 0, 0x3b]);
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
  /** An org with an admin, two members, a team of the three, and `out`, a member of the org who is not in it. */
  const org = async (name: string, posts = true) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    const people: string[] = [];
    for (const role of ['admin', 'member', 'member', 'member']) {
      const id = await user(name);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role });
      people.push(id);
    }
    const [admin, m1, m2, out] = people as [string, string, string, string];
    const { team } = await ok(admin, 'POST', '/api/chat/teams', {
      name: `${name}-team`,
      memberIds: [m1, m2],
      posts,
    });
    return { id: o.id as string, admin, m1, m2, out, team: team.id as string };
  };
  const post = (who: string, conv: string, body: Row) =>
    call(who, 'POST', `/api/chat/conversations/${conv}/messages`, body);
  return { deps, app, call, ok, org, post, sent, pushed, root, user };
}

describe('chat posts', () => {
  it('a post of a person and one of a webhook are unread for the others, who are told; not for its author', async () => {
    const w = await world();
    const a = await w.org('P0');
    const unread = async (who: string) => {
      const { conversations } = await w.ok(who, 'GET', '/api/chat/conversations');
      return conversations.find((c: Row) => c.id === a.team)?.unread;
    };
    const { url } = await w.ok(a.admin, 'POST', `/api/chat/conversations/${a.team}/webhooks`, { name: 'CI' });
    w.sent.length = 0;
    await w.post(a.m1, a.team, { title: 'By a person', text: 'one' });
    expect([await unread(a.admin), await unread(a.m1), await unread(a.m2)]).toEqual([1, 0, 1]);
    const hook = await w.app.request(url as string, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Build failed' }),
    });
    expect(hook.status).toBe(201);
    expect([await unread(a.admin), await unread(a.m1), await unread(a.m2)]).toEqual([2, 1, 2]);
    const told = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'message').map(([u]) => u);
    expect(told.sort()).toEqual([a.admin, a.m1, a.m2, a.admin, a.m1, a.m2].sort());
  });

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
    // A deleted post with no live reply leaves the list; it can still be opened, as deleted.
    const list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`);
    expect(list.posts).toEqual([]);
    const view = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts/${p.id}`);
    expect(view.post).toMatchObject({ title: null, deletedAt: expect.any(String) });
  });

  it('a deleted post with a live reply stays in the list as deleted', async () => {
    const w = await world();
    const a = await w.org('P2b');
    const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'Kept', text: 'x' }))).message;
    await w.post(a.m2, a.team, { parentId: p.id, text: 'still here' });
    await w.ok(a.m1, 'DELETE', `/api/chat/conversations/${a.team}/messages/${p.id}`);
    const list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`);
    expect(list.posts).toHaveLength(1);
    expect(list.posts[0]).toMatchObject({ id: p.id, title: null, deleted: true, replyCount: 1 });
  });

  it('the list pages skip deleted posts without a reply', async () => {
    const w = await world();
    const a = await w.org('P2c');
    const ids: string[] = [];
    for (const t of ['A', 'B', 'C', 'D']) {
      ids.push((await jsonOf(await w.post(a.m1, a.team, { title: t, text: t }))).message.id);
      await new Promise((r) => setTimeout(r, 5));
    }
    await w.ok(a.m1, 'DELETE', `/api/chat/conversations/${a.team}/messages/${ids[2]}`);
    const base = `/api/chat/conversations/${a.team}/posts`;
    const p1 = await w.ok(a.m1, 'GET', `${base}?limit=2`);
    expect(p1.posts.map((p: Row) => p.title)).toEqual(['D', 'B']);
    expect(p1.hasMore).toBe(true);
    const p2 = await w.ok(
      a.m1,
      'GET',
      `${base}?limit=2&before=${encodeURIComponent(p1.posts[1].lastActivityAt)}`,
    );
    expect(p2.posts.map((p: Row) => p.title)).toEqual(['A']);
    expect(p2.hasMore).toBe(false);
  });

  describe('who deletes in a posts channel', () => {
    const del = (w: Awaited<ReturnType<typeof world>>, who: string, conv: string, id: string) =>
      w.call(who, 'DELETE', `/api/chat/conversations/${conv}/messages/${id}`);
    const view = async (w: Awaited<ReturnType<typeof world>>, who: string, conv: string, id: string) =>
      (await w.ok(who, 'GET', `/api/chat/conversations/${conv}/posts/${id}`)) as {
        post: Row;
        replies: Row[];
      };

    it('an author deletes their own post only; the replies of others stay', async () => {
      const w = await world();
      const a = await w.org('D1');
      const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'Mine', text: 'x' }))).message;
      const r = (await jsonOf(await w.post(a.m2, a.team, { parentId: p.id, text: 'theirs' }))).message;
      // Another member may neither delete the post nor, as author of the reply, touch the post.
      expect((await del(w, a.m2, a.team, p.id)).status).toBe(403);
      expect((await del(w, a.m1, a.team, r.id)).status).toBe(403);
      w.sent.length = 0;
      expect((await del(w, a.m1, a.team, p.id)).status).toBe(200);
      const v = await view(w, a.m1, a.team, p.id);
      expect(v.post.deletedAt).toEqual(expect.any(String));
      expect(v.replies[0]?.deletedAt).toBeNull();
      // One delete event per member for the one message deleted (the reply of another is not touched).
      const events = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'delete');
      expect(events.map(([u]) => u).sort()).toEqual([a.admin, a.m1, a.m2].sort());
      expect(events.map(([, e]) => (e as { messageId?: string }).messageId)).toEqual([p.id, p.id, p.id]);
    });

    it('the creator and an organisation admin delete any post, a webhook one and the replies with it', async () => {
      const w = await world();
      const a = await w.org('D2');
      // The team was made by the org admin; make a second channel made by a plain member (its creator).
      const { team } = await w.ok(a.m1, 'POST', '/api/chat/teams', {
        name: 'D2-m1',
        memberIds: [a.m2, a.admin],
        posts: true,
      });
      const conv = team.id as string;
      const p = (await jsonOf(await w.post(a.m2, conv, { title: 'T', text: 'x' }))).message;
      const r1 = (await jsonOf(await w.post(a.m2, conv, { parentId: p.id, text: 'r1' }))).message;
      const r2 = (await jsonOf(await w.post(a.admin, conv, { parentId: p.id, text: 'r2' }))).message;
      // A non-creator, non-admin member may not; the creator may delete someone else's post and its replies.
      expect((await del(w, a.m2, conv, r2.id)).status).toBe(403);
      w.sent.length = 0;
      expect((await del(w, a.m1, conv, p.id)).status).toBe(200);
      const v = await view(w, a.m1, conv, p.id);
      expect([v.post, ...v.replies].every((m) => typeof m.deletedAt === 'string')).toBe(true);
      expect(w.sent.filter(([u, e]) => u === a.m1 && e.type === 'chat' && e.kind === 'delete')).toHaveLength(
        3,
      );
      expect(r1.id).not.toBe(r2.id);
      const list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${conv}/posts`);
      expect(list.posts).toEqual([]);
      // An admin (member of the channel) deletes a single reply of someone else; the rest stays.
      const p2 = (await jsonOf(await w.post(a.m2, conv, { title: 'T2', text: 'x' }))).message;
      const q1 = (await jsonOf(await w.post(a.m2, conv, { parentId: p2.id, text: 'q1' }))).message;
      await w.post(a.m2, conv, { parentId: p2.id, text: 'q2' });
      expect((await del(w, a.admin, conv, q1.id)).status).toBe(200);
      const v2 = await view(w, a.m2, conv, p2.id);
      expect(v2.post.deletedAt).toBeNull();
      expect(v2.replies.map((m) => m.deletedAt === null)).toEqual([false, true]);
    });

    it('a manager deletes a post made by a webhook, with the files of a reply', async () => {
      const w = await world();
      const a = await w.org('D3');
      const { url } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/webhooks`, { name: 'CI' });
      const hook = await w.app.request(url as string, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'Build failed',
          title: 'ci',
          status: 'bad',
          fields: [{ label: 'Job', value: 'unit' }],
        }),
      });
      expect(hook.status).toBeLessThan(300);
      const list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`);
      const hookPost = list.posts[0] as Row;
      expect(hookPost.excerpt).toBe('Build failed');
      const up = await w.call(a.m1, 'POST', `/api/chat/conversations/${a.team}/attachments`, GIF, {
        'x-filename': 'a.gif',
        'content-type': 'image/gif',
      });
      const { attachment } = await jsonOf(up);
      const reply = (
        await jsonOf(
          await w.post(a.m1, a.team, {
            parentId: hookPost.id,
            text: 'looking',
            attachmentIds: [attachment.id],
          }),
        )
      ).message;
      // Another member may not delete a webhook's post, nor someone who is not in the team; the organisation admin may.
      expect((await del(w, a.m2, a.team, hookPost.id as string)).status).toBe(403);
      expect((await del(w, a.out, a.team, hookPost.id as string)).status).toBe(404);
      expect((await del(w, a.admin, a.team, hookPost.id as string)).status).toBe(200);
      const v = await view(w, a.m1, a.team, hookPost.id as string);
      expect([v.post, ...v.replies].every((m) => typeof m.deletedAt === 'string')).toBe(true);
      expect(await q('SELECT 1 FROM chat_attachments WHERE message_id = $1', [reply.id])).toEqual([]);
      expect(v.post).toMatchObject({ card: null, text: '', webhook: true });
      expect((await w.call(a.m1, 'GET', attachment.url)).status).toBe(404);
      expect((await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`)).posts).toEqual([]);
    });

    it('other members, non-members and other organisations get nothing deleted', async () => {
      const w = await world();
      const a = await w.org('D4');
      const b = await w.org('D5');
      const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'Mine', text: 'x' }))).message;
      expect((await del(w, a.m2, a.team, p.id)).status).toBe(403);
      expect((await del(w, b.admin, a.team, p.id)).status).toBe(404);
      expect((await del(w, b.m1, a.team, p.id)).status).toBe(404);
      // Of the organisation, not of the channel.
      expect((await del(w, a.out, a.team, p.id)).status).toBe(404);
      expect((await del(w, a.m1, a.team, p.id)).status).toBe(200);
    });

    it('ordinary channels and direct messages keep the rule: the author only, even for an admin', async () => {
      const w = await world();
      const a = await w.org('D6', false);
      const { team: own } = await w.ok(a.admin, 'POST', '/api/chat/teams', {
        name: 'D6-plain',
        memberIds: [a.m1, a.admin],
      });
      const m = (await jsonOf(await w.post(a.m1, own.id, { text: 'hi' }))).message;
      expect((await del(w, a.admin, own.id, m.id)).status).toBe(403);
      expect((await del(w, a.m1, own.id, m.id)).status).toBe(200);
      const { conversation } = await w.ok(a.m1, 'POST', '/api/chat/directs', { userId: a.m2 });
      const d = (await jsonOf(await w.post(a.m1, conversation.id, { text: 'psst' }))).message;
      expect((await del(w, a.m2, conversation.id, d.id)).status).toBe(403);
      expect((await del(w, a.m1, conversation.id, d.id)).status).toBe(200);
    });

    it('the creator of a webhook who is a plain member deletes its post alone; the replies stay', async () => {
      const w = await world();
      const a = await w.org('D7');
      const { url } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/webhooks`, { name: 'CI' });
      await w.app.request(url as string, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Deploy done' }),
      });
      const hookPost = (await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/posts`)).posts[0] as Row;
      await w.post(a.m2, a.team, { parentId: hookPost.id, text: 'thanks' });
      expect((await del(w, a.m2, a.team, hookPost.id as string)).status).toBe(403);
      expect((await del(w, a.m1, a.team, hookPost.id as string)).status).toBe(200);
      const v = await view(w, a.m2, a.team, hookPost.id as string);
      expect(v.post.deletedAt).toEqual(expect.any(String));
      expect(v.replies[0]?.deletedAt).toBeNull();
    });
  });

  describe('a webhook message in an ordinary channel', () => {
    const del = (w: Awaited<ReturnType<typeof world>>, who: string, conv: string, id: string) =>
      w.call(who, 'DELETE', `/api/chat/conversations/${conv}/messages/${id}`);
    const hookMessage = async (
      w: Awaited<ReturnType<typeof world>>,
      creator: string,
      conv: string,
      body: Row,
    ) => {
      const { url } = await w.ok(creator, 'POST', `/api/chat/conversations/${conv}/webhooks`, { name: 'CI' });
      const res = await w.app.request(url as string, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBeLessThan(300);
      const { messages } = await w.ok(creator, 'GET', `/api/chat/conversations/${conv}/messages`);
      return (messages as Row[]).at(-1) as Row;
    };
    const plain = async (w: Awaited<ReturnType<typeof world>>, name: string) => {
      const a = await w.org(name, false);
      // The team made by the admin, the admin a member of it (a manager in the conversation).
      await w.ok(a.admin, 'PATCH', `/api/chat/teams/${a.team}`, { memberIds: [a.m1, a.m2, a.admin] });
      return a;
    };

    it('a manager and the webhook creator delete it, with its card; others are refused', async () => {
      const w = await world();
      const a = await plain(w, 'H1');
      const card = {
        text: 'Disk 91 %',
        title: 'disk',
        status: 'warn',
        fields: [{ label: 'Host', value: 'dev' }],
      };
      const m = await hookMessage(w, a.m1, a.team, card);
      expect(m.card).not.toBeNull();
      expect((await del(w, a.m2, a.team, m.id as string)).status).toBe(403);
      expect((await del(w, a.admin, a.team, m.id as string)).status).toBe(200);
      const gone = (await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/messages`)).messages.at(-1);
      expect(gone).toMatchObject({ card: null, text: '', deletedAt: expect.any(String) });
      const m2 = await hookMessage(w, a.m1, a.team, { text: 'again' });
      expect((await del(w, a.m1, a.team, m2.id as string)).status).toBe(200);
      // Editing a webhook's message stays refused to everyone.
      const m3 = await hookMessage(w, a.m1, a.team, { text: 'third' });
      const edit = await w.call(a.m1, 'PATCH', `/api/chat/conversations/${a.team}/messages/${m3.id}`, {
        text: 'x',
      });
      expect(edit.status).toBe(403);
    });

    it('a manager still cannot delete what a person wrote there', async () => {
      const w = await world();
      const a = await plain(w, 'H2');
      const m = (await jsonOf(await w.post(a.m1, a.team, { text: 'mine' }))).message;
      expect((await del(w, a.admin, a.team, m.id)).status).toBe(403);
    });

    it('the creator loses the right on leaving the conversation or when the webhook is revoked', async () => {
      const w = await world();
      const a = await plain(w, 'H3');
      const m = await hookMessage(w, a.m1, a.team, { text: 'one' });
      const other = await hookMessage(w, a.m2, a.team, { text: 'two' });
      // Revoked webhook: the message keeps no creator, so only a manager may.
      const { webhooks } = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/webhooks`);
      const mine = (webhooks as Row[]).find((x) => x.mine === true) as Row;
      await w.ok(a.m2, 'DELETE', `/api/chat/conversations/${a.team}/webhooks/${mine.id}`);
      expect((await del(w, a.m2, a.team, other.id as string)).status).toBe(403);
      // Left the conversation: not found for them.
      await w.ok(a.admin, 'PATCH', `/api/chat/teams/${a.team}`, { memberIds: [a.m2, a.admin] });
      expect((await del(w, a.m1, a.team, m.id as string)).status).toBe(404);
      expect((await del(w, a.admin, a.team, m.id as string)).status).toBe(200);
      expect((await del(w, a.admin, a.team, other.id as string)).status).toBe(200);
    });
  });

  describe('names and webhook replies', () => {
    const hook = async (w: Awaited<ReturnType<typeof world>>, who: string, conv: string) => {
      const { url } = await w.ok(who, 'POST', `/api/chat/conversations/${conv}/webhooks`, { name: 'Veille' });
      const call = (body: Row) =>
        w.app.request(url as string, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      return call;
    };
    const posts = async (w: Awaited<ReturnType<typeof world>>, who: string, conv: string) =>
      (await w.ok(who, 'GET', `/api/chat/conversations/${conv}/posts`)).posts as Row[];

    it('a webhook title becomes the post title; a plain text is named by its first line', async () => {
      const w = await world();
      const a = await w.org('N1');
      const call = await hook(w, a.m1, a.team);
      const first = await call({ text: 'Rien de neuf.', title: 'Rapport hebdo', status: 'warn' });
      expect(first.status).toBe(201);
      await new Promise((r) => setTimeout(r, 5));
      await call({
        text: '## **Veille du 21 déc.**\nRien de neuf depuis [7h46](https://x.test) : verdict inchangé.',
      });
      const [plain, titled] = await posts(w, a.m2, a.team);
      expect(titled).toMatchObject({ title: 'Rapport hebdo', heading: 'Rapport hebdo', status: 'warn' });
      expect(titled?.preview).toBe('Rien de neuf.');
      expect(plain).toMatchObject({
        title: null,
        heading: 'Veille du 21 déc.',
        preview: 'Rien de neuf depuis 7h46 : verdict inchangé.',
        status: null,
      });
      const v = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/posts/${plain?.id}`);
      expect(v).toMatchObject({
        heading: 'Veille du 21 déc.',
        bodyStart: '## **Veille du 21 déc.**\n'.length,
      });
      const v2 = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/posts/${titled?.id}`);
      expect(v2).toMatchObject({ heading: 'Rapport hebdo', bodyStart: 0 });
      expect(v2.post.title).toBe('Rapport hebdo');
    });

    it('a post of files only is named by its first file', async () => {
      const w = await world();
      const a = await w.org('N2');
      const up = await w.call(a.m1, 'POST', `/api/chat/conversations/${a.team}/attachments`, GIF, {
        'x-filename': 'plan.gif',
        'content-type': 'image/gif',
      });
      const { attachment } = await jsonOf(up);
      await w.post(a.m1, a.team, { text: '', attachmentIds: [attachment.id] });
      const [p] = await posts(w, a.m2, a.team);
      expect(p).toMatchObject({ heading: 'plan.gif', preview: '' });
    });

    it('counts the files of a post and of its replies in the list', async () => {
      const w = await world();
      const a = await w.org('N2b');
      const upload = async (name: string) =>
        (
          await jsonOf(
            await w.call(a.m1, 'POST', `/api/chat/conversations/${a.team}/attachments`, GIF, {
              'x-filename': name,
              'content-type': 'image/gif',
            }),
          )
        ).attachment;
      const one = await upload('un.gif');
      const two = await upload('deux.gif');
      const post = (
        await jsonOf(await w.post(a.m1, a.team, { title: 'P', text: 'x', attachmentIds: [one.id] }))
      ).message;
      await w.post(a.m1, a.team, { parentId: post.id, text: 'r', attachmentIds: [two.id] });
      await w.post(a.m1, a.team, { title: 'Sans', text: 'y' });
      const list = await posts(w, a.m2, a.team);
      expect(list.map((p: Row) => [p.title, p.fileCount])).toEqual([
        ['Sans', 0],
        ['P', 2],
      ]);
    });

    it('replyTo makes a reply of an earlier post of the same webhook', async () => {
      const w = await world();
      const a = await w.org('N3');
      const call = await hook(w, a.m1, a.team);
      const first = await jsonOf(await call({ text: 'Part one', title: 'Report' }));
      const more = await call({ text: 'Part two', replyTo: first.id });
      expect(more.status).toBe(201);
      const list = await posts(w, a.m2, a.team);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: first.id, replyCount: 1 });
      const v = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/posts/${first.id}`);
      expect(v.replies.map((r: Row) => r.text)).toEqual(['Part two']);
      // Refusals: with a title, another webhook's post, a person's post, a reply, deleted, not a posts channel.
      const code = async (r: Response) => (await jsonOf(r)).code;
      const withTitle = await call({ text: 'x', title: 't', replyTo: first.id });
      expect([withTitle.status, await code(withTitle)]).toEqual([400, 'chat_reply_title']);
      const other = await hook(w, a.m1, a.team);
      const foreign = await other({ text: 'x', replyTo: first.id });
      expect([foreign.status, await code(foreign)]).toEqual([400, 'chat_reply_to_invalid']);
      const person = (await jsonOf(await w.post(a.m2, a.team, { title: 'P', text: 'p' }))).message;
      expect(await code(await call({ text: 'x', replyTo: person.id }))).toBe('chat_reply_to_invalid');
      const replyId = v.replies[0].id;
      expect(await code(await call({ text: 'x', replyTo: replyId }))).toBe('chat_reply_to_invalid');
      await w.ok(a.admin, 'PATCH', `/api/chat/teams/${a.team}`, { memberIds: [a.m1, a.m2, a.admin] });
      await w.ok(a.admin, 'DELETE', `/api/chat/conversations/${a.team}/messages/${first.id}`);
      expect(await code(await call({ text: 'x', replyTo: first.id }))).toBe('chat_reply_to_deleted');
      const plain = await w.org('N4', false);
      const plainCall = await hook(w, plain.m1, plain.team);
      const res = await plainCall({ text: 'x', replyTo: first.id });
      expect([res.status, await code(res)]).toEqual([400, 'chat_not_posts']);
      expect((await w.call(a.m1, 'GET', `/api/chat/conversations/${a.team}/messages`)).status).toBe(200);
    });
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

  it('a channel switched to posts gives nobody a right on what was written before', async () => {
    const w = await world();
    const a = await w.org('Switch', false);
    const { team } = await w.ok(a.m1, 'POST', '/api/chat/teams', { name: 'Switch-own', memberIds: [a.m2] });
    const at = (id: string) => `/api/chat/conversations/${team.id}/messages/${id}`;
    const send = async (who: string, text: string) =>
      (await jsonOf(await w.post(who, team.id, { text }))).message.id as string;
    const old = await send(a.m2, 'refused');
    const second = await send(a.m2, 'second');
    await new Promise((r) => setTimeout(r, 5));
    await w.ok(a.m1, 'PATCH', `/api/chat/teams/${team.id}`, { posts: true });
    const { conversations } = await w.ok(a.m1, 'GET', '/api/chat/conversations');
    const since = conversations.find((c: Row) => c.id === team.id).postsSince;
    expect(Date.parse(since)).toBeGreaterThan(0);
    // Neither the creator who switched it, nor an administrator, rewrites it; its author still does.
    for (const who of [a.m1, a.admin]) {
      const res = await w.call(who, 'PATCH', at(old), { text: 'agreed' });
      expect([res.status, (await jsonOf(res)).code]).toEqual([403, 'chat_not_author']);
    }
    expect((await w.ok(a.m2, 'PATCH', at(old), { text: 'refused.' })).message.text).toBe('refused.');
    // Deleting it: the administrators of the organisation as before, not the creator.
    expect((await w.call(a.m1, 'DELETE', at(old))).status).toBe(403);
    await w.ok(a.admin, 'DELETE', at(old));
    await w.ok(a.m2, 'DELETE', at(second));
    // A post made since is everybody's, and its manager's to delete.
    const fresh = await send(a.m2, 'a post');
    expect((await w.ok(a.m1, 'PATCH', at(fresh), { text: 'a better post' })).message.editedBy.id).toBe(a.m1);
    await w.ok(a.m1, 'DELETE', at(fresh));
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

describe('editing a post', () => {
  const edit = (w: Awaited<ReturnType<typeof world>>, who: string, conv: string, id: string, body: Row) =>
    w.call(who, 'PATCH', `/api/chat/conversations/${conv}/messages/${id}`, body);

  it('changes the title and the text of a post, the list and the others hear it, files stay', async () => {
    const w = await world();
    const a = await w.org('E1');
    const p = (await jsonOf(await w.post(a.m1, a.team, { title: '🚀 Launch', text: 'first' }))).message;
    w.sent.length = 0;
    const res = await edit(w, a.m1, a.team, p.id, { title: '🚀 Launch day', text: 'second' });
    expect(res.status).toBe(200);
    expect((await jsonOf(res)).message).toMatchObject({
      title: '🚀 Launch day',
      text: 'second',
      editedAt: expect.any(String),
    });
    const list = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/posts`);
    expect(list.posts[0]).toMatchObject({ title: '🚀 Launch day', heading: '🚀 Launch day' });
    const edits = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'edit');
    expect(edits.map(([u]) => u).sort()).toEqual([a.admin, a.m1, a.m2].sort());
  });

  it('a title alone, or a text alone, is enough; the same values change nothing', async () => {
    const w = await world();
    const a = await w.org('E2');
    const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'T', text: 'body' }))).message;
    expect(
      (await jsonOf(await edit(w, a.m1, a.team, p.id, { title: 'T2', text: 'body' }))).message,
    ).toMatchObject({
      title: 'T2',
      text: 'body',
      editedAt: expect.any(String),
    });
    const same = await jsonOf(await edit(w, a.m1, a.team, p.id, { title: 'T2', text: 'body' }));
    w.sent.length = 0;
    await edit(w, a.m1, a.team, p.id, { title: 'T2', text: 'body' });
    expect(w.sent.filter(([, e]) => e.type === 'chat')).toEqual([]);
    expect(same.message.editedAt).toBeTruthy();
    const text = await jsonOf(await edit(w, a.m1, a.team, p.id, { text: 'body 2' }));
    expect(text.message).toMatchObject({ title: 'T2', text: 'body 2' });
  });

  it('gives a post that had no title a real one, and recomputes the heading', async () => {
    const w = await world();
    const a = await w.org('E3');
    const p = (await jsonOf(await w.post(a.m1, a.team, { text: 'Old first line\n\nrest' }))).message;
    expect(p.title).toBeNull();
    const res = await edit(w, a.m1, a.team, p.id, { title: 'New title', text: 'rest' });
    expect(res.status).toBe(200);
    const view = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/posts/${p.id}`);
    expect(view).toMatchObject({ heading: 'New title', bodyStart: 0 });
  });

  it('refuses a title on a reply and in a plain channel; the reply text is editable', async () => {
    const w = await world();
    const a = await w.org('E4');
    const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'T', text: 'x' }))).message;
    const r = (await jsonOf(await w.post(a.m2, a.team, { parentId: p.id, text: 'reply' }))).message;
    const bad = await edit(w, a.m2, a.team, r.id, { title: 'no', text: 'reply' });
    expect([bad.status, (await jsonOf(bad)).code]).toEqual([400, 'chat_not_posts']);
    const ok = await edit(w, a.m2, a.team, r.id, { text: 'reply 2' });
    expect([ok.status, (await jsonOf(ok)).message.text]).toEqual([200, 'reply 2']);
    const plain = await w.org('E5', false);
    const m = (await jsonOf(await w.post(plain.m1, plain.team, { text: 'hi' }))).message;
    const refused = await edit(w, plain.m1, plain.team, m.id, { title: 'T', text: 'hi' });
    expect([refused.status, (await jsonOf(refused)).code]).toEqual([400, 'chat_not_posts']);
  });

  it('keeps the rights of a webhook post and of a deleted one', async () => {
    const w = await world();
    const a = await w.org('E6');
    const p = (await jsonOf(await w.post(a.m1, a.team, { title: 'T', text: 'x' }))).message;
    const { url } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/webhooks`, { name: 'CI' });
    const hook = await w.app.request(url as string, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Build failed', title: 'ci', status: 'bad' }),
    });
    expect(hook.status).toBeLessThan(300);
    // A webhook's post has no author: a member of the channel edits it.
    const list = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/posts`);
    const hookPost = list.posts.find((x: Row) => x.webhookId != null) as Row;
    expect(
      (await edit(w, a.m1, a.team, hookPost.id as string, { title: 'Mine now', text: 'x' })).status,
    ).toBe(200);
    await w.ok(a.m1, 'DELETE', `/api/chat/conversations/${a.team}/messages/${p.id}`);
    const gone = await edit(w, a.m1, a.team, p.id, { title: 'T', text: 'back' });
    expect([gone.status, (await jsonOf(gone)).code]).toEqual([409, 'chat_message_deleted']);
    expect((await edit(w, a.m1, a.team, p.id, { title: '  ', text: 'x' })).status).toBe(400);
  });

  describe('who edits what in a posts channel', () => {
    // An organisation with a plain member who wrote the post, another member, an external guest and an administrator
    // in the channel, a member who is NOT in the channel (`a.out`), and another organisation.
    const setup = async () => {
      const w = await world();
      const a = await w.org('M');
      const guest = await w.user('guest');
      await w.ok(w.root, 'PUT', `/api/admin/chat/orgs/${a.id}/members/${guest}`, { role: 'external' });
      const boss = await w.user('boss');
      await w.ok(w.root, 'PUT', `/api/admin/chat/orgs/${a.id}/members/${boss}`, { role: 'admin' });
      await w.ok(a.admin, 'PATCH', `/api/chat/teams/${a.team}`, {
        memberIds: [a.admin, a.m1, a.m2, guest, boss],
      });
      const out = await w.org('OUT');
      const post = (await jsonOf(await w.post(a.m1, a.team, { title: 'Plan', text: 'corps' }))).message;
      const reply = (await jsonOf(await w.post(a.m1, a.team, { parentId: post.id, text: 'réponse' })))
        .message;
      const guestPost = (await jsonOf(await w.post(guest, a.team, { title: 'Invité', text: 'g' }))).message;
      return { w, a, guest, boss, out, post, reply, guestPost };
    };
    type S = Awaited<ReturnType<typeof setup>>;
    const status = async (s: S, who: string, id: string, body: Row = { text: 'changé' }) =>
      (await edit(s.w, who, s.a.team, id, body)).status;
    const read = async (s: S, who: string, id: string) =>
      (await s.w.ok(who, 'GET', `/api/chat/conversations/${s.a.team}/posts/${id}`)).post;

    it('a post: its author and every member of the channel; not an external person, not outsiders', async () => {
      const s = await setup();
      expect(await status(s, s.a.m1, s.post.id)).toBe(200);
      expect(await status(s, s.a.m2, s.post.id, { title: 'Autre titre', text: 'par m2' })).toBe(200);
      expect(await status(s, s.boss, s.post.id)).toBe(200);
      expect(await status(s, s.guest, s.post.id)).toBe(403);
      // A member who is not in the channel does not see it; neither does another organisation.
      expect(await status(s, s.a.out, s.post.id)).toBe(404);
      expect(await status(s, s.out.m1, s.post.id)).toBe(404);
    });

    it('a reply: its author and the administrators of the channel only', async () => {
      const s = await setup();
      expect(await status(s, s.a.m1, s.reply.id)).toBe(200);
      expect(await status(s, s.boss, s.reply.id)).toBe(200);
      expect(await status(s, s.a.m2, s.reply.id)).toBe(403);
      expect(await status(s, s.guest, s.reply.id)).toBe(403);
    });

    it('an external person edits only their own post', async () => {
      const s = await setup();
      expect(await status(s, s.guest, s.guestPost.id)).toBe(200);
      expect(await status(s, s.guest, s.post.id)).toBe(403);
      expect(await status(s, s.a.m2, s.guestPost.id)).toBe(200);
    });

    it('an ordinary channel or a direct message: the author only, an administrator too is refused', async () => {
      const w = await world();
      const a = await w.org('PL', false);
      const m = (await jsonOf(await w.post(a.m1, a.team, { text: 'salut' }))).message;
      expect((await edit(w, a.m2, a.team, m.id, { text: 'x' })).status).toBe(403);
      await w.ok(a.admin, 'PATCH', `/api/chat/teams/${a.team}`, { memberIds: [a.m1, a.m2, a.admin] });
      expect((await edit(w, a.admin, a.team, m.id, { text: 'x' })).status).toBe(403);
      const { conversation } = await w.ok(a.m1, 'POST', '/api/chat/directs', { userId: a.m2 });
      const d = (await jsonOf(await w.post(a.m1, conversation.id, { text: 'hello' }))).message;
      expect((await edit(w, a.m2, conversation.id, d.id, { text: 'x' })).status).toBe(403);
      expect((await edit(w, a.m1, conversation.id, d.id, { text: 'hello 2' })).status).toBe(200);
    });

    it('says who edited when it was not the author, and no longer once the author edits', async () => {
      const s = await setup();
      const edited = (await jsonOf(await edit(s.w, s.a.m2, s.a.team, s.post.id, { text: 'par m2' }))).message;
      expect(edited.editedBy).toMatchObject({ id: s.a.m2, name: expect.any(String) });
      const seen = await read(s, s.a.m1, s.post.id);
      expect([seen.editedBy.id, seen.authorId]).toEqual([s.a.m2, s.a.m1]);
      const back = await jsonOf(await edit(s.w, s.a.m1, s.a.team, s.post.id, { text: 'par m1' }));
      expect(back.message.editedBy).toBeNull();
    });

    it('does not tell anybody again about the mentions of a text edited by somebody else', async () => {
      const s = await setup();
      const [row] = (await q('SELECT username FROM users WHERE id = $1', [s.a.m2])) as [Row];
      const text = `salut @${row?.username as string}`;
      const byBoss = (await jsonOf(await edit(s.w, s.boss, s.a.team, s.reply.id, { text }))).message;
      expect(byBoss.mentions).toEqual([]);
      const byAuthor = (await jsonOf(await edit(s.w, s.a.m1, s.a.team, s.reply.id, { text: `${text} !` })))
        .message;
      expect(byAuthor.mentions).toEqual([s.a.m2]);
    });

    it('refuses a change made on an older version, and takes one made on the current version', async () => {
      const s = await setup();
      expect((await read(s, s.a.m1, s.post.id)).editedAt).toBeNull();
      // Without the field (an older app): as before.
      expect(await status(s, s.a.m2, s.post.id, { text: 'm2' })).toBe(200);
      // m1 opened it when it was never edited: it changed since.
      const late = await edit(s.w, s.a.m1, s.a.team, s.post.id, { text: 'm1', expectedEditedAt: null });
      expect([late.status, (await jsonOf(late)).code]).toEqual([409, 'chat_edit_conflict']);
      const now = await read(s, s.a.m1, s.post.id);
      expect(now.text).toBe('m2');
      const fine = await edit(s.w, s.a.m1, s.a.team, s.post.id, {
        text: 'm1',
        expectedEditedAt: now.editedAt,
      });
      expect(fine.status).toBe(200);
    });

    it('edits the title and the text of a webhook post; its card stays', async () => {
      const s = await setup();
      const { url } = await s.w.ok(s.a.m1, 'POST', `/api/chat/conversations/${s.a.team}/webhooks`, {
        name: 'CI',
      });
      const hook = await s.w.app.request(url as string, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'Build failed',
          title: 'ci',
          status: 'bad',
          fields: [{ label: 'Job', value: 'unit' }],
        }),
      });
      expect(hook.status).toBeLessThan(300);
      const list = await s.w.ok(s.a.m2, 'GET', `/api/chat/conversations/${s.a.team}/posts`);
      const hp = list.posts.find((x: Row) => x.webhookId != null) as Row;
      const before = await read(s, s.a.m2, hp.id as string);
      const res = await edit(s.w, s.a.m2, s.a.team, hp.id as string, {
        title: 'CI : unitaires',
        text: 'Corrigé',
      });
      expect(res.status).toBe(200);
      const m = (await jsonOf(res)).message;
      expect(m).toMatchObject({ title: 'CI : unitaires', text: 'Corrigé', webhook: true, authorId: null });
      expect(m.card).toEqual(before.card);
      expect(m.editedBy.id).toBe(s.a.m2);
      // Its replies are for administrators: a member is refused.
      const reply = (await jsonOf(await s.w.post(s.a.m1, s.a.team, { parentId: hp.id, text: 'ack' })))
        .message;
      expect(await status(s, s.a.m2, reply.id)).toBe(403);
    });
  });
});
