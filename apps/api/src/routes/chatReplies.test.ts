// Replies (specs/api/chat.md#replies): what a message answers, in its own conversation only, read from the original
// each time (an edit shows, a deleted text never does), and its author told as if named.
import type { ChatMessage, WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

async function world() {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test' });
  deps.db = t.db;
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const pushed: Array<{ mentions: readonly string[]; excerpt: string }> = [];
  deps.chatPush = {
    read: async () => 0,
    notify: async (m) => {
      pushed.push(m);
      return new Map();
    },
  };
  const { app } = createTestApp(deps);
  const cookies = new Map<string, string>();
  const user = async (name: string, admin = false) => {
    const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
      `${name}${++n}`,
    ]);
    const id = r?.id as string;
    deps.users.add(id, admin);
    cookies.set(id, await loginCookie(deps, { userId: id }));
    return id;
  };
  const call = (who: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        cookie: cookies.get(who) as string,
        'X-Requested-With': 'Plimail',
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const root = await user('root', true);
  const { org } = await ok(root, 'POST', '/api/admin/chat/orgs', { name: `Replies ${n}` });
  const [ann, bob, cat] = [await user('ann'), await user('bob'), await user('cat')];
  for (const id of [ann, bob, cat])
    await ok(root, 'PUT', `/api/admin/chat/orgs/${org.id}/members/${id}`, {
      role: id === ann ? 'admin' : 'member',
    });
  const team = async (name: string, memberIds: string[], posts = false): Promise<string> =>
    (await ok(ann, 'POST', '/api/chat/teams', { name, memberIds, posts })).team.id;
  const at = (conversation: string, rest = '') => `/api/chat/conversations/${conversation}/messages${rest}`;
  const say = async (who: string, conversation: string, body: object): Promise<ChatMessage> =>
    (await ok(who, 'POST', at(conversation), body)).message;
  const last = async (who: string, conversation: string): Promise<ChatMessage> =>
    (await ok(who, 'GET', at(conversation))).messages.at(-1);
  const main = await team(`main ${n}`, [ann, bob, cat]);
  return { deps, call, ok, team, at, say, last, sent, pushed, ann, bob, cat, main };
}

describe('chat.send with replyTo', () => {
  it('says what is answered in the answer, the event, the page and the search', async () => {
    const w = await world();
    const first = await w.say(w.ann, w.main, { text: 'Lunch\n  at noon?' });
    const expected = {
      id: first.id,
      seq: first.seq,
      authorId: w.ann,
      authorName: first.authorName,
      botId: null,
      excerpt: 'Lunch at noon?',
      attachment: null,
      deleted: false,
    };
    const reply = await w.say(w.bob, w.main, { text: 'yes please', replyTo: first.id });
    expect(reply).toMatchObject({ text: 'yes please', parentId: null, replyTo: expected });
    const events = w.sent.flatMap(([, e]) =>
      e.type === 'chat' && e.message?.id === reply.id ? [e.message] : [],
    );
    expect(events).toHaveLength(3);
    for (const m of events) expect(m.replyTo).toEqual(expected);
    expect((await w.last(w.cat, w.main)).replyTo).toEqual(expected);
    expect((await w.ok(w.cat, 'GET', '/api/chat/search?q=please')).messages[0].replyTo).toEqual(expected);
    expect(first.replyTo).toBeNull();
  });

  it('only answers a message of the same conversation, and stores nothing otherwise', async () => {
    const w = await world();
    const other = await w.team(`other ${n}`, [w.ann, w.bob]);
    const there = await w.say(w.ann, other, { text: 'elsewhere' });
    const count = async () => (await q('SELECT count(*)::int AS n FROM chat_messages'))[0]?.n;
    const before = await count();
    for (const replyTo of [there.id, '00000000-0000-4000-8000-000000000000']) {
      const res = await w.call(w.bob, 'POST', w.at(w.main), { text: 'x', replyTo });
      expect(res.status).toBe(400);
      expect((await jsonOf(res)).code).toBe('chat_reply_to_invalid');
    }
    const posts = await w.team(`posts ${n}`, [w.ann, w.bob], true);
    const post = await w.say(w.ann, posts, { title: 'News', text: 'x' });
    const res = await w.call(w.bob, 'POST', w.at(posts), { text: 'x', replyTo: post.id });
    expect(res.status).toBe(400);
    expect((await jsonOf(res)).code).toBe('chat_reply_in_posts');
    expect(await count()).toBe((before as number) + 1);
  });

  it('names what an original without text holds, and leaves the quote of an old answer out', async () => {
    const w = await world();
    const bare = async (extra?: (id: string) => Promise<unknown>) => {
      const m = await w.say(w.ann, w.main, { text: 'x' });
      await q("UPDATE chat_messages SET body = '' WHERE id = $1", [m.id]);
      const [f] = await q(
        `INSERT INTO chat_attachments (org_id, conversation_id, uploaded_by, message_id, filename, content_type, size, data)
         SELECT org_id, conversation_id, author_id, id, 'plan.pdf', 'application/pdf', 1, 'x' FROM chat_messages
         WHERE id = $1 RETURNING id`,
        [m.id],
      );
      await extra?.(f?.id as string);
      return (await w.say(w.bob, w.main, { text: 'ok', replyTo: m.id })).replyTo;
    };
    expect(await bare()).toMatchObject({ excerpt: '', attachment: 'file' });
    const voice = (id: string) =>
      q(
        `INSERT INTO chat_voice_notes (attachment_id, org_id, conversation_id, duration_ms, waveform)
         SELECT id, org_id, conversation_id, 1000, '{1}' FROM chat_attachments WHERE id = $1`,
        [id],
      );
    expect(await bare(voice)).toMatchObject({ excerpt: '', attachment: 'voice' });
    const old = await w.say(w.ann, w.main, { text: '> Bob: Lunch?\n\nWith pleasure' });
    expect((await w.say(w.bob, w.main, { text: 'ok', replyTo: old.id })).replyTo?.excerpt).toBe(
      'With pleasure',
    );
    // The list of conversations too.
    await w.say(w.ann, w.main, { text: '> Bob: Lunch?\n\nAt one' });
    const { conversations } = await w.ok(w.cat, 'GET', '/api/chat/conversations');
    expect(conversations[0].lastMessage.excerpt).toBe('At one');
  });
});

