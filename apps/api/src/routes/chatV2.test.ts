// chat v2 (specs/api/chat.md): files, reactions, search, GIFs, lastMessage and the push hook. The security cases
// prove that a non-member of the conversation and a member of another org read, download, react to and find
// nothing, that a file is capped, that GIF search is off without a key, and that no client address leaves.
import type { WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatPusher, ChatPushMessage } from '../chat/push.ts';
import { type FakeNet, fakeOutbound } from '../mail/fakeOutbound.ts';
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

/** A 2x3 GIF header (enough for the sniff and the size). */
const GIF = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 3, 0, 0, 0, 0, 0x3b]);
/** A 4x5 PNG header. */
const PNG = (() => {
  const b = Buffer.alloc(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.writeUInt32BE(4, 16);
  b.writeUInt32BE(5, 20);
  return b;
})();

async function world(config: Partial<TestDeps['config']> = {}) {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test', ...config });
  deps.db = t.db;
  const net: FakeNet = fakeOutbound();
  deps.chatOutbound = net.outbound;
  const pushed: Array<[ChatPushMessage, readonly string[]]> = [];
  const reads: Array<[string, string, string]> = [];
  deps.chatPush = {
    read: async (...read) => {
      reads.push(read);
      return 0;
    },
    notify: async (m, ids) => {
      pushed.push([m, ids]);
      return new Map();
    },
  } satisfies ChatPusher;
  const { app } = createTestApp(deps);
  const sent: Array<[string, WsServerEvent]> = [];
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
  const org = async (name: string) => {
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
    });
    return { id: o.id as string, admin, m1, m2, out, team: team.id as string };
  };
  const upload = (
    who: string,
    conv: string,
    data: Uint8Array,
    name: string,
    type = 'application/octet-stream',
  ) =>
    call(who, 'POST', `/api/chat/conversations/${conv}/attachments`, data, {
      'x-filename': encodeURIComponent(name),
      'content-type': type,
    });
  return { deps, app, net, call, ok, org, upload, sent, pushed, reads, user, root };
}

