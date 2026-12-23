// chat v2.1 (specs/api/chat.md): edit and delete of one's own message, messages around a seq, the names of a
// reaction, photo and status in ChatMember, calendarDnd in chat.me. The security cases prove that only the
// author changes a message, never a webhook's, and that a non-member or a member of another org reaches nothing.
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
const usernameOf = async (id: string) =>
  (await q('SELECT username FROM users WHERE id = $1', [id]))[0]?.username as string;

/** A 2x3 GIF header (enough for the sniff and the size). */
const GIF = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 3, 0, 0, 0, 0, 0x3b]);

async function world() {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test' });
  deps.db = t.db;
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
  const send = async (who: string, conv: string, text: string, attachmentIds?: string[]) =>
    (await ok(who, 'POST', `/api/chat/conversations/${conv}/messages`, { text, attachmentIds })).message;
  const msgPath = (conv: string, id: string) => `/api/chat/conversations/${conv}/messages/${id}`;
  return { deps, call, ok, org, send, sent, msgPath };
}

describe('chat v2.1: edit', () => {
  it('the author edits: new text, mentions found again, editedAt, an edit event to every member', async () => {
    const w = await world();
    const a = await w.org('Edit');
    const m = await w.send(a.m1, a.team, 'hello wrold');
    await w.ok(a.m2, 'PUT', `${w.msgPath(a.team, m.id)}/reactions/${encodeURIComponent('👍')}`);
    w.sent.length = 0;
    const text = `hello world @${await usernameOf(a.m2)}`;
    const { message } = await w.ok(a.m1, 'PATCH', w.msgPath(a.team, m.id), { text });
    expect(message).toMatchObject({ id: m.id, seq: m.seq, text, mentions: [a.m2], deletedAt: null });
    expect(message.editedAt).toEqual(expect.any(String));
    expect(message.reactions).toEqual([{ emoji: '👍', count: 1, me: false, users: [expect.any(Object)] }]);
    const edits = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'edit');
    expect(edits.map(([u]) => u).sort()).toEqual([a.admin, a.m1, a.m2].sort());
    const toM2 = edits.find(([u]) => u === a.m2)?.[1] as {
      message: { text: string; reactions: { me: boolean }[] };
    };
    expect(toM2.message.text).toBe(text);
    expect(toM2.message.reactions[0]?.me).toBe(true);
    // The list, the page and the search read the new text; the new mention marks the conversation for m2.
    const { conversations } = await w.ok(a.m2, 'GET', '/api/chat/conversations');
    expect(conversations[0]).toMatchObject({ mentioned: true, lastMessage: { excerpt: text } });
    const page = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/messages`);
    expect(page.messages.at(-1)).toMatchObject({ text, editedAt: message.editedAt });
    expect((await w.ok(a.m2, 'GET', '/api/chat/search?q=wrold')).messages).toEqual([]);
    expect((await w.ok(a.m2, 'GET', '/api/chat/search?q=world')).messages).toHaveLength(1);
    // The same text changes nothing and tells nobody.
    w.sent.length = 0;
    const same = await w.ok(a.m1, 'PATCH', w.msgPath(a.team, m.id), { text });
    expect(same.message.editedAt).toBe(message.editedAt);
    expect(w.sent).toEqual([]);
  });

  it('only the author, never a webhook message, never a deleted one; empty only with files', async () => {
    const w = await world();
    const a = await w.org('EditNo');
    const b = await w.org('EditOther');
    const outsider = await user('nobody');
    const m = await w.send(a.m1, a.team, 'mine');
    const path = w.msgPath(a.team, m.id);
    w.sent.length = 0;
    const other = await w.call(a.m2, 'PATCH', path, { text: 'hacked' });
    expect(other.status).toBe(403);
    expect((await jsonOf(other)).code).toBe('chat_not_author');
    // Of the org but not of the team, another org, no org: the same 404 as an unknown id.
    for (const who of [a.out, b.m1, outsider]) {
      expect((await w.call(who, 'PATCH', path, { text: 'hacked' })).status).toBe(404);
    }
    // A message of another conversation through this one: 404.
    const elsewhere = await w.send(b.m1, b.team, 'theirs');
    w.sent.length = 0;
    expect((await w.call(a.m1, 'PATCH', w.msgPath(a.team, elsewhere.id), { text: 'x' })).status).toBe(404);
    expect((await w.call(b.m1, 'PATCH', w.msgPath(b.team, m.id), { text: 'x' })).status).toBe(404);
    // A webhook's message: never editable, even by the member who made the webhook.
    const [hook] = await q(
      `INSERT INTO chat_messages (org_id, conversation_id, author_id, source, author_name, body)
       VALUES ($1, $2, NULL, 'webhook', 'CI', 'build ok') RETURNING id`,
      [a.id, a.team],
    );
    const res = await w.call(a.m1, 'PATCH', w.msgPath(a.team, hook?.id as string), { text: 'x' });
    expect(res.status).toBe(403);
    expect((await jsonOf(res)).code).toBe('chat_message_webhook');
    const del = await w.call(a.m1, 'DELETE', w.msgPath(a.team, hook?.id as string));
    expect(del.status).toBe(403);
    // Empty text: refused without files.
    const empty = await w.call(a.m1, 'PATCH', path, { text: '  ' });
    expect(empty.status).toBe(400);
    expect((await jsonOf(empty)).code).toBe('chat_message_empty');
    expect(w.sent).toEqual([]);
    expect((await q('SELECT body FROM chat_messages WHERE id = $1', [m.id]))[0]?.body).toBe('mine');
    expect(await q('SELECT 1 FROM chat_message_edits WHERE message_id = $1', [m.id])).toEqual([]);
    // With a file the text may go.
    const up = await w.call(a.m1, 'POST', `/api/chat/conversations/${a.team}/attachments`, GIF, {
      'x-filename': 'a.gif',
      'content-type': 'image/gif',
    });
    const { attachment } = await jsonOf(up);
    const withFile = await w.send(a.m1, a.team, 'caption', [attachment.id]);
    const cleared = await w.ok(a.m1, 'PATCH', w.msgPath(a.team, withFile.id), { text: '' });
    expect(cleared.message).toMatchObject({ text: '', attachments: [{ id: attachment.id }] });
    // Deleted: 409.
    await w.ok(a.m1, 'DELETE', path);
    const gone = await w.call(a.m1, 'PATCH', path, { text: 'back' });
    expect(gone.status).toBe(409);
    expect((await jsonOf(gone)).code).toBe('chat_message_deleted');
  });
});

describe('chat v2.1: delete', () => {
  it('soft delete: text, files and reactions go, unread, lastMessage and search stay coherent', async () => {
    const w = await world();
    const a = await w.org('Delete');
    const first = await w.send(a.m1, a.team, 'first words');
    const up = await w.call(a.m1, 'POST', `/api/chat/conversations/${a.team}/attachments`, GIF, {
      'x-filename': 'a.gif',
      'content-type': 'image/gif',
    });
    const { attachment } = await jsonOf(up);
    const m = await w.send(a.m1, a.team, `secret @${await usernameOf(a.m2)}`, [attachment.id]);
    await w.ok(a.m2, 'PUT', `${w.msgPath(a.team, m.id)}/reactions/${encodeURIComponent('🎉')}`);
    const before = await w.ok(a.m2, 'GET', '/api/chat/conversations');
    expect(before.conversations[0]).toMatchObject({ unread: 2, mentioned: true });
    expect((await w.ok(a.m2, 'GET', '/api/chat/me')).unreadTotal).toBe(2);
    w.sent.length = 0;
    // Someone else cannot; the author can.
    const other = await w.call(a.m2, 'DELETE', w.msgPath(a.team, m.id));
    expect(other.status).toBe(403);
    expect((await jsonOf(other)).code).toBe('chat_not_author');
    expect((await w.call(a.out, 'DELETE', w.msgPath(a.team, m.id))).status).toBe(404);
    const { message } = await w.ok(a.m1, 'DELETE', w.msgPath(a.team, m.id));
    expect(message).toMatchObject({
      id: m.id,
      seq: m.seq,
      text: '',
      mentions: [],
      attachments: [],
      reactions: [],
      gifs: [],
      card: null,
    });
    expect(message.deletedAt).toEqual(expect.any(String));
    const events = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'delete');
    expect(events.map(([u]) => u).sort()).toEqual([a.admin, a.m1, a.m2].sort());
    expect(events[0]?.[1]).toMatchObject({ conversationId: a.team, messageId: m.id, seq: m.seq });
    // Files removed from storage, reactions dropped.
    expect((await w.call(a.m2, 'GET', attachment.url)).status).toBe(404);
    expect(await q('SELECT 1 FROM chat_attachments WHERE message_id = $1', [m.id])).toEqual([]);
    expect(await q('SELECT 1 FROM chat_reactions WHERE message_id = $1', [m.id])).toEqual([]);
    // Not unread, no mention, not the last message, not found; still in the page, as deleted.
    const after = await w.ok(a.m2, 'GET', '/api/chat/conversations');
    expect(after.conversations[0]).toMatchObject({
      unread: 1,
      mentioned: false,
      lastMessage: { seq: first.seq, excerpt: 'first words' },
    });
    expect((await w.ok(a.m2, 'GET', '/api/chat/me')).unreadTotal).toBe(1);
    expect((await w.ok(a.m2, 'GET', '/api/chat/search?q=secret')).messages).toEqual([]);
    const page = await w.ok(a.m2, 'GET', `/api/chat/conversations/${a.team}/messages`);
    expect(page.messages.map((x: { id: string }) => x.id)).toEqual([first.id, m.id]);
    expect(page.messages[1].deletedAt).toBe(message.deletedAt);
    // No reaction on a deleted message; deleting again changes nothing and tells nobody.
    const react = await w.call(
      a.m2,
      'PUT',
      `${w.msgPath(a.team, m.id)}/reactions/${encodeURIComponent('👍')}`,
    );
    expect(react.status).toBe(409);
    w.sent.length = 0;
    const again = await w.ok(a.m1, 'DELETE', w.msgPath(a.team, m.id));
    expect(again.message.deletedAt).toBe(message.deletedAt);
    expect(w.sent).toEqual([]);
    // All deleted: no lastMessage.
    await w.ok(a.m1, 'DELETE', w.msgPath(a.team, first.id));
    const none = await w.ok(a.m2, 'GET', '/api/chat/conversations');
    expect(none.conversations[0]).toMatchObject({ unread: 0, lastMessage: null });
  });
});

describe('chat v2.1: messages around a seq', () => {
  it('centres the page, says what lies on each side, pages after, members only', async () => {
    const w = await world();
    const a = await w.org('Around');
    const b = await w.org('AroundOther');
    const seqs: string[] = [];
    for (let i = 0; i < 9; i += 1) seqs.push((await w.send(a.m1, a.team, `m${i}`)).seq);
    const base = `/api/chat/conversations/${a.team}/messages`;
    const mid = await w.ok(a.m2, 'GET', `${base}?around=${seqs[4]}&limit=4`);
    expect(mid.messages.map((m: { text: string }) => m.text)).toEqual(['m3', 'm4', 'm5', 'm6']);
    expect(mid).toMatchObject({ hasBefore: true, hasAfter: true, hasMore: true });
    const start = await w.ok(a.m2, 'GET', `${base}?around=${seqs[0]}&limit=4`);
    expect(start.messages.map((m: { text: string }) => m.text)).toEqual(['m0', 'm1', 'm2']);
    expect(start).toMatchObject({ hasBefore: false, hasAfter: true });
    const next = await w.ok(a.m2, 'GET', `${base}?after=${seqs[6]}&limit=5`);
    expect(next.messages.map((m: { text: string }) => m.text)).toEqual(['m7', 'm8']);
    expect(next).toMatchObject({ hasBefore: true, hasAfter: false });
    const latest = await w.ok(a.m2, 'GET', `${base}?limit=3`);
    expect(latest).toMatchObject({ hasBefore: true, hasAfter: false, hasMore: true });
    const older = await w.ok(a.m2, 'GET', `${base}?before=${seqs[3]}&limit=2`);
    expect(older.messages.map((m: { text: string }) => m.text)).toEqual(['m1', 'm2']);
    expect(older).toMatchObject({ hasBefore: true, hasAfter: true });
    expect((await w.call(a.m2, 'GET', `${base}?around=1&before=2`)).status).toBe(400);
    for (const who of [a.out, b.m1]) {
      expect((await w.call(who, 'GET', `${base}?around=${seqs[4]}`)).status).toBe(404);
    }
  });
});

describe('chat v2.1: reaction names, member photo and status, calendarDnd', () => {
  it('names the first ten who reacted, in order, with the count of all', async () => {
    const w = await world();
    const a = await w.org('Names');
    const extra: string[] = [];
    for (let i = 0; i < 11; i += 1) extra.push(await user('fan'));
    // Put them in the org and the team.
    for (const id of extra) {
      await q("INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, 'member')", [a.id, id]);
      await q(
        'INSERT INTO chat_conversation_members (org_id, conversation_id, user_id) VALUES ($1, $2, $3)',
        [a.id, a.team, id],
      );
    }
    await q("UPDATE users SET display_name = 'Claire' WHERE id = $1", [extra[0]]);
    const m = await w.send(a.m1, a.team, 'vote');
    for (const id of extra)
      await w.ok(id, 'PUT', `${w.msgPath(a.team, m.id)}/reactions/${encodeURIComponent('👍')}`);
    const { reactions } = await w.ok(
      a.m1,
      'PUT',
      `${w.msgPath(a.team, m.id)}/reactions/${encodeURIComponent('👍')}`,
    );
    expect(reactions[0]).toMatchObject({ emoji: '👍', count: 12, me: true });
    expect(reactions[0].users).toHaveLength(10);
    expect(reactions[0].users[0]).toEqual({ userId: extra[0], name: 'Claire' });
    expect(reactions[0].users[1]).toEqual({ userId: extra[1], name: await usernameOf(extra[1] as string) });
  });

  it('ChatMember carries photoUrl and status; chat.me carries calendarDnd', async () => {
    const w = await world();
    const a = await w.org('Photo');
    await q("INSERT INTO chat_profile_photos (user_id, image, etag) VALUES ($1, '\\xffd8', 'abc')", [a.m2]);
    const { members } = await w.ok(a.m1, 'GET', '/api/chat/members');
    const m2 = members.find((x: { id: string }) => x.id === a.m2);
    expect(m2).toMatchObject({
      photoUrl: `/api/chat/photos/${a.m2}?v=abc`,
      status: 'offline',
      online: false,
    });
    expect(members.find((x: { id: string }) => x.id === a.m1)).toMatchObject({ photoUrl: null });
    const team = await w.ok(a.m1, 'GET', `/api/chat/conversations/${a.team}/members`);
    expect(team.members.find((x: { id: string }) => x.id === a.m2).photoUrl).toBe(m2.photoUrl);
    const { conversation } = await w.ok(a.m1, 'POST', '/api/chat/directs', { userId: a.m2 });
    expect(conversation.peer).toMatchObject({ id: a.m2, photoUrl: m2.photoUrl, status: 'offline' });
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).calendarDnd).toBe(true);
    await w.ok(a.m1, 'PATCH', '/api/chat/presence/settings', { calendarDnd: false });
    expect((await w.ok(a.m1, 'GET', '/api/chat/me')).calendarDnd).toBe(false);
  });
});