describe('the original changes', () => {
  it('shows its new text, then that it is deleted, never its words again; the event says so for the replies', async () => {
    const w = await world();
    const first = await w.say(w.ann, w.main, { text: 'secret plan' });
    await w.say(w.bob, w.main, { text: 'noted', replyTo: first.id });
    w.sent.length = 0;
    await w.ok(w.ann, 'PATCH', w.at(w.main, `/${first.id}`), { text: 'public plan' });
    const quotes = () => w.sent.flatMap(([, e]) => (e.type === 'chat' && 'quote' in e ? [e.quote] : []));
    expect(quotes()).toHaveLength(3);
    expect(quotes()[0]).toMatchObject({ id: first.id, excerpt: 'public plan', deleted: false });
    expect((await w.last(w.cat, w.main)).replyTo).toMatchObject({ excerpt: 'public plan', deleted: false });
    w.sent.length = 0;
    await w.ok(w.ann, 'DELETE', w.at(w.main, `/${first.id}`));
    const gone = { id: first.id, authorId: w.ann, excerpt: '', attachment: null, deleted: true };
    expect(quotes()[0]).toMatchObject(gone);
    expect((await w.last(w.cat, w.main)).replyTo).toMatchObject(gone);
    // Whatever the row still holds: a deleted message says nothing.
    await q(
      'UPDATE chat_messages SET body = \'secret plan\', card = \'{"title":"secret","status":null,"fields":[]}\' WHERE id = $1',
      [first.id],
    );
    expect(JSON.stringify(await w.last(w.cat, w.main))).not.toContain('secret');
  });

  it('is no longer said by a reply that is itself deleted', async () => {
    const w = await world();
    const first = await w.say(w.ann, w.main, { text: 'one' });
    const reply = await w.say(w.bob, w.main, { text: 'two', replyTo: first.id });
    const { message } = await w.ok(w.bob, 'DELETE', w.at(w.main, `/${reply.id}`));
    expect(message.replyTo).toBeNull();
    expect(await q('SELECT 1 FROM chat_message_replies WHERE message_id = $1', [reply.id])).toEqual([]);
  });
});

describe('who is told', () => {
  it('the author of the original, as if named: the push, the mark of the conversation, after an edit too', async () => {
    const w = await world();
    const first = await w.say(w.ann, w.main, { text: 'one' });
    const reply = await w.say(w.bob, w.main, { text: 'two', replyTo: first.id });
    expect(reply.mentions).toEqual([w.ann]);
    expect(w.pushed.at(-1)).toMatchObject({ mentions: [w.ann], excerpt: 'two' });
    const mentioned = async (who: string) =>
      (await w.ok(who, 'GET', '/api/chat/conversations')).conversations.find((c: Row) => c.id === w.main)
        .mentioned;
    expect(await mentioned(w.ann)).toBe(true);
    expect(await mentioned(w.cat)).toBe(false);
    const { message } = await w.ok(w.bob, 'PATCH', w.at(w.main, `/${reply.id}`), { text: 'three' });
    expect(message).toMatchObject({ text: 'three', mentions: [w.ann], replyTo: { id: first.id } });
  });

  it('not oneself, nor the author of a deleted message, nor someone who left; named and answered counts once', async () => {
    const w = await world();
    const mine = await w.say(w.bob, w.main, { text: 'mine' });
    expect((await w.say(w.bob, w.main, { text: 'and more', replyTo: mine.id })).mentions).toEqual([]);
    const deleted = await w.say(w.cat, w.main, { text: 'oops' });
    await w.ok(w.cat, 'DELETE', w.at(w.main, `/${deleted.id}`));
    expect(await w.say(w.bob, w.main, { text: 'what?', replyTo: deleted.id })).toMatchObject({
      mentions: [],
      replyTo: { deleted: true, excerpt: '' },
    });
    const first = await w.say(w.ann, w.main, { text: 'one' });
    const [name] = await q('SELECT username FROM users WHERE id = $1', [w.ann]);
    expect(
      (await w.say(w.bob, w.main, { text: `@${name?.username} yes`, replyTo: first.id })).mentions,
    ).toEqual([w.ann]);
    const left = await w.say(w.cat, w.main, { text: 'bye' });
    await q('DELETE FROM chat_conversation_members WHERE user_id = $1', [w.cat]);
    expect((await w.say(w.bob, w.main, { text: 'bye', replyTo: left.id })).mentions).toEqual([]);
  });
});