describe('chat v2: files', () => {
  it('a member uploads, sends and downloads; an image is inline with its size; others get 404', async () => {
    const w = await world();
    const a = await w.org('Files');
    const b = await w.org('Other');
    const outsider = await user('nobody');
    const up = await w.upload(a.m1, a.team, GIF, 'party.gif', 'image/gif');
    expect(up.status).toBe(201);
    const { attachment } = await jsonOf(up);
    expect(attachment).toMatchObject({
      contentType: 'image/gif',
      width: 2,
      height: 3,
      inline: true,
      size: GIF.length,
    });
    // Unsent: only the uploader reads it.
    expect((await w.call(a.m2, 'GET', attachment.url)).status).toBe(404);
    expect((await w.call(a.m1, 'GET', attachment.url)).status).toBe(200);
    const { message } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, {
      attachmentIds: [attachment.id],
    });
    expect(message.text).toBe('');
    expect(message.attachments).toEqual([attachment]);
    const got = await w.call(a.m2, 'GET', attachment.url);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/gif');
    expect(got.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(got.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await got.arrayBuffer())).toEqual(GIF);
    // A member of another org, a user in no org: the same 404 as an unknown id.
    // `out`: a member of the org but not of the conversation.
    for (const who of [a.out, b.m1, outsider]) {
      const res = await w.call(who, 'GET', attachment.url);
      expect(res.status).toBe(404);
    }
    // Another org cannot reach it through its own conversation either.
    const viaB = attachment.url.replace(a.team, b.team);
    expect((await w.call(b.m1, 'GET', viaB)).status).toBe(404);
    // The list shows it, and the conversation's last message says the file.
    const { messages } = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/messages`);
    expect(messages.at(-1).attachments[0].id).toBe(attachment.id);
    const { conversations } = await w.ok(a.m2, 'GET', '/api/chat/conversations');
    expect(conversations[0].lastMessage).toMatchObject({ authorId: a.m1, excerpt: 'GIF', seq: message.seq });
  });

  it('a non-member cannot upload to, nor send a file into, a conversation; a file of someone else is refused', async () => {
    const w = await world();
    const a = await w.org('Up');
    const b = await w.org('UpOther');
    expect((await w.upload(b.m1, a.team, PNG, 'x.png')).status).toBe(404);
    const mine = await jsonOf(await w.upload(a.m1, a.team, PNG, 'x.png'));
    const res = await w.call(a.m2, 'POST', `/api/chat/conversations/${a.team}/messages`, {
      text: 'stolen',
      attachmentIds: [mine.attachment.id],
    });
    expect(res.status).toBe(400);
    expect((await jsonOf(res)).code).toBe('chat_attachment_invalid');
    // Nothing was stored.
    const { messages } = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/messages`);
    expect(messages).toEqual([]);
    // An empty message without a file is refused.
    expect(
      (await w.call(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, { text: ' ' })).status,
    ).toBe(400);
    // Only the uploader deletes an unsent file.
    const del = `/api/chat/conversations/${a.team}/attachments/${mine.attachment.id}`;
    expect((await w.call(a.m2, 'DELETE', del)).status).toBe(404);
    expect((await w.call(a.m1, 'DELETE', del)).status).toBe(200);
  });

  it('caps the size; anything not an image is a download, an active type served as opaque bytes', async () => {
    const w = await world({ chatAttachmentMaxBytes: 2048 });
    const a = await w.org('Size');
    const big = await w.upload(a.m1, a.team, new Uint8Array(4096), 'big.bin');
    expect(big.status).toBe(413);
    expect(await jsonOf(big)).toMatchObject({ code: 'chat_attachment_too_large', maxBytes: 2048 });
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.maxAttachmentBytes).toBe(2048);
    expect((await w.upload(a.m1, a.team, new Uint8Array(), 'empty.txt')).status).toBe(415);
    expect((await w.upload(a.m1, a.team, PNG, '../evil')).status).toBe(400);
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const { attachment } = await jsonOf(await w.upload(a.m1, a.team, html, 'page.html', 'text/html'));
    expect(attachment).toMatchObject({ inline: false, width: null, contentType: 'text/html' });
    const res = await w.call(a.m1, 'GET', attachment.url);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
    // A file that claims to be an image but is not stays a download.
    const fake = await jsonOf(await w.upload(a.m1, a.team, html, 'x.png', 'image/png'));
    expect(fake.attachment.inline).toBe(false);
  });
});

