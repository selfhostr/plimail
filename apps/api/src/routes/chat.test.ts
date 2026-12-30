// chat.* and chatAdmin.* (specs/api/chat.md). The security section proves that a user reads and writes nothing
// of another org, nor of a conversation they are not a member of, and that API tokens reach no chat route but
// the webhook ingress.
import { createHash, randomUUID } from 'node:crypto';
import { chatAdminRoutes, chatRoutes, type RouteContract, type WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findMentions, NotInTeamError, updateTeam } from '../chat/store.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { WEBHOOK_FAILURE_LIMIT, WEBHOOK_RATE_LIMIT } from './chat.ts';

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

async function user(name = 'u', display: string | null = null): Promise<string> {
  const [r] = await q(
    "INSERT INTO users (username, password_hash, display_name) VALUES ($1, 'x', $2) RETURNING id",
    [`${name}${++n}`, display],
  );
  return r?.id as string;
}

async function world() {
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test' });
  deps.db = t.db;
  const warn = vi.fn();
  deps.log.warn = warn as never;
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
  const call = async (who: string, method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        cookie: await as(who),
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
  /** An org with an admin and members, made through the admin routes. */
  const org = async (name: string, people: number) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    const admin = await user(`${name}-admin`, `${name} Admin`);
    await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${admin}`, { role: 'admin' });
    const members: string[] = [];
    for (let i = 0; i < people; i++) {
      const id = await user(`${name}-m`);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role: 'member' });
      members.push(id);
    }
    return { id: o.id as string, admin, members };
  };
  return { deps, app, root, call, ok, org, sent, warn };
}

describe('chat: visibility', () => {
  it('a user in no org sees no chat: chat.me says null and every other route is 404', async () => {
    const w = await world();
    const lone = await user('lone');
    expect(await w.ok(lone, 'GET', '/api/chat/me')).toEqual({
      org: null,
      role: null,
      userId: lone,
      features: {
        gifs: false,
        voiceTranscription: false,
        rooms: false,
        createChannels: false,
        conversationActions: true,
        maxAttachmentBytes: 26_214_400,
      },
      unreadTotal: 0,
      calendarDnd: true,
    });
    for (const path of ['/api/chat/members', '/api/chat/conversations', '/api/chat/teams']) {
      const res = await w.call(lone, 'GET', path);
      expect(res.status, path).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Not found', code: 'chat_not_found' });
    }
  });

  it('members of an org see each other, and their org and role', async () => {
    const w = await world();
    const a = await w.org('Acme', 2);
    expect(await w.ok(a.members[0] as string, 'GET', '/api/chat/me')).toMatchObject({
      org: { id: a.id, name: 'Acme' },
      role: 'member',
    });
    const { members } = await w.ok(a.members[0] as string, 'GET', '/api/chat/members');
    expect(members.map((m: Row) => m.id).sort()).toEqual([a.admin, ...a.members].sort());
    expect(members[0]).toMatchObject({ displayName: 'Acme Admin', role: 'admin', online: false });
  });
});

describe('chat: teams, messages, unread, mentions', () => {
  it('an org admin makes a team; members talk, read, get unread counts and mentions; events go to members only', async () => {
    const w = await world();
    const a = await w.org('Beta', 3);
    const [m1, m2, m3] = a.members as [string, string, string];
    const created = await w.call(a.admin, 'POST', '/api/chat/teams', {
      name: '#support',
      memberIds: [a.admin, m1, m2],
    });
    expect(created.status).toBe(201);
    const { team } = await jsonOf(created);
    expect(team.name).toBe('support');
    expect(
      (await w.call(a.admin, 'POST', '/api/chat/teams', { name: 'Support', memberIds: [] })).status,
    ).toBe(409);
    // Listing every team stays for org admins.
    const refused = await w.call(m1, 'GET', '/api/chat/teams');
    expect(refused.status).toBe(403);
    expect((await jsonOf(refused)).code).toBe('chat_admin_required');

    w.sent.length = 0;
    const m2Username = (await q('SELECT username FROM users WHERE id = $1', [m2]))[0]?.username as string;
    const m3Username = (await q('SELECT username FROM users WHERE id = $1', [m3]))[0]?.username as string;
    const posted = await w.call(m1, 'POST', `/api/chat/conversations/${team.id}/messages`, {
      text: `hello @${m2Username}, and @${m3Username}\nsecond line`,
    });
    expect(posted.status).toBe(201);
    const { message } = await jsonOf(posted);
    expect(message).toMatchObject({ authorId: m1, webhook: false, card: null, mentions: [m2] });
    expect(message.text).toBe(`hello @${m2Username}, and @${m3Username}\nsecond line`);
    const messages = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'message');
    expect(messages.map(([u]) => u).sort()).toEqual([a.admin, m1, m2].sort());
    expect(w.sent[0]?.[1]).toMatchObject({ type: 'chat', kind: 'message', conversationId: team.id });
    // The team was new to who wrote (specs/api/chat.md#new-channels): their own tabs hear that it is not any more.
    expect(w.sent.filter((s) => !messages.includes(s))).toEqual([
      [m1, { type: 'chat', kind: 'conversations' }],
    ]);

    const list = async (who: string) =>
      (await w.ok(who, 'GET', '/api/chat/conversations')).conversations as Row[];
    expect((await list(m2))[0]).toMatchObject({
      id: team.id,
      kind: 'team',
      name: 'support',
      unread: 1,
      mentioned: true,
    });
    expect((await list(a.admin))[0]).toMatchObject({ unread: 1, mentioned: false });
    expect((await list(m1))[0]).toMatchObject({ unread: 0 }); // the sender read their own message
    expect(await list(m3)).toEqual([]); // not in the team

    expect(await w.ok(m2, 'POST', `/api/chat/conversations/${team.id}/read`, { seq: message.seq })).toEqual({
      ok: true,
    });
    expect((await list(m2))[0]).toMatchObject({ unread: 0, mentioned: false, lastReadSeq: message.seq });
    // Never past the last message, never back.
    await w.ok(m2, 'POST', `/api/chat/conversations/${team.id}/read`, { seq: '999999999999' });
    expect((await list(m2))[0]?.lastReadSeq).toBe(message.seq);
    await w.ok(m2, 'POST', `/api/chat/conversations/${team.id}/read`, { seq: '0' });
    expect((await list(m2))[0]?.lastReadSeq).toBe(message.seq);

    // Empty text is refused.
    expect(
      (await w.call(m1, 'POST', `/api/chat/conversations/${team.id}/messages`, { text: ' \n ' })).status,
    ).toBe(400);
  });

  it('pages the history oldest first with hasMore', async () => {
    const w = await world();
    const a = await w.org('Pager', 1);
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 'p', memberIds: [a.admin] });
    for (let i = 1; i <= 5; i++)
      await w.ok(a.admin, 'POST', `/api/chat/conversations/${team.id}/messages`, { text: `m${i}` });
    const last = await w.ok(a.admin, 'GET', `/api/chat/conversations/${team.id}/messages?limit=2`);
    expect(last.messages.map((m: Row) => m.text)).toEqual(['m4', 'm5']);
    expect(last.hasMore).toBe(true);
    const before = await w.ok(
      a.admin,
      'GET',
      `/api/chat/conversations/${team.id}/messages?limit=3&before=${last.messages[0].seq}`,
    );
    expect(before.messages.map((m: Row) => m.text)).toEqual(['m1', 'm2', 'm3']);
    expect(before.hasMore).toBe(false);
  });

  it('team edits replace the members; who leaves loses the conversation; deleting removes everything', async () => {
    const w = await world();
    const a = await w.org('Gamma', 2);
    const [m1, m2] = a.members as [string, string];
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 'ops', memberIds: [m1] });
    await w.ok(m1, 'POST', `/api/chat/conversations/${team.id}/messages`, { text: 'before' });
    const { team: edited } = await w.ok(a.admin, 'PATCH', `/api/chat/teams/${team.id}`, {
      name: 'ops2',
      memberIds: [a.admin, m2],
    });
    expect(edited).toMatchObject({ name: 'ops2', memberIds: [a.admin, m2].sort() });
    expect((await w.call(m1, 'GET', `/api/chat/conversations/${team.id}/messages`)).status).toBe(404);
    // A new member starts with the history read.
    expect((await w.ok(m2, 'GET', '/api/chat/conversations')).conversations[0]).toMatchObject({ unread: 0 });
    expect((await w.ok(m2, 'GET', `/api/chat/conversations/${team.id}/messages`)).messages).toHaveLength(1);
    expect(await w.ok(a.admin, 'DELETE', `/api/chat/teams/${team.id}`)).toEqual({ ok: true });
    expect(
      (await q('SELECT count(*)::int AS n FROM chat_messages WHERE conversation_id = $1', [team.id]))[0]?.n,
    ).toBe(0);
  });

  it('a direct message is one per pair, opened by either side', async () => {
    const w = await world();
    const a = await w.org('Delta', 2);
    const [m1, m2] = a.members as [string, string];
    const one = await w.ok(m1, 'POST', '/api/chat/directs', { userId: m2 });
    const two = await w.ok(m2, 'POST', '/api/chat/directs', { userId: m1 });
    expect(one.conversation.id).toBe(two.conversation.id);
    expect(one.conversation).toMatchObject({ kind: 'direct', peer: { id: m2 } });
    expect((await w.call(m1, 'POST', '/api/chat/directs', { userId: m1 })).status).toBe(400);
    await w.ok(m2, 'POST', `/api/chat/conversations/${one.conversation.id}/messages`, { text: 'hi' });
    expect((await w.ok(m1, 'GET', '/api/chat/conversations')).conversations[0]).toMatchObject({ unread: 1 });
    // Webhooks are for teams only.
    expect((await w.call(m1, 'GET', `/api/chat/conversations/${one.conversation.id}/webhooks`)).status).toBe(
      404,
    );
  });

  it('an empty direct message is listed to the one who opened it only, until the first message', async () => {
    const w = await world();
    const a = await w.org('Delta2', 3);
    const [m1, m2, m3] = a.members as [string, string, string];
    const ids = async (who: string) =>
      ((await w.ok(who, 'GET', '/api/chat/conversations')).conversations as Row[]).map((c) => c.id);
    const { conversation } = await w.ok(m1, 'POST', '/api/chat/directs', { userId: m2 });
    expect(await ids(m1)).toContain(conversation.id);
    expect(await ids(m2)).not.toContain(conversation.id);
    // Whoever opens it now has it; the other no longer does.
    await w.ok(m2, 'POST', '/api/chat/directs', { userId: m1 });
    expect(await ids(m2)).toContain(conversation.id);
    expect(await ids(m1)).not.toContain(conversation.id);
    await w.ok(m2, 'POST', `/api/chat/conversations/${conversation.id}/messages`, { text: 'hi' });
    expect(await ids(m1)).toContain(conversation.id);
    expect(await ids(m2)).toContain(conversation.id);
    expect(await ids(m3)).not.toContain(conversation.id);
  });

  it('finds mentions on whole usernames only', () => {
    const people = [
      { id: 'a', username: 'ann' },
      { id: 'b', username: 'ann.b@x.ch' },
      { id: 'c', username: 'Cy' },
    ];
    expect(findMentions('hi @ann.', people)).toEqual(['a']);
    expect(findMentions('hi @annie and mail@ann', people)).toEqual([]);
    expect(findMentions('cc @ann.b@x.ch, @CY!', people).sort()).toEqual(['b', 'c']);
  });
});

describe('chat: incoming webhooks', () => {
  it('a team member adds a webhook; its URL posts a signed card; revoked, the URL is dead', async () => {
    const w = await world();
    const a = await w.org('Hooks', 1);
    const [m1] = a.members as [string];
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', {
      name: 'alerts',
      memberIds: [a.admin, m1],
    });
    const created = await w.call(m1, 'POST', `/api/chat/conversations/${team.id}/webhooks`, {
      name: 'Monitoring',
    });
    expect(created.status).toBe(201);
    const { webhook, url } = await jsonOf(created);
    expect(url).toMatch(/^https:\/\/mail\.example\.test\/api\/chat\/hooks\/plch_[A-Za-z0-9_-]{43}$/);
    const token = url.split('/').pop() as string;
    // Stored hashed only.
    const stored = await q('SELECT token_hash FROM chat_webhooks WHERE id = $1', [webhook.id]);
    expect(stored[0]?.token_hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(await q('SELECT * FROM chat_webhooks'))).not.toContain(token);
    expect((await w.ok(a.admin, 'GET', `/api/chat/conversations/${team.id}/webhooks`)).webhooks).toHaveLength(
      1,
    );

    w.sent.length = 0;
    const post = (body: unknown, path = `/api/chat/hooks/${token}`) =>
      w.app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const res = await post({
      text: 'Disk at 91 %',
      title: 'dev',
      status: 'warn',
      fields: [{ label: 'Host', value: 'dev' }],
    });
    expect(res.status).toBe(201);
    expect(w.sent.map(([u]) => u).sort()).toEqual([a.admin, m1].sort());
    const { messages } = await w.ok(m1, 'GET', `/api/chat/conversations/${team.id}/messages`);
    expect(messages[0]).toMatchObject({
      authorId: null,
      authorName: 'Monitoring',
      webhookId: webhook.id,
      webhook: true,
      text: 'Disk at 91 %',
      card: { title: 'dev', status: 'warn', fields: [{ label: 'Host', value: 'dev' }] },
    });
    expect((await w.ok(m1, 'GET', '/api/chat/conversations')).conversations[0]).toMatchObject({ unread: 1 });

    // A bad body and a bad status are 400s, logged without the token.
    expect((await post({ title: 'no text' })).status).toBe(400);
    expect((await post({ text: 'x', status: 'red' })).status).toBe(400);
    expect(w.warn).toHaveBeenCalled();
    expect(JSON.stringify(w.warn.mock.calls)).not.toContain(token);

    expect(await w.ok(m1, 'DELETE', `/api/chat/conversations/${team.id}/webhooks/${webhook.id}`)).toEqual({
      ok: true,
    });
    const dead = await post({ text: 'after revoke' });
    expect(dead.status).toBe(404);
    // The message stays, signed with the webhook's name.
    const after = await w.ok(m1, 'GET', `/api/chat/conversations/${team.id}/messages`);
    expect(after.messages[0]).toMatchObject({ authorName: 'Monitoring', webhook: true, webhookId: null });
  });

  it('rate limits a webhook and unknown tokens per address', async () => {
    const w = await world();
    const a = await w.org('Rate', 0);
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 'r', memberIds: [a.admin] });
    const { url } = await w.ok(a.admin, 'POST', `/api/chat/conversations/${team.id}/webhooks`, { name: 'R' });
    const path = new URL(url).pathname;
    const post = (p: string) =>
      w.app.request(p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"text":"x"}',
      });
    for (let i = 0; i < WEBHOOK_RATE_LIMIT.max; i++) expect((await post(path)).status).toBe(201);
    const limited = await post(path);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    for (let i = 0; i < WEBHOOK_FAILURE_LIMIT.max; i++)
      expect((await post(`/api/chat/hooks/plch_${'x'.repeat(43)}`)).status).toBe(404);
    expect((await post(`/api/chat/hooks/plch_${'y'.repeat(43)}`)).status).toBe(429);
  });
});

describe('chat: security', () => {
  async function twoOrgs() {
    const w = await world();
    const a = await w.org('Org-A', 2);
    const b = await w.org('Org-B', 1);
    const [a1, a2] = a.members as [string, string];
    const [b1] = b.members as [string];
    const { team: teamA } = await w.ok(a.admin, 'POST', '/api/chat/teams', {
      name: 'secret',
      memberIds: [a.admin, a1],
    });
    await w.ok(a1, 'POST', `/api/chat/conversations/${teamA.id}/messages`, { text: 'top secret' });
    const { conversation: dmA } = await w.ok(a1, 'POST', '/api/chat/directs', { userId: a.admin });
    const { webhook } = await w.ok(a1, 'POST', `/api/chat/conversations/${teamA.id}/webhooks`, { name: 'W' });
    return { w, a, b, a1, a2, b1, teamA, dmA, webhook };
  }

  /** Every conversation route on a conversation, as `who`: each must be 404 and change nothing. */
  async function locked(
    w: Awaited<ReturnType<typeof world>>,
    who: string,
    conversationId: string,
    webhookId: string,
  ) {
    const before = await q('SELECT count(*)::int AS n FROM chat_messages');
    const attempts: Array<[string, string, unknown?]> = [
      ['GET', `/api/chat/conversations/${conversationId}/messages`],
      ['GET', `/api/chat/conversations/${conversationId}/members`],
      ['POST', `/api/chat/conversations/${conversationId}/messages`, { text: 'intrusion' }],
      ['POST', `/api/chat/conversations/${conversationId}/read`, { seq: '1' }],
      ['GET', `/api/chat/conversations/${conversationId}/webhooks`],
      ['POST', `/api/chat/conversations/${conversationId}/webhooks`, { name: 'evil' }],
      ['DELETE', `/api/chat/conversations/${conversationId}/webhooks/${webhookId}`],
    ];
    for (const [method, path, body] of attempts) {
      const res = await w.call(who, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await jsonOf(res), `${method} ${path}`).toEqual({ error: 'Not found', code: 'chat_not_found' });
    }
    expect(await q('SELECT count(*)::int AS n FROM chat_messages')).toEqual(before);
    expect((await q('SELECT count(*)::int AS n FROM chat_webhooks WHERE id = $1', [webhookId]))[0]?.n).toBe(
      1,
    );
  }

  it('a user of another org can neither read nor write a team or a direct message of org A', async () => {
    const { w, b, b1, teamA, dmA, webhook } = await twoOrgs();
    await locked(w, b1, teamA.id, webhook.id);
    await locked(w, b1, dmA.id, webhook.id);
    // Nor can org B's admin, nor manage org A's team.
    await locked(w, b.admin, teamA.id, webhook.id);
    for (const [method, body] of [
      ['PATCH', { name: 'pwned' }],
      ['DELETE', undefined],
    ] as const) {
      expect((await w.call(b.admin, method, `/api/chat/teams/${teamA.id}`, body)).status).toBe(404);
    }
    expect((await w.ok(b.admin, 'GET', '/api/chat/teams')).teams).toEqual([]);
  });

  it('a member of the same org who is not in the conversation can neither read nor write it', async () => {
    const { w, a2, teamA, dmA, webhook } = await twoOrgs();
    await locked(w, a2, teamA.id, webhook.id);
    await locked(w, a2, dmA.id, webhook.id);
  });

  it('nobody can list, message or add a user of another org', async () => {
    const { w, a, b, a1, b1 } = await twoOrgs();
    const members = (await w.ok(b1, 'GET', '/api/chat/members')).members as Row[];
    expect(members.map((m) => m.id)).not.toContain(a1);
    expect((await w.call(b1, 'POST', '/api/chat/directs', { userId: a1 })).status).toBe(404);
    expect(
      (await w.call(b.admin, 'POST', '/api/chat/teams', { name: 'mix', memberIds: [b1, a1] })).status,
    ).toBe(404);
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 'own', memberIds: [a1] });
    expect(
      (await w.call(a.admin, 'PATCH', `/api/chat/teams/${team.id}`, { memberIds: [a1, b1] })).status,
    ).toBe(404);
    const convs = (await w.ok(b1, 'GET', '/api/chat/conversations')).conversations as Row[];
    expect(convs).toEqual([]);
  });

  it('an event of org A never reaches a user of org B', async () => {
    const { w, b, b1, a1, teamA } = await twoOrgs();
    w.sent.length = 0;
    await w.ok(a1, 'POST', `/api/chat/conversations/${teamA.id}/messages`, { text: 'again' });
    expect(w.sent.map(([u]) => u)).not.toContain(b1);
    expect(w.sent.map(([u]) => u)).not.toContain(b.admin);
  });

  it('removed from the org, a user loses every conversation at once', async () => {
    const { w, a, a1, teamA, dmA, webhook } = await twoOrgs();
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${a.id}/members/${a1}`);
    expect(await w.ok(a1, 'GET', '/api/chat/me')).toMatchObject({ org: null });
    const res = await w.call(a1, 'GET', `/api/chat/conversations/${teamA.id}/messages`);
    expect(res.status).toBe(404);
    expect(
      (await w.call(a1, 'POST', `/api/chat/conversations/${dmA.id}/messages`, { text: 'x' })).status,
    ).toBe(404);
    expect(
      (await w.call(a1, 'DELETE', `/api/chat/conversations/${teamA.id}/webhooks/${webhook.id}`)).status,
    ).toBe(404);
  });

  it('a user may be in one org only; only an instance admin manages orgs', async () => {
    const { w, a, b, a1 } = await twoOrgs();
    const res = await w.call(w.root, 'PUT', `/api/admin/chat/orgs/${b.id}/members/${a1}`, { role: 'member' });
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).code).toBe('chat_other_org');
    for (const [method, path, body] of [
      ['GET', '/api/admin/chat/orgs'],
      ['POST', '/api/admin/chat/orgs', { name: 'x' }],
      ['PUT', `/api/admin/chat/orgs/${a.id}/members/${a1}`, { role: 'admin' }],
      ['DELETE', `/api/admin/chat/orgs/${a.id}`],
    ] as const) {
      // An org admin is not an instance admin.
      expect((await w.call(a.admin, method, path, body)).status, `${method} ${path}`).toBe(403);
    }
  });

  it('API tokens reach no chat route but the webhook ingress', async () => {
    const { w, a, teamA, a1 } = await twoOrgs();
    await t.pool.query(
      `INSERT INTO system_settings (key, value, updated_at) VALUES ('api_tokens_enabled', 'true', NOW())
       ON CONFLICT (key) DO UPDATE SET value = 'true'`,
    );
    const token = `plm_${'T'.repeat(43)}`;
    await t.pool.query(
      `INSERT INTO api_tokens (user_id, name, token_hash, scopes, expires_at, confirmed_with)
       VALUES ($1, 'all', $2, '["mail:read","mail:organize","mail:send"]'::jsonb, NOW() + interval '1 day', 'password')`,
      [a1, createHash('sha256').update(token).digest('hex')],
    );
    const routes = [...chatRoutes, ...chatAdminRoutes] as readonly RouteContract[];
    for (const r of routes) {
      if (r.id === 'chat.webhookIngress') continue;
      const path = r.path
        .replace(':id', teamA.id)
        .replace(':webhookId', randomUUID())
        .replace(':userId', a.admin);
      const res = await w.app.request(path, {
        method: r.method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: r.method === 'GET' ? undefined : '{}',
      });
      expect(res.status, r.id).toBe(403);
      expect((await jsonOf(res)).code, r.id).toBe('token_not_allowed');
    }
    const { url } = await w.ok(a1, 'POST', `/api/chat/conversations/${teamA.id}/webhooks`, { name: 'tok' });
    const res = await w.app.request(new URL(url).pathname, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{"text":"from a tool"}',
    });
    expect(res.status).toBe(201);
  });

  it('the webhook ingress needs no session and no X-Requested-With; a chat error never reaches the engine', async () => {
    const { w, teamA, a1 } = await twoOrgs();
    const engine = w.deps.engine as unknown as Record<string, unknown>;
    const methods = new Set<string>();
    for (let p = Object.getPrototypeOf(engine); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      for (const k of Object.getOwnPropertyNames(p))
        if (k !== 'constructor' && typeof engine[k] === 'function') methods.add(k);
    }
    const spies = [...methods].map((k) => vi.spyOn(engine as never, k as never));
    expect(spies.length).toBeGreaterThan(5);
    const { url } = await w.ok(a1, 'POST', `/api/chat/conversations/${teamA.id}/webhooks`, { name: 'plain' });
    const res = await w.app.request(new URL(url).pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"text":"ok"}',
    });
    expect(res.status).toBe(201);
    // A broken chat query answers the chat request with a 500 and nothing else.
    await t.pool.query('ALTER TABLE chat_messages RENAME TO chat_messages_away');
    try {
      const broken = await w.call(a1, 'GET', `/api/chat/conversations/${teamA.id}/messages`);
      expect(broken.status).toBe(500);
    } finally {
      await t.pool.query('ALTER TABLE chat_messages_away RENAME TO chat_messages');
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

describe('chat: review fixes', () => {
  const post = (w: Awaited<ReturnType<typeof world>>, url: string, body: string) =>
    w.app.request(new URL(url).pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });

  it('a member removed from the org takes their webhooks with them: the URL answers 404', async () => {
    const w = await world();
    const a = await w.org('Leave', 2);
    const [bob, ann] = a.members as [string, string];
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 't', memberIds: [bob, ann] });
    const mine = await w.ok(bob, 'POST', `/api/chat/conversations/${team.id}/webhooks`, { name: 'Bob' });
    const hers = await w.ok(ann, 'POST', `/api/chat/conversations/${team.id}/webhooks`, { name: 'Ann' });
    expect((await post(w, mine.url, '{"text":"x"}')).status).toBe(201);
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${a.id}/members/${bob}`);
    expect((await post(w, mine.url, '{"text":"after"}')).status).toBe(404);
    expect((await post(w, hers.url, '{"text":"still"}')).status).toBe(201);
  });

  it('a member removed from a team takes the webhooks they made there: the URL answers 404', async () => {
    const w = await world();
    const a = await w.org('LeaveTeam', 2);
    const [bob, ann] = a.members as [string, string];
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 't', memberIds: [bob, ann] });
    const mine = await w.ok(bob, 'POST', `/api/chat/conversations/${team.id}/webhooks`, { name: 'Bob' });
    const hers = await w.ok(ann, 'POST', `/api/chat/conversations/${team.id}/webhooks`, { name: 'Ann' });
    await w.ok(a.admin, 'PATCH', `/api/chat/teams/${team.id}`, { memberIds: [a.admin, ann] });
    expect((await post(w, mine.url, '{"text":"after"}')).status).toBe(404);
    expect((await post(w, hers.url, '{"text":"still"}')).status).toBe(201);
  });

  it('a deleted user takes their webhooks with them: the URL answers 404', async () => {
    const w = await world();
    const a = await w.org('Gone', 2);
    const [bob, ann] = a.members as [string, string];
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 't', memberIds: [bob, ann] });
    const mine = await w.ok(bob, 'POST', `/api/chat/conversations/${team.id}/webhooks`, { name: 'Bob' });
    expect((await post(w, mine.url, '{"text":"before"}')).status).toBe(201);
    await q('DELETE FROM users WHERE id = $1', [bob]);
    expect((await post(w, mine.url, '{"text":"after"}')).status).toBe(404);
    // The message it posted stays, signed with its name.
    const { messages } = await w.ok(ann, 'GET', `/api/chat/conversations/${team.id}/messages`);
    expect(messages.map((m: Row) => m.authorName)).toContain('Bob');
  });

  it('the ingress body is capped at 64 KB', async () => {
    const w = await world();
    const a = await w.org('Big', 0);
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 'b', memberIds: [a.admin] });
    const { url } = await w.ok(a.admin, 'POST', `/api/chat/conversations/${team.id}/webhooks`, { name: 'B' });
    const res = await post(w, url, JSON.stringify({ text: 'x', title: 'y'.repeat(70 * 1024) }));
    expect(res.status).toBe(413);
  });

  it('an address past its budget of unknown tokens is refused before any lookup; last use is written on acceptance only', async () => {
    const w = await world();
    const a = await w.org('Budget', 0);
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 'b', memberIds: [a.admin] });
    const { url, webhook } = await w.ok(a.admin, 'POST', `/api/chat/conversations/${team.id}/webhooks`, {
      name: 'B',
    });
    expect((await post(w, url, '{"title":"no text"}')).status).toBe(400);
    expect(
      (await q('SELECT last_used_at FROM chat_webhooks WHERE id = $1', [webhook.id]))[0]?.last_used_at,
    ).toBeNull();
    // Good tokens give their hit back.
    for (let i = 0; i < WEBHOOK_FAILURE_LIMIT.max + 2; i++) {
      w.deps.auth.limiter.reset(`chat-hook:${webhook.id}`);
      expect((await post(w, url, '{"text":"ok"}')).status).toBe(201);
    }
    expect(
      (await q('SELECT last_used_at FROM chat_webhooks WHERE id = $1', [webhook.id]))[0]?.last_used_at,
    ).not.toBeNull();
    for (let i = 0; i < WEBHOOK_FAILURE_LIMIT.max; i++) {
      await post(w, `https://x/api/chat/hooks/plch_${'z'.repeat(43)}`, '{"text":"x"}');
    }
    // Past the budget no lookup runs: with the table gone, a lookup would be a 500.
    await t.pool.query('ALTER TABLE chat_webhooks RENAME TO chat_webhooks_gone');
    try {
      expect((await post(w, url, '{"text":"good token, spent address"}')).status).toBe(429);
    } finally {
      await t.pool.query('ALTER TABLE chat_webhooks_gone RENAME TO chat_webhooks');
    }
  });

  it('a direct message whose other member left takes no new message', async () => {
    const w = await world();
    const a = await w.org('Dm', 2);
    const [bob, ann] = a.members as [string, string];
    const { conversation } = await w.ok(ann, 'POST', '/api/chat/directs', { userId: bob });
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${a.id}/members/${bob}`);
    const res = await w.call(ann, 'POST', `/api/chat/conversations/${conversation.id}/messages`, {
      text: 'hello?',
    });
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).code).toBe('chat_direct_closed');
    expect(
      (
        await q('SELECT count(*)::int AS n FROM chat_messages WHERE conversation_id = $1', [conversation.id])
      )[0]?.n,
    ).toBe(0);
  });

  it('the token of a webhook URL never reaches the error log', async () => {
    const w = await world();
    const errors = vi.fn();
    w.deps.log.error = errors as never;
    const a = await w.org('Leak', 0);
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 'l', memberIds: [a.admin] });
    const { url } = await w.ok(a.admin, 'POST', `/api/chat/conversations/${team.id}/webhooks`, { name: 'L' });
    const token = url.split('/').pop() as string;
    await t.pool.query('ALTER TABLE chat_webhooks RENAME TO chat_webhooks_away');
    try {
      expect((await post(w, url, '{"text":"x"}')).status).toBe(500);
    } finally {
      await t.pool.query('ALTER TABLE chat_webhooks_away RENAME TO chat_webhooks');
    }
    expect(errors).toHaveBeenCalled();
    expect(JSON.stringify(errors.mock.calls)).toContain('/api/chat/hooks/:token');
    expect(JSON.stringify(errors.mock.calls)).not.toContain(token);
  });
});

describe('chat: teams any member creates', () => {
  it('a member creates a team (joining it), and only they or an admin rename, re-member or delete it', async () => {
    const w = await world();
    const a = await w.org('Open', 3);
    const [m1, m2, m3] = a.members as [string, string, string];
    w.sent.length = 0;
    const created = await w.call(m1, 'POST', '/api/chat/teams', { name: 'projet', memberIds: [m2] });
    expect(created.status).toBe(201);
    const { team } = await jsonOf(created);
    expect(team).toEqual({
      id: team.id,
      name: 'projet',
      memberIds: [a.admin, m1, m2].sort(),
      createdBy: m1,
      posts: false,
    });
    expect(new Set(w.sent.map(([to]) => to))).toEqual(new Set([a.admin, m1, m2]));
    const [conv] = (await w.ok(m2, 'GET', '/api/chat/conversations')).conversations;
    expect(conv).toMatchObject({ id: team.id, kind: 'team', createdBy: m1 });

    // Another member, in the team or not, may not manage it.
    for (const who of [m2, m3]) {
      for (const [method, body] of [
        ['PATCH', { name: 'renamed' }],
        ['PATCH', { memberIds: [who] }],
        ['DELETE', undefined],
      ] as const) {
        const res = await w.call(who, method, `/api/chat/teams/${team.id}`, body);
        expect(res.status).toBe(403);
        expect(await jsonOf(res)).toEqual({
          error: 'Team creator or organisation admin required',
          code: 'chat_team_manager_required',
        });
      }
    }
    expect((await w.ok(a.admin, 'GET', '/api/chat/teams')).teams).toEqual([team]);

    // The creator renames it and changes its members.
    const { team: renamed } = await w.ok(m1, 'PATCH', `/api/chat/teams/${team.id}`, {
      name: 'projet-x',
      memberIds: [a.admin, m1, m3],
    });
    expect(renamed).toMatchObject({
      name: 'projet-x',
      memberIds: [a.admin, m1, m3].sort(),
      createdBy: m1,
    });
    // An admin does too. The creator taken out of it manages it no more, and cannot put themselves back.
    await w.ok(a.admin, 'PATCH', `/api/chat/teams/${team.id}`, { memberIds: [a.admin, m3] });
    for (const [method, body] of [
      ['PATCH', { memberIds: [a.admin, m1, m3] }],
      ['PATCH', { name: 'renamed' }],
      ['DELETE', undefined],
    ] as const) {
      expect((await w.call(m1, method, `/api/chat/teams/${team.id}`, body)).status).toBe(403);
    }
    expect((await w.call(m1, 'GET', `/api/chat/conversations/${team.id}/messages`)).status).toBe(404);
    // Taken out while their own change was on its way: it is refused too.
    await expect(
      updateTeam(t.db, a.id, team.id, { memberIds: [a.admin, m1, m3] }, false, m1),
    ).rejects.toBeInstanceOf(NotInTeamError);
    // Put back by someone else, they manage it again.
    await w.ok(a.admin, 'PATCH', `/api/chat/teams/${team.id}`, { memberIds: [a.admin, m1, m3] });
    expect(await w.ok(m1, 'DELETE', `/api/chat/teams/${team.id}`)).toEqual({ ok: true });
    const { team: other } = await w.ok(m2, 'POST', '/api/chat/teams', { name: 'autre', memberIds: [] });
    expect(other.memberIds).toEqual([a.admin, m2].sort());
    expect(await w.ok(a.admin, 'DELETE', `/api/chat/teams/${other.id}`)).toEqual({ ok: true });
    expect((await w.ok(a.admin, 'GET', '/api/chat/teams')).teams).toEqual([]);
  });

  it('an admin is in the team they create without naming themselves; another org sees and manages nothing', async () => {
    const w = await world();
    const a = await w.org('OpenA', 1);
    const b = await w.org('OpenB', 1);
    const [a1] = a.members as [string];
    const [b1] = b.members as [string];
    const { team } = await w.ok(a.admin, 'POST', '/api/chat/teams', { name: 'ops', memberIds: [a1] });
    expect(team.memberIds).toEqual([a.admin, a1].sort());
    expect(team.createdBy).toBe(a.admin);
    const { team: mine } = await w.ok(a1, 'POST', '/api/chat/teams', { name: 'mine', memberIds: [] });
    // A member of another org: the team does not exist for them, even its creator's id in it is unknown.
    for (const who of [b1, b.admin]) {
      for (const [method, body] of [
        ['PATCH', { name: 'x' }],
        ['DELETE', undefined],
      ] as const) {
        expect((await w.call(who, method, `/api/chat/teams/${mine.id}`, body)).status).toBe(404);
      }
    }
    expect((await w.call(b1, 'POST', '/api/chat/teams', { name: 'mix', memberIds: [a1] })).status).toBe(404);
    // The direct conversations carry no creator.
    const { conversation } = await w.ok(a1, 'POST', '/api/chat/directs', { userId: a.admin });
    expect(conversation.createdBy).toBeNull();
  });
});
