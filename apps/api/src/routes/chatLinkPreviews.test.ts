// The link previews of the chat (specs/api/chat.md#link-previews) through the routes: they come after the answer with
// an `edit` event, never mark a message as edited, push nothing, move no counter, and are seen by the members only.

import type { ChatMessage, WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { backgroundIdle } from '../background.ts';
import { LINKS_PER_MINUTE } from '../chat/linkPreviews.ts';
import type { ChatPusher } from '../chat/push.ts';
import { fakeOutbound, pngOfSide } from '../mail/fakeOutbound.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

let t: TestDb;
let n = 0;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});
const user = async (name = 'u') =>
  (
    await t.pool.query("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
      `${name}${++n}`,
    ])
  ).rows[0]?.id as string;

const PUBLIC = '93.184.216.34';
type Edit = Extract<WsServerEvent, { type: 'chat' }>;

async function world() {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test' });
  deps.db = t.db;
  const net = fakeOutbound();
  deps.chatOutbound = net.outbound;
  let pushes = 0;
  deps.chatPush = {
    read: async () => 0,
    notify: async () => {
      pushes += 1;
      return new Map();
    },
  } satisfies ChatPusher;
  const { app } = createTestApp(deps);
  const sent: Array<[string, Edit]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    if (event.type === 'chat') sent.push([userId, event]);
  };
  const root = await user('root');
  const cookies = new Map<string, string>();
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    if (!cookies.has(who)) {
      deps.users.add(who, who === root);
      cookies.set(who, await loginCookie(deps, { userId: who }));
    }
    return app.request(path, {
      method,
      headers: {
        cookie: cookies.get(who) as string,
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
  const { org } = await ok(root, 'POST', '/api/admin/chat/orgs', { name: `Org${++n}` });
  const people: string[] = [];
  for (const role of ['admin', 'member', 'member']) {
    const id = await user('m');
    await ok(root, 'PUT', `/api/admin/chat/orgs/${org.id}/members/${id}`, { role });
    people.push(id);
  }
  const [ann, bob, out] = people as [string, string, string];
  const team = async (name: string, posts = false) =>
    (await ok(ann, 'POST', '/api/chat/teams', { name, memberIds: [ann, bob], posts })).team.id as string;
  const conv = await team('general');
  /** A page of `site.example` with a title and a picture; `hits` counts its readings. */
  const site = (path: string, title: string) => {
    net.dns.set('site.example', [PUBLIC]);
    net.replies.set(`https://site.example${path}`, {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: new TextEncoder().encode(`<title>${title}</title><meta property="og:image" content="/i.png">`),
    });
    net.replies.set('https://site.example/i.png', { status: 200, body: pngOfSide(600) });
  };
  const hits = (path: string) => net.requests.filter((r) => r.url.pathname === path).length;
  const base = `/api/chat/conversations/${conv}`;
  const send = async (text: string, who = ann) =>
    (await ok(who, 'POST', `${base}/messages`, { text })).message as ChatMessage;
  const get = async (id: string, who = bob) =>
    (await ok(who, 'GET', `${base}/messages`)).messages.find((m: { id: string }) => m.id === id);
  const edits = () => sent.filter(([, e]) => e.kind === 'edit');
  return {
    deps,
    app,
    net,
    call,
    ok,
    root,
    ann,
    bob,
    out,
    team,
    conv,
    base,
    site,
    hits,
    send,
    get,
    sent,
    edits,
    pushes: () => pushes,
  };
}

describe('link previews', () => {
  it('come after the answer, to every member, without marking the message, a push or an unread', async () => {
    const w = await world();
    w.site('/a', 'Une page');
    const message = await w.send('Regarde https://site.example/a !');
    expect(message.previews).toEqual([]);
    await backgroundIdle();
    expect(
      w
        .edits()
        .map(([who]) => who)
        .sort(),
    ).toEqual([w.ann, w.bob].sort());
    const told = w.edits()[0]?.[1].message;
    expect(told).toMatchObject({
      id: message.id,
      editedAt: null,
      text: message.text,
      previews: [
        {
          url: 'https://site.example/a',
          siteName: 'site.example',
          title: 'Une page',
          video: false,
          image: { width: 600, height: 600, large: false },
        },
      ],
    });
    // The site's own address of the picture is not given to anyone.
    expect(JSON.stringify(told)).not.toContain('i.png');
    expect(await w.get(message.id)).toMatchObject({ previews: told?.previews, editedAt: null });
    expect(w.pushes()).toBe(1);
    expect((await w.ok(w.bob, 'GET', '/api/chat/me')).unreadTotal).toBe(1);
  });

  it('are made for at most three links, never for code, a GIF, this instance or a link that acts', async () => {
    const w = await world();
    for (const p of [1, 2, 3, 4]) w.site(`/${p}`, `Page ${p}`);
    w.net.dns.set('mail.example.test', [PUBLIC]);
    w.net.dns.set('media.giphy.com', [PUBLIC]);
    const s = 'https://site.example';
    const m = await w.send(
      `\`${s}/code\` https://mail.example.test/chat ${s}/reset-password/x https://media.giphy.com/media/a/giphy.gif ${s}/1 ${s}/1 ${s}/2 ${s}/3 ${s}/4`,
    );
    await backgroundIdle();
    expect((await w.get(m.id)).previews.map((p: { title: string }) => p.title)).toEqual([
      'Page 1',
      'Page 2',
      'Page 3',
    ]);
    expect(new Set(w.net.requests.map((r) => r.url.pathname))).toEqual(new Set(['/1', '/2', '/3', '/i.png']));
  });

  it('show nothing and tell nobody when the page fails', async () => {
    const w = await world();
    w.net.dns.set('intern.example', ['10.0.0.8']);
    // An IPv4 address dressed as IPv6 is refused even when it is a public one.
    w.net.dns.set('mapped.example', ['::ffff:93.184.216.34']);
    const m = await w.send('https://intern.example/ https://nowhere.example/ https://mapped.example/');
    await backgroundIdle();
    expect((await w.get(m.id)).previews).toEqual([]);
    expect(w.edits()).toEqual([]);
    expect(w.net.requests).toEqual([]);
  });

  it('read a page once a day, and follow the text when it is edited', async () => {
    const w = await world();
    w.site('/a', 'A');
    w.site('/b', 'B');
    const m = await w.send('https://site.example/a');
    await w.send('encore https://site.example/a');
    await backgroundIdle();
    expect(w.hits('/a')).toBe(1);
    w.sent.length = 0;
    const edited = await w.ok(w.ann, 'PATCH', `${w.base}/messages/${m.id}`, {
      text: 'https://site.example/b',
    });
    // The old preview is gone at once, before the new page is read.
    expect(edited.message.previews.map((p: { title: string }) => p.title)).not.toContain('A');
    expect(w.edits()[0]?.[1].message?.previews).toEqual([]);
    await backgroundIdle();
    expect((await w.get(m.id)).previews.map((p: { title: string }) => p.title)).toEqual(['B']);
    // The date of the author's edit, not of the preview.
    expect((await w.get(m.id)).editedAt).toBe(edited.message.editedAt);
  });

  it('are not added to a message edited or deleted while the page was read', async () => {
    const w = await world();
    w.site('/slow', 'Lent');
    const page = w.net.replies.get('https://site.example/slow');
    let go = () => {};
    const gate = new Promise<void>((r) => {
      go = r;
    });
    w.net.replies.set('https://site.example/slow', async () => {
      await gate;
      return page as never;
    });
    const kept = await w.send('https://site.example/slow');
    const gone = await w.send('https://site.example/slow');
    await w.ok(w.ann, 'PATCH', `${w.base}/messages/${kept.id}`, { text: 'plus rien' });
    await w.ok(w.ann, 'DELETE', `${w.base}/messages/${gone.id}`);
    go();
    await backgroundIdle();
    expect((await w.get(kept.id)).previews).toEqual([]);
    expect((await w.get(gone.id)).previews).toEqual([]);
  });

  it('go with the text of a deleted message', async () => {
    const w = await world();
    w.site('/a', 'A');
    const m = await w.send('https://site.example/a');
    await backgroundIdle();
    const [p] = (await w.get(m.id)).previews;
    const { message } = await w.ok(w.ann, 'DELETE', `${w.base}/messages/${m.id}`);
    expect(message.previews).toEqual([]);
    expect((await w.call(w.bob, 'GET', p.image.src)).status).toBe(404);
    expect(
      (await t.pool.query('SELECT 1 FROM chat_link_previews WHERE message_id = $1', [m.id])).rows,
    ).toEqual([]);
  });

  it('are removed by the author only, and stay removed', async () => {
    const w = await world();
    w.site('/a', 'A');
    const m = await w.send('https://site.example/a');
    await backgroundIdle();
    const [p] = (await w.get(m.id)).previews;
    const path = `${w.base}/messages/${m.id}/previews/${p.id}`;
    expect((await w.call(w.bob, 'DELETE', path)).status).toBe(403);
    expect((await w.call(w.out, 'DELETE', path)).status).toBe(404);
    expect((await w.get(m.id)).previews).toHaveLength(1);
    w.sent.length = 0;
    const { message } = await w.ok(w.ann, 'DELETE', path);
    expect(message).toMatchObject({ previews: [], editedAt: null });
    expect(w.edits()).toHaveLength(2);
    expect((await w.call(w.bob, 'GET', p.image.src)).status).toBe(404);
    // Again: nothing more to say. An edit that keeps the link does not bring it back.
    await w.ok(w.ann, 'DELETE', path);
    expect(w.edits()).toHaveLength(2);
    await w.ok(w.ann, 'PATCH', `${w.base}/messages/${m.id}`, { text: 'voilà https://site.example/a' });
    await backgroundIdle();
    expect((await w.get(m.id)).previews).toEqual([]);
  });

  it('serve their picture to the members only, checked again each time', async () => {
    const w = await world();
    w.site('/a', 'A');
    const m = await w.send('https://site.example/a');
    await backgroundIdle();
    const [p] = (await w.get(m.id)).previews;
    const res = await w.call(w.bob, 'GET', p.image.src);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    // Read once with the page, then kept.
    expect(w.hits('/i.png')).toBe(1);
    expect((await w.call(w.out, 'GET', p.image.src)).status).toBe(404);
    expect((await w.app.request(p.image.src)).status).toBe(401);
    // Another process (nothing kept), and the site's name now points inside the network.
    const net = fakeOutbound();
    const deps = createTestDeps({ appUrl: 'https://mail.example.test' });
    deps.db = t.db;
    deps.chatOutbound = net.outbound;
    deps.users.add(w.bob, false);
    const cookie = await loginCookie(deps, { userId: w.bob });
    const { app } = createTestApp(deps);
    net.dns.set('site.example', ['127.0.0.1']);
    expect((await app.request(p.image.src, { headers: { cookie } })).status).toBe(502);
    expect(net.requests).toEqual([]);
  });

  it('are made for a webhook and a post in Markdown too', async () => {
    const w = await world();
    w.site('/hook', 'Hook');
    w.site('/post', 'Post');
    const { url } = await w.ok(w.ann, 'POST', `${w.base}/webhooks`, { name: 'ci' });
    const res = await w.app.request(new URL(url).pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'https://site.example/hook' }),
    });
    const { id } = await jsonOf(res);
    const posts = await w.team('annonces', true);
    const { message } = await w.ok(w.ann, 'POST', `/api/chat/conversations/${posts}/messages`, {
      title: 'Titre',
      text: 'voir [ici](https://site.example/post)',
    });
    await backgroundIdle();
    expect((await w.get(id)).previews[0].title).toBe('Hook');
    // Nobody wrote it: nobody takes its preview off.
    const [p] = (await w.get(id)).previews;
    expect((await w.call(w.ann, 'DELETE', `${w.base}/messages/${id}/previews/${p.id}`)).status).toBe(403);
    const { post } = await w.ok(w.bob, 'GET', `/api/chat/conversations/${posts}/posts/${message.id}`);
    expect(post.previews[0].title).toBe('Post');
  });

  it('stop at the limit of one author, not of the others', async () => {
    const w = await world();
    w.net.dns.set('site.example', [PUBLIC]);
    for (let i = 0; i < LINKS_PER_MINUTE + 5; i++) await w.send(`https://site.example/p${i}`);
    await backgroundIdle();
    expect(w.net.requests).toHaveLength(LINKS_PER_MINUTE);
    await w.send('https://site.example/other', w.bob);
    await backgroundIdle();
    expect(w.hits('/other')).toBe(1);
  });

  it('read at most four pages at once', async () => {
    const w = await world();
    w.net.dns.set('site.example', [PUBLIC]);
    let now = 0;
    let most = 0;
    for (let i = 0; i < 12; i++)
      w.net.replies.set(`https://site.example/p${i}`, async () => {
        now += 1;
        most = Math.max(most, now);
        await new Promise((r) => setTimeout(r, 5));
        now -= 1;
        return { status: 404 };
      });
    for (let i = 0; i < 12; i++) await w.send(`https://site.example/p${i}`);
    await backgroundIdle();
    expect(w.net.requests).toHaveLength(12);
    expect(most).toBeLessThanOrEqual(4);
  });

  it('are switched off by an admin for the whole instance', async () => {
    const w = await world();
    w.site('/a', 'A');
    w.site('/b', 'B');
    const path = '/api/admin/chat/link-previews';
    const m = await w.send('https://site.example/a');
    await backgroundIdle();
    const [p] = (await w.get(m.id)).previews;
    expect((await w.call(w.ann, 'PUT', path, { enabled: false })).status).toBe(403);
    expect(await w.ok(w.root, 'GET', path)).toEqual({ enabled: true });
    expect(await w.ok(w.root, 'PUT', path, { enabled: false })).toEqual({ enabled: false });
    try {
      expect(await w.ok(w.root, 'GET', path)).toEqual({ enabled: false });
      expect((await w.get(m.id)).previews).toEqual([]);
      expect((await w.call(w.bob, 'GET', p.image.src)).status).toBe(404);
      await w.send('https://site.example/b');
      await backgroundIdle();
      expect(w.hits('/b')).toBe(0);
    } finally {
      await w.ok(w.root, 'PUT', path, { enabled: true });
    }
    expect((await w.get(m.id)).previews).toHaveLength(1);
  });
});