describe('chat v2: reactions', () => {
  it('members add and remove reactions; counts, me and the event per member', async () => {
    const w = await world();
    const a = await w.org('React');
    const { message } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, {
      text: 'hi',
    });
    const path = (e: string) =>
      `/api/chat/conversations/${a.team}/messages/${message.id}/reactions/${encodeURIComponent(e)}`;
    /** The members who put it, in order (v2.1). */
    const by = (...ids: string[]) => ids.map((userId) => ({ userId, name: expect.any(String) }));
    w.sent.length = 0;
    expect((await w.ok(a.m1, 'PUT', path('👍'))).reactions).toEqual([
      { emoji: '👍', count: 1, me: true, users: by(a.m1) },
    ]);
    const second = await w.ok(a.m2, 'PUT', path('👍'));
    expect(second.reactions).toEqual([{ emoji: '👍', count: 2, me: true, users: by(a.m1, a.m2) }]);
    // Idempotent: no second event.
    const before = w.sent.length;
    await w.ok(a.m2, 'PUT', path('👍'));
    expect(w.sent.length).toBe(before);
    const events = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'reaction');
    expect(new Set(events.map(([u]) => u))).toEqual(new Set([a.admin, a.m1, a.m2]));
    const adminEvent = events.filter(([u]) => u === a.m1).at(-1)?.[1] as Row;
    expect(adminEvent.reactions).toEqual([{ emoji: '👍', count: 2, me: true, users: by(a.m1, a.m2) }]);
    expect((await w.ok(a.m1, 'DELETE', path('👍'))).reactions).toEqual([
      { emoji: '👍', count: 1, me: false, users: by(a.m2) },
    ]);
    const { messages } = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/messages`);
    expect(messages[0].reactions).toEqual([{ emoji: '👍', count: 1, me: true, users: by(a.m2) }]);
    expect((await w.call(a.m1, 'PUT', path('abc'))).status).toBe(400);
  });

  it('a non-member, another org, or a message of another conversation: 404', async () => {
    const w = await world();
    const a = await w.org('R1');
    const b = await w.org('R2');
    const { message } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, {
      text: 'hi',
    });
    const { conversation } = await w.ok(a.m1, 'POST', '/api/chat/directs', { userId: a.m2 });
    const e = encodeURIComponent('👍');
    expect(
      (await w.call(b.m1, 'PUT', `/api/chat/conversations/${a.team}/messages/${message.id}/reactions/${e}`))
        .status,
    ).toBe(404);
    expect(
      (await w.call(b.m1, 'PUT', `/api/chat/conversations/${b.team}/messages/${message.id}/reactions/${e}`))
        .status,
    ).toBe(404);
    expect(
      (
        await w.call(
          a.m1,
          'PUT',
          `/api/chat/conversations/${conversation.id}/messages/${message.id}/reactions/${e}`,
        )
      ).status,
    ).toBe(404);
    // A member of the org who is not in the team.
    expect(
      (
        await w.call(
          a.out,
          'PUT',
          `/api/chat/conversations/${a.team}/messages/${message.id}/reactions/${e}`,
        )
      ).status,
    ).toBe(404);
    expect(await q('SELECT 1 FROM chat_reactions WHERE message_id = $1', [message.id])).toEqual([]);
  });

  it('caps the reactions of one user on one message', async () => {
    const w = await world();
    const a = await w.org('Cap');
    const { message } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, {
      text: 'hi',
    });
    const emoji = [
      '😀',
      '😁',
      '😂',
      '🤣',
      '😃',
      '😄',
      '😅',
      '😆',
      '😉',
      '😊',
      '😋',
      '😎',
      '😍',
      '😘',
      '🥰',
      '😗',
      '😙',
      '😚',
      '🙂',
      '🤗',
      '🤩',
    ];
    let last = 0;
    for (const e of emoji) {
      last = (
        await w.call(
          a.m1,
          'PUT',
          `/api/chat/conversations/${a.team}/messages/${message.id}/reactions/${encodeURIComponent(e)}`,
        )
      ).status;
    }
    expect(last).toBe(409);
  });
});

describe('chat v2: search', () => {
  it('finds only in conversations the caller is a member of, newest first, by pages', async () => {
    const w = await world();
    const a = await w.org('S1');
    const b = await w.org('S2');
    const { conversation: dm } = await w.ok(a.out, 'POST', '/api/chat/directs', { userId: a.m2 });
    await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, { text: 'deploy 50% done' });
    await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, { text: 'Deploy finished' });
    await w.ok(a.out, 'POST', `/api/chat/conversations/${dm.id}/messages`, { text: 'secret deploy key' });
    await w.ok(b.m1, 'POST', `/api/chat/conversations/${b.team}/messages`, { text: 'deploy elsewhere' });
    const mine = await w.ok(a.m1, 'GET', '/api/chat/search?q=deploy');
    expect(mine.messages.map((m: Row) => m.text)).toEqual(['Deploy finished', 'deploy 50% done']);
    const page = await w.ok(a.m1, 'GET', '/api/chat/search?q=deploy&limit=1');
    expect(page.hasMore).toBe(true);
    const next = await w.ok(a.m1, 'GET', `/api/chat/search?q=deploy&limit=1&before=${page.messages[0].seq}`);
    expect(next.messages[0].text).toBe('deploy 50% done');
    // `%` is a plain character.
    expect((await w.ok(a.m1, 'GET', '/api/chat/search?q=50%25')).messages).toHaveLength(1);
    expect((await w.ok(a.m1, 'GET', '/api/chat/search?q=%25%25')).messages).toHaveLength(0);
    // A conversation the caller is not in: 404; another org finds nothing of this one.
    expect((await w.call(a.m1, 'GET', `/api/chat/search?q=deploy&conversationId=${dm.id}`)).status).toBe(404);
    expect((await w.ok(b.m1, 'GET', '/api/chat/search?q=finished')).messages).toEqual([]);
    // Not in the team: only their own direct message. The org admin is in the team, and not in that message.
    expect(
      (await w.ok(a.admin, 'GET', '/api/chat/search?q=deploy')).messages.map((m: Row) => m.text),
    ).toEqual(['Deploy finished', 'deploy 50% done']);
    expect(
      (await w.ok(a.out, 'GET', '/api/chat/search?q=deploy')).messages.map((m: Row) => m.text),
    ).toEqual(['secret deploy key']);
    expect((await w.call(a.m1, 'GET', '/api/chat/search?q=d')).status).toBe(400);
    expect((await w.call(await user('lone'), 'GET', '/api/chat/search?q=deploy')).status).toBe(404);
  });
});

describe('chat v2: the Giphy key set by an admin', () => {
  const search = (key: string) =>
    `https://api.giphy.com/v1/gifs/trending?${new URLSearchParams({ api_key: key, limit: '24', offset: '0', rating: 'g' })}`;
  const empty = {
    status: 200,
    body: new TextEncoder().encode(
      JSON.stringify({ data: [], pagination: { total_count: 0, count: 0, offset: 0 } }),
    ),
  };

  it('a saved key turns the search on without a restart, is never sent back, and deleting turns it off', async () => {
    const w = await world();
    const a = await w.org('KeyOn');
    w.net.dns.set('api.giphy.com', ['151.101.1.1']);
    w.net.replies.set(search('s3cret-key'), empty);
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.gifs).toBe(false);
    expect(await w.ok(w.root, 'GET', '/api/admin/chat/gifs')).toEqual({ configured: false, source: null });
    const saved = await w.call(w.root, 'PUT', '/api/admin/chat/gifs/key', { apiKey: ' s3cret-key ' });
    expect(saved.status).toBe(200);
    const savedText = await saved.text();
    expect(savedText).not.toContain('s3cret');
    expect(JSON.parse(savedText)).toEqual({ configured: true, source: 'database' });
    const listed = await w.call(w.root, 'GET', '/api/admin/chat/gifs');
    expect(await listed.text()).not.toContain('s3cret');
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.gifs).toBe(true);
    const found = await w.call(a.m1, 'GET', '/api/chat/gifs');
    expect(found.status).toBe(200);
    expect(await found.text()).not.toContain('s3cret');
    expect(w.net.requests.some((r) => r.url.href === search('s3cret-key'))).toBe(true);
    // Encrypted at rest.
    const { rows } = await t.pool.query("SELECT value FROM instance_keys WHERE name = 'chat_giphy_key'");
    expect(rows[0].value).not.toContain('s3cret');
    expect(rows[0].value).toContain('enc:v1:');
    const gone = await w.call(w.root, 'DELETE', '/api/admin/chat/gifs/key');
    expect(await jsonOf(gone)).toEqual({ configured: false, source: null });
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.gifs).toBe(false);
    expect((await w.call(a.m1, 'GET', '/api/chat/gifs')).status).toBe(404);
  });

  it('the key in the database comes before the environment, which stays the fallback', async () => {
    const w = await world({ giphyApiKey: 'env-key' });
    const a = await w.org('KeyEnv');
    w.net.dns.set('api.giphy.com', ['151.101.1.1']);
    w.net.replies.set(search('env-key'), empty);
    w.net.replies.set(search('db-key-1'), empty);
    expect(await w.ok(w.root, 'GET', '/api/admin/chat/gifs')).toEqual({
      configured: true,
      source: 'environment',
    });
    expect((await w.call(a.m1, 'GET', '/api/chat/gifs')).status).toBe(200);
    expect(w.net.requests.map((r) => r.url.href)).toEqual([search('env-key')]);
    await w.ok(w.root, 'PUT', '/api/admin/chat/gifs/key', { apiKey: 'db-key-1' });
    expect((await w.call(a.m1, 'GET', '/api/chat/gifs')).status).toBe(200);
    expect(w.net.requests.at(-1)?.url.href).toBe(search('db-key-1'));
    expect(await w.ok(w.root, 'DELETE', '/api/admin/chat/gifs/key')).toEqual({
      configured: true,
      source: 'environment',
    });
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.gifs).toBe(true);
  });

  it('only an admin reads or changes it, and a bad key is refused', async () => {
    const w = await world();
    const a = await w.org('KeyAdmin');
    for (const [method, body] of [
      ['GET', undefined],
      ['PUT', { apiKey: 'abcdefgh' }],
      ['DELETE', undefined],
    ] as const) {
      const path = `/api/admin/chat/gifs${method === 'GET' ? '' : '/key'}`;
      expect((await w.call(a.admin, method, path, body)).status).toBe(403);
    }
    expect((await w.call(w.root, 'PUT', '/api/admin/chat/gifs/key', { apiKey: 'short' })).status).toBe(400);
    expect((await w.ok(w.root, 'GET', '/api/admin/chat/gifs')).configured).toBe(false);
  });
});

describe('chat v2: GIFs', () => {
  const giphy = (key: string, q: string) =>
    `https://api.giphy.com/v1/gifs/search?${new URLSearchParams({ api_key: key, limit: '24', offset: '0', rating: 'g', q })}`;

  it('GIF search is off without a key', async () => {
    const w = await world();
    const a = await w.org('NoGif');
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).features.gifs).toBe(false);
    const res = await w.call(a.m1, 'GET', '/api/chat/gifs?q=cat');
    expect(res.status).toBe(404);
    expect((await jsonOf(res)).code).toBe('chat_gifs_disabled');
    expect(w.net.requests).toEqual([]);
  });

  it('searches through the server: no client address, no key in the answer, media through the proxy', async () => {
    const w = await world({ giphyApiKey: 'k3y' });
    const a = await w.org('Gif');
    w.net.dns.set('api.giphy.com', ['151.101.1.1']);
    w.net.dns.set('media1.giphy.com', ['151.101.1.2']);
    w.net.replies.set(giphy('k3y', 'cat'), {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(
        JSON.stringify({
          data: [
            {
              id: 'abc',
              title: 'Cat',
              images: {
                fixed_height: {
                  url: 'https://media1.giphy.com/media/abc/200.gif?cid=x&rid=y',
                  width: '300',
                  height: '200',
                },
                fixed_height_small: {
                  url: 'https://media1.giphy.com/media/abc/100.gif?cid=x',
                  width: '150',
                  height: '100',
                },
              },
            },
            {
              id: 'bad',
              images: { fixed_height: { url: 'https://evil.example/x.gif', width: '1', height: '1' } },
            },
          ],
          pagination: { total_count: 1, count: 2, offset: 0 },
        }),
      ),
    });
    w.net.replies.set('https://media1.giphy.com/media/abc/200.gif', { status: 200, body: GIF });
    const res = await w.call(a.m1, 'GET', '/api/chat/gifs?q=cat', undefined, {
      'x-forwarded-for': '203.0.113.9',
      'x-real-ip': '203.0.113.9',
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('k3y');
    const body = JSON.parse(text);
    expect(body.gifs).toEqual([
      {
        id: 'abc',
        title: 'Cat',
        url: 'https://media1.giphy.com/media/abc/200.gif',
        src: '/api/chat/gifs/media?u=https%3A%2F%2Fmedia1.giphy.com%2Fmedia%2Fabc%2F200.gif',
        previewSrc: '/api/chat/gifs/media?u=https%3A%2F%2Fmedia1.giphy.com%2Fmedia%2Fabc%2F100.gif',
        width: 300,
        height: 200,
      },
    ]);
    const media = await w.call(a.m1, 'GET', body.gifs[0].src, undefined, {
      'x-forwarded-for': '203.0.113.9',
    });
    expect(media.status).toBe(200);
    expect(media.headers.get('content-type')).toBe('image/gif');
    for (const r of w.net.requests) {
      const names = Object.keys(r.headers).map((h) => h.toLowerCase());
      for (const h of ['x-forwarded-for', 'x-real-ip', 'forwarded', 'cookie', 'referer', 'authorization']) {
        expect(names, r.url.href).not.toContain(h);
      }
      expect(JSON.stringify(r.headers)).not.toContain('203.0.113.9');
      expect(r.url.href).not.toContain(a.m1);
    }
    // Not an open proxy.
    expect(
      (
        await w.call(
          a.m1,
          'GET',
          `/api/chat/gifs/media?u=${encodeURIComponent('https://evil.example/x.gif')}`,
        )
      ).status,
    ).toBe(400);
    // Outside an org: nothing.
    const lone = await user('lone');
    expect((await w.call(lone, 'GET', body.gifs[0].src)).status).toBe(404);
    expect((await w.call(lone, 'GET', '/api/chat/gifs?q=cat')).status).toBe(404);
  });

  it('a GIF link of a known host in a message is listed with a proxied src', async () => {
    const w = await world();
    const a = await w.org('Link');
    const { message } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, {
      text: 'https://media.tenor.com/abc/party.gif',
    });
    expect(message.gifs).toEqual([
      {
        url: 'https://media.tenor.com/abc/party.gif',
        src: '/api/chat/gifs/media?u=https%3A%2F%2Fmedia.tenor.com%2Fabc%2Fparty.gif',
      },
    ]);
    const other = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, {
      text: 'see https://example.com/a.gif',
    });
    expect(other.message.gifs).toEqual([]);
    const { conversations } = await w.ok(a.m2, 'GET', '/api/chat/conversations');
    expect(conversations[0].lastMessage.excerpt).toBe('see https://example.com/a.gif');
  });
});

describe('chat v2: unreadTotal', () => {
  it('sums the unread messages of the caller, not their own, nor of conversations they are not in', async () => {
    const w = await world();
    const a = await w.org('Badge');
    const b = await w.org('BadgeOther');
    const total = async (who: string) => (await w.ok(who, 'GET', '/api/chat/me')).unreadTotal;
    expect(await total(a.m1)).toBe(0);
    await w.ok(a.m2, 'POST', `/api/chat/conversations/${a.team}/messages`, { text: 'one' });
    await w.ok(a.m2, 'POST', `/api/chat/conversations/${a.team}/messages`, { text: 'two' });
    const { conversation } = await w.ok(a.out, 'POST', '/api/chat/directs', { userId: a.m1 });
    const { message } = await w.ok(a.out, 'POST', `/api/chat/conversations/${conversation.id}/messages`, {
      text: 'three',
    });
    await w.ok(b.m1, 'POST', `/api/chat/conversations/${b.team}/messages`, { text: 'elsewhere' });
    expect(await total(a.m1)).toBe(3);
    expect(await total(a.m2)).toBe(0);
    // Not in the team: nothing of it counts for them. The org admin is in it.
    expect(await total(a.out)).toBe(0);
    expect(await total(a.admin)).toBe(2);
    await w.ok(a.m1, 'POST', `/api/chat/conversations/${conversation.id}/read`, { seq: message.seq });
    expect(await total(a.m1)).toBe(2);
  });
});

describe('chat v2: lastMessage and push hook', () => {
  it('lastMessage is null when empty, then the newest message; a push is asked for each message', async () => {
    const w = await world();
    const a = await w.org('Last');
    let { conversations } = await w.ok(a.m1, 'GET', '/api/chat/conversations');
    expect(conversations[0].lastMessage).toBeNull();
    await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/messages`, { text: 'first' });
    await w.ok(a.m2, 'POST', `/api/chat/conversations/${a.team}/messages`, {
      text: `@${'x'}   second\n\nline`,
    });
    ({ conversations } = await w.ok(a.m1, 'GET', '/api/chat/conversations'));
    expect(conversations[0].lastMessage).toMatchObject({ authorId: a.m2, excerpt: '@x second line' });
    await vi.waitFor(() => expect(w.pushed).toHaveLength(2));
    // A read reaches the pusher with the mark the database kept, not a number past the last message.
    const last = w.pushed[1]?.[0].seq as string;
    await w.ok(a.m2, 'POST', `/api/chat/conversations/${a.team}/read`, { seq: '999999' });
    expect(w.reads).toEqual([[a.m2, a.team, last]]);
    const [msg, ids] = w.pushed[1] as [ChatPushMessage, string[]];
    expect(msg).toMatchObject({
      kind: 'team',
      teamName: 'Last-team',
      authorId: a.m2,
      excerpt: '@x second line',
    });
    expect(new Set(ids)).toEqual(new Set([a.admin, a.m1, a.m2]));
    // A webhook message pushes too, with no author.
    const { url } = await w.ok(a.m1, 'POST', `/api/chat/conversations/${a.team}/webhooks`, { name: 'CI' });
    const res = await w.app.request(new URL(url).pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"text":"build ok"}',
    });
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(w.pushed).toHaveLength(3));
    expect(w.pushed[2]?.[0]).toMatchObject({ authorId: null, authorName: 'CI', teamName: 'Last-team' });
  });
});
