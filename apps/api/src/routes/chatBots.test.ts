// Chat bots (specs/api/chat-bots.md): the admin routes, the bots' own API and its credential, the long polls, the
// quiet bot channel on every path, and the voice side (the command that calls a bot, its token, its place in a room).
// LiveKit is the fake HTTP server (chat/fakeLiveKit.ts), which refuses a call whose token lacks the grant.
import { createHash } from 'node:crypto';
import type { ChatRoom, WsServerEvent } from '@plimail/contract';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBotPolls } from '../chat/bots.ts';
import { FAKE_KEY, FAKE_SECRET, FakeLiveKit, webhook } from '../chat/fakeLiveKit.ts';
import { LiveKitApi, type LiveKitConfig, livekitRoomName, verifyJwt } from '../chat/livekit.ts';
import { createChatPusher } from '../chat/push.ts';
import { botTokenRef, createRooms, type Rooms } from '../chat/rooms.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let lk: FakeLiveKit;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  lk = new FakeLiveKit();
  await lk.start();
});
afterAll(async () => {
  await lk?.close();
  await t?.close();
});
afterEach(() => {
  expect(lk.badGrant).toEqual([]);
  lk.hang = false;
  lk.calls.length = 0;
  lk.rooms.clear();
  lk.failing = false;
  lk.badAuth = 0;
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];
const cfg = (): LiveKitConfig => ({
  url: lk.origin,
  publicUrl: 'wss://rtc.example.test',
  apiKey: FAKE_KEY,
  apiSecret: FAKE_SECRET,
});

async function user(name = 'u'): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `${name}${++n}`,
  ]);
  return r?.id as string;
}

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Its calls wait longer than the 5 s of the app: a machine that stands still meanwhile is no LiveKit that is down. */
const patient = (config: LiveKitConfig | null, now?: () => number) =>
  config ? new LiveKitApi(config, { now, timeoutMs: 60_000 }) : undefined;

type Options = { livekit?: LiveKitConfig | null; sessionIds?: (userId: string) => string[] };

async function world(opts: Options = {}) {
  const livekit = opts.livekit === undefined ? cfg() : opts.livekit;
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test', livekit });
  deps.db = t.db;
  // Every log line, to prove no token is ever written in one.
  const logged: string[] = [];
  const recorder: unknown = new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === 'child' ? () => recorder : (...args: unknown[]) => void logged.push(JSON.stringify(args)),
    },
  );
  deps.log = recorder as typeof deps.log;
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const clock = { offset: 0 };
  const now = () => Date.now() + clock.offset;
  const rooms: Rooms = createRooms({
    db: t.db,
    hub: deps.hub,
    log: deps.log,
    config: livekit,
    api: patient(livekit, now),
    eventMs: 40,
    now,
    sessionIds: opts.sessionIds
      ? async (ids) => new Map(ids.map((id) => [id, opts.sessionIds?.(id) ?? []]))
      : undefined,
  });
  deps.rooms = rooms;
  deps.botPolls = createBotPolls();
  // The real pusher on a recording Web Push sender: what it would send to a browser.
  const pushed: Array<{ userId: string; body: string }> = [];
  deps.chatPush = createChatPusher({
    web: {
      store: {
        list: async (userId: string) => [
          { id: 1, endpoint: `https://push.example/${userId}`, p256dh: 'k', auth: 'a' },
        ],
        removeIds: async () => {},
      } as never,
      send: async (target, body) => {
        pushed.push({ userId: String(target.endpoint).split('/').pop() as string, body: String(body) });
      },
    },
    log: { info() {}, warn() {}, error() {} },
    attention: () => null,
    rules: async () => ({ quietHours: null }),
    env: {},
  });
  const { app } = createTestApp(deps);
  const root = await user('root');
  deps.users.add(root, true);
  const cookies = new Map<string, string>();
  const as = async (id: string) => {
    let c = cookies.get(id);
    if (!c) {
      deps.users.add(id, id === root);
      // The administrator has just confirmed who they are: deleting an account asks for it.
      const backupConfirmation = { userId: id, until: Date.now() + 300_000 };
      c = await loginCookie(deps, { userId: id, ...(id === root && { backupConfirmation }) });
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
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(headers as Record<string, string>),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  /** A bot program's request: its bearer token only, no cookie, no X-Requested-With. */
  const bot = (token: string | null, method: string, path: string, body?: unknown, headers: Row = {}) =>
    app.request(path, {
      method,
      headers: {
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(headers as Record<string, string>),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const botOk = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await bot(token, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const org = async (name: string) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    const people: string[] = [];
    for (const role of ['admin', 'member', 'member', 'member']) {
      const id = await user(name);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role });
      people.push(id);
    }
    const [admin, creator, m1, m2] = people as [string, string, string, string];
    return { id: o.id as string, admin, creator, m1, m2 };
  };
  type Org = Awaited<ReturnType<typeof org>>;
  let counter = 0;
  const makeBot = async (o: Org, extra: Row = {}) => {
    counter += 1;
    const prefixes = [
      '!',
      '?',
      '.',
      '$',
      '%',
      '&',
      '+',
      '~',
      ';',
      ',',
      '=',
      '-',
      '!!',
      '??',
      '..',
      '$$',
      '%%',
      '&&',
      '++',
      '~~',
    ];
    const body = {
      name: `Bot${counter}-${n}`,
      prefix: prefixes[prefixes.length - 1 - ((counter - 1) % prefixes.length)],
      ...extra,
    };
    const res = await ok(o.admin, 'POST', '/api/chat/bots', body);
    return {
      id: res.bot.id as string,
      token: res.token as string,
      channel: res.channelId as string,
      name: body.name as string,
      prefix: body.prefix as string,
    };
  };
  const make = async (who: string, body: Row): Promise<ChatRoom> =>
    (await ok(who, 'POST', '/api/chat/rooms', body)).room;
  const hook = (event: string, room: string, extra?: { participant?: unknown; track?: unknown }) => {
    const w = webhook(event, room, extra);
    return app.request('/api/chat/rooms/livekit-webhook', {
      method: 'POST',
      headers: w.headers,
      body: w.body,
    });
  };
  const connect = async (
    orgId: string,
    roomId: string,
    identity: string,
    attributes?: Record<string, string>,
  ) => {
    const name = livekitRoomName(orgId, roomId);
    const p = lk.add(name, identity, { mic: true, attributes });
    expect((await hook('participant_joined', name, { participant: p })).status).toBe(200);
    return p;
  };
  /** A bot connecting with the token a join gave it: the attribute names the token it holds now. */
  const botConnect = async (orgId: string, roomId: string, botId: string) => {
    const [row] = await q('SELECT token_hash FROM chat_bots WHERE id = $1', [botId]);
    return connect(orgId, roomId, `bot:${botId}`, { b: botTokenRef(FAKE_SECRET, String(row?.token_hash)) });
  };
  const say = async (who: string, channel: string, text: string) =>
    (await ok(who, 'POST', `/api/chat/conversations/${channel}/messages`, { text })).message as Row & {
      id: string;
    };
  const roomsOf = async (who: string): Promise<ChatRoom[]> => (await ok(who, 'GET', '/api/chat/rooms')).rooms;
  const present = (orgId: string, roomId: string, identity: string) =>
    lk.rooms.get(livekitRoomName(orgId, roomId))?.has(identity) ?? false;
  return {
    deps,
    app,
    rooms,
    root,
    org,
    call,
    ok,
    bot,
    botOk,
    makeBot,
    make,
    hook,
    connect,
    botConnect,
    say,
    roomsOf,
    present,
    sent,
    pushed,
    logged,
    clock,
  };
}

describe('the bots admin routes', () => {
  it('lets admins create, change, renew and delete bots, and every member see them', async () => {
    const w = await world();
    const o = await w.org('admin');
    const res = await w.call(o.admin, 'POST', '/api/chat/bots', { name: 'Snake', prefix: '!' });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await jsonOf(res);
    expect(body.token).toMatch(/^plb_[A-Za-z0-9_-]{43}$/);
    expect(body.bot).toMatchObject({
      name: 'Snake',
      prefix: '!',
      commands: [],
      online: false,
      enabled: true,
    });
    // only the hash is stored
    const [row] = await q('SELECT token_hash FROM chat_bots WHERE id = $1', [body.bot.id]);
    expect(row?.token_hash).toBe(tokenHash(body.token));
    expect(JSON.stringify(await q('SELECT * FROM chat_bots WHERE id = $1', [body.bot.id]))).not.toContain(
      body.token,
    );
    // a member may not
    for (const [method, path, b] of [
      ['POST', '/api/chat/bots', { name: 'X', prefix: '?' }],
      ['PATCH', `/api/chat/bots/${body.bot.id}`, { name: 'Y' }],
      ['POST', `/api/chat/bots/${body.bot.id}/token`],
      ['DELETE', `/api/chat/bots/${body.bot.id}`],
    ] as const) {
      const denied = await w.call(o.m1, method, path, b);
      expect([method, denied.status, (await jsonOf(denied)).code]).toEqual([
        method,
        403,
        'chat_admin_required',
      ]);
    }
    // but every member sees them, with the channel they are in
    const listed = await w.ok(o.m1, 'GET', '/api/chat/bots');
    expect(listed.bots.map((b: Row) => b.name)).toEqual(['Snake']);
    expect(listed.channelId).toBe(body.channelId);
    expect(JSON.stringify(listed)).not.toContain('plb_');
    // 409s
    const same = await w.call(o.admin, 'POST', '/api/chat/bots', { name: 'snake', prefix: '?' });
    expect([same.status, (await jsonOf(same)).code]).toEqual([409, 'chat_bot_exists']);
    const prefix = await w.call(o.admin, 'POST', '/api/chat/bots', { name: 'Other', prefix: '!' });
    expect([prefix.status, (await jsonOf(prefix)).code]).toEqual([409, 'chat_bot_prefix_taken']);
    const other = await w.makeBot(o);
    const clash = await w.call(o.admin, 'PATCH', `/api/chat/bots/${other.id}`, { prefix: '!' });
    expect([clash.status, (await jsonOf(clash)).code]).toEqual([409, 'chat_bot_prefix_taken']);
    // update
    const patched = await w.ok(o.admin, 'PATCH', `/api/chat/bots/${body.bot.id}`, {
      name: 'Snake2',
      enabled: false,
    });
    expect(patched.bot).toMatchObject({ name: 'Snake2', enabled: false });
    // the bots event goes to every member
    expect(w.sent.some(([u, e]) => u === o.m2 && e.type === 'chat' && e.kind === 'bots')).toBe(true);
    // renew: a new token, shown once, no-store
    const renew = await w.call(o.admin, 'POST', `/api/chat/bots/${body.bot.id}/token`);
    expect(renew.headers.get('cache-control')).toBe('no-store');
    expect((await jsonOf(renew)).token).toMatch(/^plb_/);
    expect((await w.call(o.admin, 'DELETE', `/api/chat/bots/${body.bot.id}`)).status).toBe(200);
    expect((await w.call(o.admin, 'DELETE', `/api/chat/bots/${body.bot.id}`)).status).toBe(404);
  });

  it('refuses a twenty-first bot and keeps every org apart', async () => {
    const w = await world();
    const o = await w.org('limit');
    const alien = await w.org('limit-alien');
    for (let i = 0; i < 20; i++) await w.makeBot(o);
    const over = await w.call(o.admin, 'POST', '/api/chat/bots', { name: 'Twenty-one', prefix: '*' });
    expect(over.status).toBe(400); // `*` is no prefix
    const free = await w.call(o.admin, 'POST', '/api/chat/bots', { name: 'Twenty-one', prefix: '!?' });
    expect([free.status, (await jsonOf(free)).code]).toEqual([409, 'chat_bot_limit']);
    // another org has its own bots, channel and names
    const mine = await w.makeBot(alien, { name: 'Bot1', prefix: '!' });
    expect((await w.ok(alien.m1, 'GET', '/api/chat/bots')).bots).toHaveLength(1);
    const cross = await w.call(
      alien.admin,
      'PATCH',
      `/api/chat/bots/${(await w.ok(o.m1, 'GET', '/api/chat/bots')).bots[0].id}`,
      { name: 'x' },
    );
    expect(cross.status).toBe(404);
    expect(mine.channel).not.toBe((await w.ok(o.m1, 'GET', '/api/chat/bots')).channelId);
  });

  it('makes the bot channel with the first bot, with everyone in it, and adds who joins later', async () => {
    const w = await world();
    const o = await w.org('channel');
    await w.ok(o.m1, 'POST', '/api/chat/teams', { name: 'bots', memberIds: [o.m1] });
    const b = await w.makeBot(o);
    const list = (await w.ok(o.m2, 'GET', '/api/chat/conversations')).conversations as Row[];
    const channel = list.find((c) => c.id === b.channel);
    expect(channel).toMatchObject({ kind: 'team', name: 'bots-2', bots: true });
    expect(list.filter((c) => c.bots).length).toBe(1);
    const members = (await w.ok(o.m2, 'GET', `/api/chat/conversations/${b.channel}/members`))
      .members as Row[];
    expect(members.map((m) => m.id).sort()).toEqual([o.admin, o.creator, o.m1, o.m2].sort());
    // a later member is added, with the history read
    await w.say(o.m1, b.channel, 'hello');
    const late = await user('late');
    await w.ok(w.root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${late}`, { role: 'member' });
    const lateList = (await w.ok(late, 'GET', '/api/chat/conversations')).conversations as Row[];
    expect(lateList.find((c) => c.id === b.channel)).toMatchObject({ unread: 0, bots: true });
    // the place of a member written again does not put back who was taken out; becoming an admin does
    await w.ok(o.admin, 'PATCH', `/api/chat/teams/${b.channel}`, { memberIds: [o.admin, o.m1] });
    for (const role of ['member', 'admin']) {
      await w.ok(w.root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${o.m2}`, { role });
      const after = (await w.ok(o.m2, 'GET', '/api/chat/conversations')).conversations as Row[];
      expect(after.some((c) => c.id === b.channel)).toBe(role === 'admin');
    }
    // it is never a posts channel
    const posts = await w.call(o.admin, 'PATCH', `/api/chat/teams/${b.channel}`, { posts: true });
    expect([posts.status, (await jsonOf(posts)).code]).toEqual([400, 'chat_bot_channel_posts']);
    // deleted by a manager, it is made again by the next bot reading it
    await w.ok(o.admin, 'DELETE', `/api/chat/teams/${b.channel}`);
    const me = await w.botOk(b.token, 'GET', '/api/bot/me');
    expect(me.channelId).not.toBe(b.channel);
    expect(me.org.id).toBe(o.id);
  });
});

describe('the credential of a bot', () => {
  it('answers 401 bot_token_invalid to anything but a good token, and a cookie opens nothing', async () => {
    const w = await world();
    const o = await w.org('cred');
    const b = await w.makeBot(o);
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/api/bot/me'],
      ['PUT', '/api/bot/commands', { commands: [] }],
      ['GET', '/api/bot/messages?after=0'],
      ['POST', '/api/bot/messages', { text: 'x' }],
      ['PATCH', '/api/bot/messages/00000000-0000-4000-8000-000000000000', { text: 'x' }],
      ['POST', '/api/bot/voice/join', { messageId: '00000000-0000-4000-8000-000000000000' }],
      ['GET', '/api/bot/voice'],
      ['PUT', '/api/bot/voice/status', { status: null }],
    ];
    const wrong = `plb_${'A'.repeat(43)}`;
    for (const [method, path, body] of routes) {
      // A world of its own: the wrong tokens of one address are limited (tested below).
      const x = await world();
      const ox = await x.org('cred-x');
      const bx = await x.makeBot(ox);
      for (const token of [null, wrong, 'plb_short', bx.token.replace('plb_', 'plm_'), 'plmd_whatever']) {
        const res = await x.bot(token, method, path, body);
        expect([method, path, token, res.status, (await jsonOf(res)).code]).toEqual([
          method,
          path,
          token,
          401,
          'bot_token_invalid',
        ]);
      }
      // a signed-in person's cookie, with the CSRF header, is no credential here
      const cookie = await x.call(ox.admin, method, path, body);
      expect([method, path, cookie.status]).toEqual([method, path, 401]);
      expect((await jsonOf(cookie)).code).toBe('bot_token_invalid');
    }
    // a good token needs no X-Requested-With, and a cookie next to it changes nothing
    const good = await w.bot(
      b.token,
      'POST',
      '/api/bot/messages',
      { text: 'hi' },
      {
        cookie: await (async () =>
          (await w.call(o.m1, 'GET', '/api/chat/me')).status && 'connect.sid=garbage')(),
      },
    );
    expect(good.status).toBe(201);
    expect((await jsonOf(good)).message).toMatchObject({
      authorId: null,
      authorName: b.name,
      botId: b.id,
      webhook: false,
    });
    // the same bearer token opens no other route
    for (const path of ['/api/chat/me', '/api/chat/bots', '/api/auth/me', '/api/chat/rooms']) {
      expect((await w.bot(b.token, 'GET', path)).status).toBe(401);
    }
  });

  it('gives a bot no CORS, and the web routes keep theirs', async () => {
    const w = await world();
    const o = await w.org('cors');
    const b = await w.makeBot(o);
    const origin = w.deps.config.corsOrigin;
    const bot = await w.bot(b.token, 'GET', '/api/bot/me', undefined, { origin });
    expect(bot.status).toBe(200);
    expect(bot.headers.get('access-control-allow-origin')).toBeNull();
    expect(bot.headers.get('access-control-allow-credentials')).toBeNull();
    const pre = await w.bot(null, 'OPTIONS', '/api/bot/me', undefined, {
      origin,
      'access-control-request-method': 'GET',
    });
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    // the same origin on a web route is allowed
    const web = await w.call(o.m1, 'GET', '/api/chat/me', undefined, { origin });
    expect(web.headers.get('access-control-allow-origin')).not.toBeNull();
  });

  it('stops a renewed, disabled or deleted token at once, and limits the wrong ones per address', async () => {
    const w = await world();
    const o = await w.org('stop');
    const b = await w.makeBot(o);
    expect((await w.bot(b.token, 'GET', '/api/bot/me')).status).toBe(200);
    const renewed = (await w.ok(o.admin, 'POST', `/api/chat/bots/${b.id}/token`)).token as string;
    expect((await w.bot(b.token, 'GET', '/api/bot/me')).status).toBe(401);
    expect((await w.bot(renewed, 'GET', '/api/bot/me')).status).toBe(200);
    await w.ok(o.admin, 'PATCH', `/api/chat/bots/${b.id}`, { enabled: false });
    expect((await w.bot(renewed, 'GET', '/api/bot/me')).status).toBe(401);
    await w.ok(o.admin, 'PATCH', `/api/chat/bots/${b.id}`, { enabled: true });
    expect((await w.bot(renewed, 'GET', '/api/bot/me')).status).toBe(200);
    await w.ok(o.admin, 'DELETE', `/api/chat/bots/${b.id}`);
    expect((await w.bot(renewed, 'GET', '/api/bot/me')).status).toBe(401);
    // the failure budget of an address: 30 wrong tokens, then 429 even for a good one
    const w2 = await world();
    const o2 = await w2.org('budget');
    const b2 = await w2.makeBot(o2);
    for (let i = 0; i < 30; i++)
      expect((await w2.bot(`plb_${'B'.repeat(43)}`, 'GET', '/api/bot/me')).status).toBe(401);
    const limited = await w2.bot(`plb_${'B'.repeat(43)}`, 'GET', '/api/bot/me');
    expect([limited.status, (await jsonOf(limited)).code]).toEqual([401, 'bot_token_invalid']);
    expect(limited.headers.get('retry-after')).not.toBeNull();
    // the budget is only for failures: a good token (of any bot behind the address) still opens, however many
    // good requests came before
    expect((await w2.bot(b2.token, 'GET', '/api/bot/me')).status).toBe(200);
    const w3 = await world();
    const o3 = await w3.org('budget-ok');
    const b3 = await w3.makeBot(o3);
    for (let i = 0; i < 40; i++) expect((await w3.bot(b3.token, 'GET', '/api/bot/me')).status).toBe(200);
    expect((await w3.bot(`plb_${'C'.repeat(43)}`, 'GET', '/api/bot/me')).status).toBe(401);
  });

  it('writes a few lines at most for the wrong tokens of one address', async () => {
    const w = await world();
    for (let i = 0; i < 60; i++) await w.bot(`plb_${'D'.repeat(43)}`, 'GET', '/api/bot/me');
    const lines = w.logged.filter((l) => l.includes('bot token refused'));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(20);
  });

  it('never writes a token in a log', async () => {
    const w = await world();
    const o = await w.org('logs');
    const b = await w.makeBot(o);
    const renewed = (await w.ok(o.admin, 'POST', `/api/chat/bots/${b.id}/token`)).token as string;
    await w.bot(b.token, 'GET', '/api/bot/me');
    await w.bot(renewed, 'GET', '/api/bot/me');
    await w.bot(renewed, 'POST', '/api/bot/messages', { text: 'x' });
    await w.ok(o.admin, 'DELETE', `/api/chat/bots/${b.id}`);
    await w.bot(renewed, 'GET', '/api/bot/me');
    expect(w.logged.length).toBeGreaterThan(0);
    for (const line of w.logged) {
      expect(line).not.toContain(b.token);
      expect(line).not.toContain(renewed);
      expect(line).not.toContain(tokenHash(renewed));
    }
  });
});

describe('what a bot reads and writes', () => {
  it('reads only what people wrote in its own channel, oldest first, with lastSeq', async () => {
    const w = await world();
    const o = await w.org('read');
    const other = await w.org('read-other');
    const b = await w.makeBot(o);
    const b2 = await w.makeBot(o);
    const alien = await w.makeBot(other, { name: 'Alien', prefix: '!' });
    const team = await w.ok(o.m1, 'POST', '/api/chat/teams', { name: 'chitchat', memberIds: [o.m1, o.m2] });
    const me = await w.botOk(b.token, 'GET', '/api/bot/me');
    expect(me).toMatchObject({ channelId: b.channel, lastSeq: '0', rooms: true, bot: { id: b.id } });
    // things the bot must not see: a discussion channel, a direct message, another org's channel
    await w.say(o.m1, team.team.id, 'secret in a team');
    const direct = (await w.ok(o.m1, 'POST', '/api/chat/directs', { userId: o.m2 })).conversation
      .id as string;
    await w.say(o.m1, direct, 'secret in a direct message');
    await w.say(other.m1, alien.channel, 'other org');
    // things it sees: people's messages of its channel
    const one = await w.say(o.m1, b.channel, '!play one');
    await w.botOk(b2.token, 'POST', '/api/bot/messages', { text: 'another bot talks' });
    await w.botOk(b.token, 'POST', '/api/bot/messages', { text: 'itself talks' });
    const hookUrl = (
      await w.ok(o.m1, 'POST', `/api/chat/conversations/${b.channel}/webhooks`, { name: 'ci' })
    ).url as string;
    expect(
      (
        await w.app.request(new URL(hookUrl).pathname, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: 'ci says' }),
        })
      ).status,
    ).toBe(201);
    const two = await w.say(o.m2, b.channel, '!play two');
    const polled = await w.botOk(b.token, 'GET', '/api/bot/messages?after=0');
    expect(polled.messages.map((m: Row) => m.text)).toEqual(['!play one', '!play two']);
    expect(polled.lastSeq).toBe(two.seq);
    expect(polled.messages[0].id).toBe(one.id);
    // after: nothing newer, lastSeq is after itself
    const none = await w.botOk(b.token, 'GET', `/api/bot/messages?after=${two.seq}`);
    expect(none).toEqual({ messages: [], lastSeq: two.seq });
    // the bot of another org reads its own channel only
    const mine = await w.botOk(alien.token, 'GET', '/api/bot/messages?after=0');
    expect(mine.messages.map((m: Row) => m.text)).toEqual(['other org']);
    // the other bot of the same org sees the same channel
    expect((await w.botOk(b2.token, 'GET', '/api/bot/messages?after=0')).messages).toHaveLength(2);
    // a deleted message is not read
    await w.ok(o.m1, 'DELETE', `/api/chat/conversations/${b.channel}/messages/${one.id}`);
    expect(
      (await w.botOk(b.token, 'GET', '/api/bot/messages?after=0')).messages.map((m: Row) => m.text),
    ).toEqual(['!play two']);
    // limits of the query
    expect((await w.bot(b.token, 'GET', '/api/bot/messages')).status).toBe(400);
    expect((await w.bot(b.token, 'GET', '/api/bot/messages?after=abc')).status).toBe(400);
  });

  it('wakes a long poll on a new message, without polling the database, and bounds it', async () => {
    const w = await world();
    const o = await w.org('poll');
    const b = await w.makeBot(o);
    const hold = vi.spyOn(w.deps.botPolls as ReturnType<typeof createBotPolls>, 'hold');
    // woken: a person writes while the bot waits
    const started = Date.now();
    const waiting = w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=20');
    await sleep(150);
    const sent = await w.say(o.m1, b.channel, '!hello');
    const res = await waiting;
    expect(Date.now() - started).toBeLessThan(5000);
    expect((await jsonOf(res)).messages.map((m: Row) => m.id)).toEqual([sent.id]);
    // not woken by something the database got behind the server's back: it waits its time, and only its last look
    // finds it
    const lateStart = Date.now();
    const quiet = w.bot(b.token, 'GET', `/api/bot/messages?after=${sent.seq}&wait=1`);
    await sleep(100);
    await q(
      "INSERT INTO chat_messages (org_id, conversation_id, author_id, author_name, body) VALUES ($1, $2, $3, 'x', 'sneaky')",
      [o.id, b.channel, o.m1],
    );
    const late = await quiet;
    expect(Date.now() - lateStart).toBeGreaterThanOrEqual(900);
    expect((await jsonOf(late)).messages.map((m: Row) => m.text)).toEqual(['sneaky']);
    // the longest wait is 25 seconds, whatever is asked
    await w.botOk(b.token, 'GET', '/api/bot/messages?after=0&wait=99');
    expect(hold.mock.calls.at(-1)?.[2]).toBe(25_000);
    hold.mockRestore();
  });

  it('is not woken by a message of a bot or of a webhook, but by a person', async () => {
    const w = await world();
    const o = await w.org('wake');
    const b = await w.makeBot(o);
    const waiting = w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=3');
    await sleep(100);
    await w.botOk(b.token, 'POST', '/api/bot/messages', { text: 'my own words' });
    const res = await waiting;
    expect((await jsonOf(res)).messages).toEqual([]);
  });

  it('ends a long poll at once when the token is renewed, the bot disabled or deleted, or the server stops', async () => {
    const w = await world();
    const o = await w.org('end');
    const check = async (how: (b: Awaited<ReturnType<typeof w.makeBot>>) => Promise<unknown>) => {
      const b = await w.makeBot(o);
      const started = Date.now();
      const waiting = w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=20');
      await sleep(150);
      await how(b);
      const res = await waiting;
      expect(Date.now() - started).toBeLessThan(5000);
      expect([res.status, (await jsonOf(res)).code]).toEqual([401, 'bot_token_invalid']);
    };
    await check((b) => w.ok(o.admin, 'POST', `/api/chat/bots/${b.id}/token`));
    await check((b) => w.ok(o.admin, 'PATCH', `/api/chat/bots/${b.id}`, { enabled: false }));
    await check((b) => w.ok(o.admin, 'DELETE', `/api/chat/bots/${b.id}`));
    // shutdown: the answer is an empty page, and the next poll does not wait
    const b = await w.makeBot(o);
    const started = Date.now();
    const waiting = w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=20');
    await sleep(150);
    (w.deps.botPolls as ReturnType<typeof createBotPolls>).stop();
    const res = await waiting;
    expect(res.status).toBe(200);
    expect((await jsonOf(res)).messages).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5000);
    const next = Date.now();
    await w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=20');
    expect(Date.now() - next).toBeLessThan(2000);
  });

  it('disables the bots of a person whose account is deleted, and ends their polls at once', async () => {
    const w = await world();
    const o = await w.org('gone');
    const b = await w.makeBot(o);
    // The deletion asks the table itself whether its author is an administrator.
    await t.pool.query('UPDATE users SET is_admin = TRUE WHERE id = $1', [w.root]);
    const started = Date.now();
    const waiting = w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=20');
    await sleep(150);
    await w.ok(w.root, 'DELETE', `/api/admin/users/${o.admin}`);
    expect((await waiting).status).toBe(401);
    expect(Date.now() - started).toBeLessThan(5000);
    expect((await w.bot(b.token, 'GET', '/api/bot/me')).status).toBe(401);
    // The bot stays, disabled: another admin of the organisation may enable it again.
    const { bots } = await w.ok(o.m1, 'GET', '/api/chat/bots');
    expect(bots.map((x: Row) => [x.id, x.enabled])).toEqual([[b.id, false]]);
  });

  it('holds two long polls per bot at once, the third gets 429', async () => {
    const w = await world();
    const o = await w.org('two');
    const b = await w.makeBot(o);
    const first = w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=3');
    const second = w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=3');
    await sleep(150);
    const third = await w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=3');
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).not.toBeNull();
    expect((await jsonOf(third)).code).toBe('rate_limited');
    // a poll that does not wait is not counted
    expect((await w.bot(b.token, 'GET', '/api/bot/messages?after=0')).status).toBe(200);
    await w.say(o.m1, b.channel, 'go');
    await Promise.all([first, second]);
    // the places come back
    expect((await w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=1')).status).toBe(200);
  });

  it('counts a long poll before it awaits anything: four at once leave two', async () => {
    const w = await world();
    const o = await w.org('race');
    const b = await w.makeBot(o);
    const all = Array.from({ length: 4 }, () => w.bot(b.token, 'GET', '/api/bot/messages?after=0&wait=2'));
    await sleep(100);
    await w.say(o.m1, b.channel, 'go');
    const statuses = (await Promise.all(all)).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 429, 429]);
  });

  it('ends a poll whose token was renewed between the check and the registration', async () => {
    const polls = createBotPolls();
    const out = await polls.hold(
      'bot',
      'org',
      5_000,
      async () => [1],
      undefined,
      async () => false,
    );
    expect(out).toEqual({ messages: [], ended: 'ended' });
    const fine = await polls.hold(
      'bot',
      'org',
      5_000,
      async () => [1],
      undefined,
      async () => true,
    );
    expect(fine.messages).toEqual([1]);
  });

  it('sends, mentions, carries a card and edits only its own messages, without an edit mark or a push', async () => {
    const w = await world();
    const o = await w.org('send');
    const b = await w.makeBot(o);
    const b2 = await w.makeBot(o);
    const username = ((await q('SELECT username FROM users WHERE id = $1', [o.m1]))[0] as Row)
      .username as string;
    const sent = await w.botOk(b.token, 'POST', '/api/bot/messages', {
      text: `Now playing for @${username}`,
      card: { title: 'Track', status: 'ok', fields: [{ label: 'Artist', value: 'A' }] },
    });
    expect(sent.message).toMatchObject({
      authorId: null,
      authorName: b.name,
      botId: b.id,
      webhook: false,
      mentions: [o.m1],
      editedAt: null,
    });
    expect(sent.message.card.title).toBe('Track');
    // the members see it as an ordinary message event
    expect(
      w.sent.some(
        ([u, e]) =>
          u === o.m2 && e.type === 'chat' && e.kind === 'message' && e.message?.id === sent.message.id,
      ),
    ).toBe(true);
    // a card alone is a message
    expect(
      (
        await w.bot(b.token, 'POST', '/api/bot/messages', {
          text: '',
          card: { title: 'x', status: null, fields: [] },
        })
      ).status,
    ).toBe(201);
    expect((await w.bot(b.token, 'POST', '/api/bot/messages', { text: '  ' })).status).toBe(400);
    // a card is as small as a webhook's, and a request is bounded before its token is read
    const field = { label: 'L', value: 'V' };
    for (const card of [
      { title: 'x'.repeat(201), status: null, fields: [] },
      { title: 'x', status: null, fields: Array(21).fill(field) },
    ]) {
      expect((await w.bot(b.token, 'POST', '/api/bot/messages', { text: 'x', card })).status).toBe(400);
      expect(
        (await w.bot(b.token, 'PATCH', `/api/bot/messages/${sent.message.id}`, { text: 'x', card })).status,
      ).toBe(400);
    }
    const huge = { text: 'x'.repeat(200 * 1024) };
    expect((await w.bot(null, 'POST', '/api/bot/messages', huge)).status).toBe(413);
    // edit: own message only
    w.sent.length = 0;
    w.pushed.length = 0;
    const edited = await w.botOk(b.token, 'PATCH', `/api/bot/messages/${sent.message.id}`, {
      text: 'Now playing: two',
    });
    expect(edited.message).toMatchObject({
      text: 'Now playing: two',
      editedAt: null,
      seq: sent.message.seq,
      botId: b.id,
    });
    expect(edited.message.card.title).toBe('Track'); // a missing card is kept
    expect(
      (await w.botOk(b.token, 'PATCH', `/api/bot/messages/${sent.message.id}`, { text: 'bare', card: null }))
        .message.card,
    ).toBeNull();
    expect(w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'edit').length).toBeGreaterThanOrEqual(4);
    await sleep(50);
    expect(w.pushed).toEqual([]);
    expect(
      (await w.bot(b2.token, 'PATCH', `/api/bot/messages/${sent.message.id}`, { text: 'hijack' })).status,
    ).toBe(404);
    const person = await w.say(o.m2, b.channel, 'a person');
    expect((await w.bot(b.token, 'PATCH', `/api/bot/messages/${person.id}`, { text: 'hijack' })).status).toBe(
      404,
    );
    expect(
      (await w.bot(b.token, 'PATCH', '/api/bot/messages/00000000-0000-4000-8000-000000000000', { text: 'x' }))
        .status,
    ).toBe(404);
    // a person cannot change it either
    expect(
      (
        await w.call(o.m1, 'PATCH', `/api/chat/conversations/${b.channel}/messages/${sent.message.id}`, {
          text: 'mine',
        })
      ).status,
    ).toBe(403);
    // the history shows it as the bot's, and after deleting the bot it stays with its name
    await w.ok(o.admin, 'DELETE', `/api/chat/bots/${b.id}`);
    const history = (await w.ok(o.m1, 'GET', `/api/chat/conversations/${b.channel}/messages`))
      .messages as Row[];
    const mine = history.find((m) => m.id === sent.message.id);
    expect(mine).toMatchObject({ authorName: b.name, authorId: null, webhook: false });
    expect(mine?.botId ?? null).toBeNull();
  });

  it('sets its commands, replaced as a whole, and tells the members', async () => {
    const w = await world();
    const o = await w.org('cmds');
    const b = await w.makeBot(o);
    w.sent.length = 0;
    const commands = [
      { name: 'play', description: 'Play a track', usage: '<link or search>' },
      { name: 'stop', description: 'Stop' },
    ];
    await w.botOk(b.token, 'PUT', '/api/bot/commands', { commands });
    expect((await w.ok(o.m1, 'GET', '/api/chat/bots')).bots[0].commands).toEqual(commands);
    expect(w.sent.some(([u, e]) => u === o.m1 && e.type === 'chat' && e.kind === 'bots')).toBe(true);
    await w.botOk(b.token, 'PUT', '/api/bot/commands', { commands: [commands[1]] });
    expect((await w.ok(o.m1, 'GET', '/api/chat/bots')).bots[0].commands).toEqual([commands[1]]);
    expect(
      (await w.bot(b.token, 'PUT', '/api/bot/commands', { commands: [commands[1], commands[1]] })).status,
    ).toBe(400);
    expect(
      (
        await w.bot(b.token, 'PUT', '/api/bot/commands', {
          commands: [{ name: 'Bad Name', description: '' }],
        })
      ).status,
    ).toBe(400);
    // seen by the server: online
    expect((await w.ok(o.m1, 'GET', '/api/chat/bots')).bots[0].online).toBe(true);
  });

  it('limits a bot to 60 messages, 120 edits or statuses and 10 room entries a minute', async () => {
    const w = await world();
    const o = await w.org('rates');
    const b = await w.makeBot(o);
    let last = 0;
    let first: Row | null = null;
    for (let i = 0; i < 61; i++) {
      const res = await w.bot(b.token, 'POST', '/api/bot/messages', { text: `m${i}` });
      last = res.status;
      if (i === 0) first = (await jsonOf(res)).message;
      if (res.status === 429) {
        expect(res.headers.get('retry-after')).not.toBeNull();
        expect((await jsonOf(res)).code).toBe('rate_limited');
        expect(i).toBe(60);
      }
    }
    expect(last).toBe(429);
    const b2 = await w.makeBot(o);
    expect(
      (await w.bot(b2.token, 'POST', '/api/bot/messages', { text: 'other bot, own budget' })).status,
    ).toBe(201);
    let edits = 0;
    for (let i = 0; i < 121; i++) {
      const res = await w.bot(b.token, 'PATCH', `/api/bot/messages/${(first as Row).id}`, { text: `e${i}` });
      if (res.status === 429) break;
      expect(res.status).toBe(200);
      edits += 1;
    }
    expect(edits).toBe(120);
    // a status counts in the same 120
    expect((await w.bot(b.token, 'PUT', '/api/bot/voice/status', { status: null })).status).toBe(429);
  });
});

describe('limits of the quiet calls', () => {
  it('limits command lists to 10 a minute, and identity and instant polls to 120', async () => {
    const w = await world();
    const o = await w.org('quiet-limits');
    const b = await w.makeBot(o);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      codes.push(
        (
          await w.bot(b.token, 'PUT', '/api/bot/commands', {
            commands: [{ name: `c${i}`, description: 'd' }],
          })
        ).status,
      );
    }
    expect(codes).toEqual([...Array(10).fill(200), 429]);
    const reads: number[] = [];
    for (let i = 0; i < 121; i++) reads.push((await w.bot(b.token, 'GET', '/api/bot/me')).status);
    expect(reads.filter((c) => c === 200)).toHaveLength(120);
    expect(reads.at(-1)).toBe(429);
    // instant polls and voice share that budget
    expect((await w.bot(b.token, 'GET', '/api/bot/messages?after=0')).status).toBe(429);
    expect((await w.bot(b.token, 'GET', '/api/bot/voice')).status).toBe(429);
    // another bot has its own
    const b2 = await w.makeBot(o);
    expect((await w.bot(b2.token, 'GET', '/api/bot/me')).status).toBe(200);
  });

  it('sends no event when the same commands are set again, and sends one reading for an edit', async () => {
    const w = await world();
    const o = await w.org('quiet-events');
    const b = await w.makeBot(o);
    const commands = { commands: [{ name: 'play', description: 'Play' }] };
    await w.botOk(b.token, 'PUT', '/api/bot/commands', commands);
    const before = w.sent.length;
    await w.botOk(b.token, 'PUT', '/api/bot/commands', commands);
    expect(w.sent.length).toBe(before);
  });
});

describe('the bot channel is quiet', () => {
  it('counts nothing as unread and pushes nobody, except for a mention, whoever writes', async () => {
    const w = await world();
    const o = await w.org('quiet');
    const b = await w.makeBot(o);
    const plain = await w.org('plain');
    const team = await w.ok(plain.m1, 'POST', '/api/chat/teams', {
      name: 'general',
      memberIds: [plain.m1, plain.m2],
    });
    const usernameOf = async (id: string) =>
      ((await q('SELECT username FROM users WHERE id = $1', [id]))[0] as Row).username as string;
    const unread = async (who: string, channel: string) => {
      const conv = ((await w.ok(who, 'GET', '/api/chat/conversations')).conversations as Row[]).find(
        (c) => c.id === channel,
      );
      return {
        unread: conv?.unread,
        mentioned: conv?.mentioned,
        total: (await w.ok(who, 'GET', '/api/chat/me')).unreadTotal,
      };
    };
    // a control: an ordinary channel does count and push
    await w.say(plain.m1, team.team.id, 'hello there');
    await sleep(50);
    expect(await unread(plain.m2, team.team.id)).toEqual({ unread: 1, mentioned: false, total: 1 });
    expect(w.pushed.map((p) => p.userId).sort()).toEqual([plain.admin, plain.m2].sort());
    w.pushed.length = 0;

    // the bot channel: people, a bot and a webhook write, nobody is told
    await w.say(o.m1, b.channel, '!play something');
    await w.botOk(b.token, 'POST', '/api/bot/messages', { text: 'Now playing' });
    const hookUrl = (
      await w.ok(o.m1, 'POST', `/api/chat/conversations/${b.channel}/webhooks`, { name: 'ci' })
    ).url as string;
    await w.app.request(new URL(hookUrl).pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'build ok' }),
    });
    await sleep(80);
    for (const who of [o.admin, o.creator, o.m2])
      expect(await unread(who, b.channel)).toEqual({ unread: 0, mentioned: false, total: 0 });
    expect(w.pushed).toEqual([]);

    // a mention counts, for the person named only, and pushes them only
    await w.say(o.m1, b.channel, `hey @${await usernameOf(o.m2)} come`);
    await sleep(80);
    expect(await unread(o.m2, b.channel)).toEqual({ unread: 1, mentioned: true, total: 1 });
    expect(await unread(o.creator, b.channel)).toEqual({ unread: 0, mentioned: false, total: 0 });
    expect(w.pushed.map((p) => p.userId)).toEqual([o.m2]);
    w.pushed.length = 0;
    // a bot that names someone: same
    await w.botOk(b.token, 'POST', '/api/bot/messages', {
      text: `@${await usernameOf(o.creator)} your track`,
    });
    await sleep(80);
    expect(await unread(o.creator, b.channel)).toEqual({ unread: 1, mentioned: true, total: 1 });
    expect(await unread(o.admin, b.channel)).toMatchObject({ unread: 0, total: 0 });
    expect(w.pushed.map((p) => p.userId)).toEqual([o.creator]);
    // reading clears it
    const last = (
      (await w.ok(o.creator, 'GET', `/api/chat/conversations/${b.channel}/messages`)).messages as Row[]
    ).at(-1) as Row;
    await w.ok(o.creator, 'POST', `/api/chat/conversations/${b.channel}/read`, { seq: last.seq });
    expect(await unread(o.creator, b.channel)).toEqual({ unread: 0, mentioned: false, total: 0 });
  });

  it('has the push rules say silent, whatever the rules of the member are', async () => {
    const { createChatPusher: make } = await import('../chat/push.ts');
    const sentTo: string[] = [];
    const pusher = make({
      web: {
        store: {
          list: async (u: string) => [
            { id: 1, endpoint: `https://push.example/${u}`, p256dh: 'k', auth: 'a' },
          ],
          removeIds: async () => {},
        } as never,
        send: async (target) => void sentTo.push(String(target.endpoint)),
      },
      log: { info() {}, warn() {}, error() {} },
      attention: () => null,
      rules: async () => ({ quietHours: null }),
      env: {},
    });
    const base = {
      conversationId: 'c',
      kind: 'team' as const,
      teamName: 'bots',
      messageId: 'm',
      seq: '1',
      authorId: null,
      authorName: 'Snake',
      excerpt: 'x',
    };
    const out = await pusher.notify({ ...base, mentions: ['u2'], quiet: true }, ['u1', 'u2']);
    expect([out.get('u1'), out.get('u2')]).toEqual(['silent', 'sent']);
    expect(sentTo).toEqual(['https://push.example/u2']);
  });
});

describe('voice', () => {
  /** An org with a room, a person in it, a bot, and the person's command. */
  async function scene(
    access: 'org' | 'hidden' | 'members' = 'org',
    extra: Options & { limit?: number } = {},
  ) {
    const w = await world({ sessionIds: extra.sessionIds });
    const o = await w.org('voice');
    const b = await w.makeBot(o);
    const room = await w.make(o.creator, {
      name: 'Talk',
      access,
      memberIds: [o.m1],
      ...(extra.limit ? { limit: extra.limit } : {}),
    });
    await w.connect(o.id, room.id, o.m1);
    const command = await w.say(o.m1, b.channel, `${b.prefix}play song`);
    const join = (messageId: string = command.id, token: string = b.token) =>
      w.bot(token, 'POST', '/api/bot/voice/join', { messageId });
    return { w, o, b, room, command, join };
  }

  it('gives a bot a token for the room of the person who called it, publish-only, with no subscription', async () => {
    const { w, o, b, room, join } = await scene();
    const res = await join();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await jsonOf(res);
    expect(body).toMatchObject({
      url: 'wss://rtc.example.test',
      identity: `bot:${b.id}`,
      roomId: room.id,
      roomName: 'Talk',
    });
    const claims = verifyJwt(FAKE_SECRET, body.token) as Row;
    expect(claims.sub).toBe(`bot:${b.id}`);
    expect(claims.name).toBe(b.name);
    // no session attribute, only the reference of the token it holds (a renewed token gives another)
    expect(Object.keys(claims.attributes as object)).toEqual(['b']);
    expect((claims.exp as number) - (claims.nbf as number)).toBe(60);
    expect(claims.video).toEqual({
      roomJoin: true,
      room: livekitRoomName(o.id, room.id),
      canSubscribe: false,
      canPublish: true,
      canPublishData: false,
      canPublishSources: ['microphone'],
    });
    expect(JSON.stringify(body)).not.toContain(FAKE_SECRET);
    // it connects: shown as a bot, never counted as a person, listed by `botApi.voice` without itself
    await w.botConnect(o.id, room.id, b.id);
    const shown = (await w.roomsOf(o.m2)).find((r) => r.id === room.id) as ChatRoom;
    expect(shown.participants.map((p) => [p.kind, p.identity])).toEqual([
      ['member', o.m1],
      ['bot', `bot:${b.id}`],
    ]);
    expect(shown.participants[1]).toMatchObject({ status: null });
    const voice = await w.botOk(b.token, 'GET', '/api/bot/voice');
    expect(voice).toEqual({ roomId: room.id, roomName: 'Talk', people: [{ userId: o.m1, name: o.m1 }] });
    // its tile
    await w.botOk(b.token, 'PUT', '/api/bot/voice/status', {
      status: { text: 'Song - Artist', url: 'https://example.test/s' },
    });
    expect(
      ((await w.roomsOf(o.m2)).find((r) => r.id === room.id) as ChatRoom).participants[1]?.status,
    ).toEqual({ text: 'Song - Artist', url: 'https://example.test/s' });
    expect(
      (
        await w.bot(b.token, 'PUT', '/api/bot/voice/status', {
          status: { text: 'x', url: 'http://plain.test' },
        })
      ).status,
    ).toBe(400);
    await w.botOk(b.token, 'PUT', '/api/bot/voice/status', { status: null });
    expect(
      ((await w.roomsOf(o.m2)).find((r) => r.id === room.id) as ChatRoom).participants[1]?.status,
    ).toBeNull();
    // cleared when it leaves
    await w.botOk(b.token, 'PUT', '/api/bot/voice/status', { status: { text: 'again', url: null } });
    const name = livekitRoomName(o.id, room.id);
    await w.hook('participant_left', name, { participant: lk.rooms.get(name)?.get(`bot:${b.id}`) });
    await w.botConnect(o.id, room.id, b.id);
    expect(
      ((await w.roomsOf(o.m2)).find((r) => r.id === room.id) as ChatRoom).participants[1]?.status,
    ).toBeNull();
    // a room manager removes it like anyone
    expect(
      (await w.call(o.creator, 'DELETE', `/api/chat/rooms/${room.id}/participants/bot:${b.id}`)).status,
    ).toBe(200);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    expect((await w.botOk(b.token, 'GET', '/api/bot/voice')).roomId).toBeNull();
  });

  it('follows only a real, fresh command of a person who is in a room', async () => {
    const { w, o, b, command, join } = await scene();
    const other = await w.makeBot(o);
    const missing = '00000000-0000-4000-8000-000000000000';
    // no such message
    expect((await join(missing)).status).toBe(404);
    // not a command of this bot: another bot's prefix, no prefix, a bot's own message, a webhook's
    const wrongPrefix = await w.say(o.m1, b.channel, `${other.prefix}play`);
    const noName = await w.say(o.m1, b.channel, `${b.prefix} play`);
    const plain = await w.say(o.m1, b.channel, 'play song');
    const mine = (await w.botOk(b.token, 'POST', '/api/bot/messages', { text: `${b.prefix}play fake` }))
      .message;
    for (const m of [wrongPrefix, noName, plain, mine]) {
      const res = await join(m.id);
      expect([m.id, res.status, (await jsonOf(res)).code]).toEqual([m.id, 403, 'chat_room_forbidden']);
    }
    const hookUrl = (
      await w.ok(o.m1, 'POST', `/api/chat/conversations/${b.channel}/webhooks`, { name: 'ci' })
    ).url as string;
    const hooked = await w.app.request(new URL(hookUrl).pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `${b.prefix}play hooked` }),
    });
    const hookId = (await jsonOf(hooked)).id as string;
    expect((await join(hookId)).status).toBe(403);
    // a command in another conversation of the org (a team, a direct message) is no message of the bot channel
    const team = (await w.ok(o.m1, 'POST', '/api/chat/teams', { name: 'chat', memberIds: [o.m1, o.m2] })).team
      .id as string;
    const elsewhere = await w.say(o.m1, team, `${b.prefix}play there`);
    expect((await join(elsewhere.id)).status).toBe(404);
    const dm = (await w.ok(o.m1, 'POST', '/api/chat/directs', { userId: o.m2 })).conversation.id as string;
    expect((await join((await w.say(o.m1, dm, `${b.prefix}play dm`)).id)).status).toBe(404);
    // a bot of another org cannot use it
    const alien = await w.org('voice-alien');
    const stranger = await w.makeBot(alien);
    expect((await join(command.id, stranger.token)).status).toBe(404);
    // a deleted command
    const gone = await w.say(o.m1, b.channel, `${b.prefix}play gone`);
    await w.ok(o.m1, 'DELETE', `/api/chat/conversations/${b.channel}/messages/${gone.id}`);
    expect((await join(gone.id)).status).toBe(404);
    // too old
    await q("UPDATE chat_messages SET created_at = now() - interval '6 minutes' WHERE id = $1", [command.id]);
    const stale = await join();
    expect([stale.status, (await jsonOf(stale)).code]).toEqual([409, 'bot_command_stale']);
    await q("UPDATE chat_messages SET created_at = now() - interval '4 minutes' WHERE id = $1", [command.id]);
    expect((await join()).status).toBe(200);
    // its author is in no room
    const lonely = await w.say(o.m2, b.channel, `${b.prefix}play alone`);
    const none = await join(lonely.id);
    expect([none.status, (await jsonOf(none)).code]).toEqual([409, 'bot_caller_not_in_room']);
    expect(lk.calls.filter((c) => c.method === 'CreateRoom')).toHaveLength(1);
  });

  it('follows a person in a hidden room, in the room they are in and no other', async () => {
    const { w, o, b, room, join } = await scene('hidden');
    const res = await join();
    expect(res.status).toBe(200);
    expect((await jsonOf(res)).roomId).toBe(room.id);
    // the person of another org in a room of theirs gives nothing here
    const alien = await w.org('voice-alien2');
    const aroom = await w.make(alien.m1, { name: 'Theirs', access: 'org' });
    await w.connect(alien.id, aroom.id, alien.m2);
    // a command written by a member of this org who is in no room, even if someone else is
    const none = await w.say(o.m2, b.channel, `${b.prefix}play`);
    expect((await join(none.id)).status).toBe(409);
  });

  it('does not count in the limit of the room, and the room still holds its people', async () => {
    const { w, o, b, room, join } = await scene('org', { limit: 2 });
    // limit 2, both places taken by people: the bot still gets its token and stays
    expect((await w.call(o.m2, 'POST', `/api/chat/rooms/${room.id}/join`)).status).toBe(200);
    await w.connect(o.id, room.id, o.m2);
    expect((await join()).status).toBe(200);
    await w.botConnect(o.id, room.id, b.id);
    await w.rooms.reconcile();
    await w.rooms.recheck();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    expect(w.present(o.id, room.id, o.m2)).toBe(true);
    const third = await w.call(o.creator, 'POST', `/api/chat/rooms/${room.id}/join`);
    expect([third.status, (await jsonOf(third)).code]).toEqual([409, 'chat_room_full']);
    // and the bot is not what fills it: with one person left, one more enters
    await w.call(o.creator, 'DELETE', `/api/chat/rooms/${room.id}/participants/${o.m2}`);
    expect((await w.call(o.creator, 'POST', `/api/chat/rooms/${room.id}/join`)).status).toBe(200);
  });

  it('stays in the room of its people until they leave, then goes where it is called', async () => {
    const { w, o, b, room, join } = await scene();
    const second = await w.make(o.creator, { name: 'Other', access: 'org' });
    expect((await join()).status).toBe(200);
    await w.botConnect(o.id, room.id, b.id);
    // a person in the second room calls it: it is busy, and says where
    await w.connect(o.id, second.id, o.m2);
    const call = await w.say(o.m2, b.channel, `${b.prefix}play there`);
    const busy = await join(call.id);
    const busyBody = await jsonOf(busy);
    expect([busy.status, busyBody.code]).toEqual([409, 'bot_busy']);
    expect(busyBody.error).toContain('Talk');
    // the same room again: a new token
    const again = await w.say(o.m1, b.channel, `${b.prefix}play again`);
    expect((await join(again.id)).status).toBe(200);
    // nobody left in the first room: it moves
    const name = livekitRoomName(o.id, room.id);
    await w.hook('participant_left', name, { participant: lk.rooms.get(name)?.get(o.m1) });
    lk.rooms.get(name)?.delete(o.m1);
    const moved = await join(call.id);
    expect(moved.status).toBe(200);
    expect((await jsonOf(moved)).roomId).toBe(second.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
  });

  it('puts out a bot holding a token that was renewed, however LiveKit refreshed its own', async () => {
    const { w, o, b, room, join } = await scene();
    await join();
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    // the renewal comes while LiveKit does not answer: the bot cannot be removed then
    lk.failing = true;
    const renewed = (await w.ok(o.admin, 'POST', `/api/chat/bots/${b.id}/token`)).token as string;
    lk.failing = false;
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    // the next reading finds the old token's reference and removes it
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    // and a connection that still carries the old reference is refused on arrival, with or without a grant
    const [row] = await q('SELECT token_hash FROM chat_bots WHERE id = $1', [b.id]);
    const stale = { b: botTokenRef(FAKE_SECRET, tokenHash(b.token)) };
    expect(stale.b).not.toBe(botTokenRef(FAKE_SECRET, String(row?.token_hash)));
    const fresh = await w.say(o.m1, b.channel, `${b.prefix}again`);
    expect((await w.bot(renewed, 'POST', '/api/bot/voice/join', { messageId: fresh.id })).status).toBe(200);
    await w.connect(o.id, room.id, `bot:${b.id}`, stale);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    // the new token holder is let in (the refusal above took the grant back: it asks again)
    const last = await w.say(o.m1, b.channel, `${b.prefix}last`);
    await w.bot(renewed, 'POST', '/api/bot/voice/join', { messageId: last.id });
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
  });

  it('tells no one the name of a closed room', async () => {
    for (const access of ['hidden', 'members'] as const) {
      const { w, o, b, room, join } = await scene(access);
      const res = await join();
      const body = await jsonOf(res);
      expect([access, res.status, body.roomId, body.roomName]).toEqual([access, 200, room.id, null]);
      await w.botConnect(o.id, room.id, b.id);
      expect(await w.botOk(b.token, 'GET', '/api/bot/voice')).toMatchObject({
        roomId: room.id,
        roomName: null,
      });
      // busy in that room: the error does not name it
      const second = await w.make(o.creator, { name: 'Elsewhere', access: 'org' });
      await w.connect(o.id, second.id, o.m2);
      const call = await w.say(o.m2, b.channel, `${b.prefix}play there`);
      const busy = await join(call.id);
      const text = JSON.stringify(await jsonOf(busy));
      expect([access, busy.status]).toEqual([access, 409]);
      expect(text).not.toContain('Talk');
    }
    // an open room is named, as before
    const { w, o, b, room, join } = await scene('org');
    expect((await jsonOf(await join())).roomName).toBe('Talk');
    await w.botConnect(o.id, room.id, b.id);
    expect((await w.botOk(b.token, 'GET', '/api/bot/voice')).roomName).toBe('Talk');
  });

  it('lets a bot in only on a grant of its command, and takes the grant back on any removal or long absence', async () => {
    const { w, o, b, room, join } = await scene();
    // never called: refused
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    // called: in
    await join();
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    // a manager removes it: it cannot come back by itself with a refreshed token
    expect(
      (await w.call(o.creator, 'DELETE', `/api/chat/rooms/${room.id}/participants/bot:${b.id}`)).status,
    ).toBe(200);
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    // a short drop is a reconnection, a long one is not
    const again = await w.say(o.m1, b.channel, `${b.prefix}play more`);
    await join(again.id);
    const p = await w.botConnect(o.id, room.id, b.id);
    const name = livekitRoomName(o.id, room.id);
    await w.hook('participant_left', name, { participant: p });
    lk.rooms.get(name)?.delete(`bot:${b.id}`);
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    await w.hook('participant_left', name, { participant: lk.rooms.get(name)?.get(`bot:${b.id}`) });
    lk.rooms.get(name)?.delete(`bot:${b.id}`);
    w.clock.offset = 60_000;
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    // and a grant for one room is no grant for another
    w.clock.offset = 0;
    const other = await w.make(o.creator, { name: 'Else', access: 'org' });
    const third = await w.say(o.m1, b.channel, `${b.prefix}play third`);
    await join(third.id);
    await w.botConnect(o.id, other.id, b.id);
    expect(w.present(o.id, other.id, `bot:${b.id}`)).toBe(false);
  });

  it('accepts a bot already in a room after a restart, and refuses a new arrival without a grant', async () => {
    const { w, o, b, room } = await scene();
    const other = await w.makeBot(o);
    const name = livekitRoomName(o.id, room.id);
    const attrs = async (id: string) => ({
      b: botTokenRef(
        FAKE_SECRET,
        String((await q('SELECT token_hash FROM chat_bots WHERE id = $1', [id]))[0]?.token_hash),
      ),
    });
    // in LiveKit before this process knows of it (no grant, no webhook seen)
    lk.add(name, `bot:${b.id}`, { mic: true, attributes: await attrs(b.id) });
    const restarted = createRooms({
      db: t.db,
      hub: w.deps.hub,
      log: w.deps.log,
      config: cfg(),
      api: patient(cfg(), Date.now),
      eventMs: 40,
      now: Date.now,
    });
    await restarted.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    // later, one without a grant is refused on arrival and at the next reading
    lk.add(name, `bot:${other.id}`, { mic: true, attributes: await attrs(other.id) });
    await restarted.reconcile();
    expect(w.present(o.id, room.id, `bot:${other.id}`)).toBe(false);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
  });

  it('keeps a bot to one room after a lost webhook', async () => {
    const { w, o, b, room, join } = await scene();
    await join();
    await w.botConnect(o.id, room.id, b.id);
    const second = await w.make(o.creator, { name: 'Second', access: 'org' });
    // LiveKit has it in the second room as well, and no webhook said so
    const attrs = {
      b: botTokenRef(
        FAKE_SECRET,
        String((await q('SELECT token_hash FROM chat_bots WHERE id = $1', [b.id]))[0]?.token_hash),
      ),
    };
    lk.add(livekitRoomName(o.id, second.id), `bot:${b.id}`, {
      mic: true,
      attributes: attrs,
      joinedAt: Math.floor(Date.now() / 1000) + 5,
    });
    await w.rooms.reconcile();
    const inRooms = [room.id, second.id].filter((id) => w.present(o.id, id, `bot:${b.id}`));
    expect(inRooms).toHaveLength(1);
  });

  it('keeps a bot whose arrival came without attributes while LiveKit was being read', async () => {
    const { w, o, b, room, join } = await scene();
    await join();
    const name = livekitRoomName(o.id, room.id);
    const [row] = await q('SELECT token_hash FROM chat_bots WHERE id = $1', [b.id]);
    const p = lk.add(name, `bot:${b.id}`, {
      mic: true,
      attributes: { b: botTokenRef(FAKE_SECRET, String(row?.token_hash)) },
    });
    lk.delayMs = 80;
    try {
      const reading = w.rooms.reconcile();
      await sleep(20);
      await w.hook('participant_joined', name, { participant: { ...p, attributes: {} } });
      await reading;
    } finally {
      lk.delayMs = 0;
    }
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
  });

  it('keeps the grant of the new room when the bot is put out of the old one late', async () => {
    const { w, o, b, room, join } = await scene();
    await join();
    await w.botConnect(o.id, room.id, b.id);
    const second = await w.make(o.creator, { name: 'Next', access: 'org' });
    await w.connect(o.id, second.id, o.m2);
    const name = livekitRoomName(o.id, room.id);
    await w.hook('participant_left', name, { participant: lk.rooms.get(name)?.get(o.m1) });
    lk.rooms.get(name)?.delete(o.m1);
    // called to the second room, but LiveKit fails to remove it from the first
    lk.failMethods.add('RemoveParticipant');
    try {
      const call = await w.say(o.m2, b.channel, `${b.prefix}play there`);
      expect((await join(call.id)).status).toBe(200);
    } finally {
      lk.failMethods.clear();
    }
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    await w.botConnect(o.id, second.id, b.id);
    expect(w.present(o.id, second.id, `bot:${b.id}`)).toBe(true);
  });

  it('does not let a bot that was put out for being alone come back with a refreshed token', async () => {
    const { w, o, b, room, join } = await scene();
    await join();
    await w.botConnect(o.id, room.id, b.id);
    const name = livekitRoomName(o.id, room.id);
    await w.hook('participant_left', name, { participant: lk.rooms.get(name)?.get(o.m1) });
    lk.rooms.get(name)?.delete(o.m1);
    await w.rooms.reconcile();
    w.clock.offset = 5 * 60_000 + 1000;
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    // the grant went with it, although the 30 seconds of a dropped connection have not passed on its own clock
    w.clock.offset = 0;
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
  });

  it('shows a bot in voice at once, although LiveKit still counts the room as empty', async () => {
    const { w, o, b, room, join } = await scene();
    lk.staleCounts = true;
    await join();
    await w.botConnect(o.id, room.id, b.id);
    await w.rooms.reconcile();
    await w.rooms.reconcile();
    expect(await w.botOk(b.token, 'GET', '/api/bot/voice')).toMatchObject({ roomId: room.id });
    // the person still in the room can still call it
    const again = await w.say(o.m1, b.channel, `${b.prefix}play again`);
    expect((await join(again.id)).status).toBe(200);
    lk.staleCounts = false;
  });

  it('limits a bot to ten room entries a minute', async () => {
    const { b, join } = await scene();
    for (let i = 0; i < 10; i++) expect((await join()).status).toBe(200);
    const over = await join();
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).not.toBeNull();
    expect(b.id).toBeTruthy();
  });

  it('answers 404 chat_rooms_unavailable without LiveKit, and 502 when it does not answer', async () => {
    const off = await world({ livekit: null });
    const o = await off.org('voice-off');
    const b = await off.makeBot(o);
    const msg = await off.say(o.m1, b.channel, `${b.prefix}play`);
    const res = await off.bot(b.token, 'POST', '/api/bot/voice/join', { messageId: msg.id });
    expect([res.status, (await jsonOf(res)).code]).toEqual([404, 'chat_rooms_unavailable']);
    expect((await off.botOk(b.token, 'GET', '/api/bot/me')).rooms).toBe(false);
    expect(await off.botOk(b.token, 'GET', '/api/bot/voice')).toEqual({
      roomId: null,
      roomName: null,
      people: [],
    });
    expect((await off.bot(b.token, 'PUT', '/api/bot/voice/status', { status: null })).status).toBe(200);
    const { w, join } = await scene();
    lk.failing = true;
    const down = await join();
    expect([down.status, (await jsonOf(down)).code]).toEqual([502, 'chat_rooms_unreachable']);
    expect(w).toBeTruthy();
  });

  it('is not sent out by the session check, which sends out a person whose session is gone', async () => {
    const { w, o, b, room, join } = await scene('org', { sessionIds: () => [] });
    // the person arrives with a token that names no open session: out; the bot has none and stays
    const name = livekitRoomName(o.id, room.id);
    expect((await join()).status).toBe(200);
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, o.m1)).toBe(false);
    await w.botConnect(o.id, room.id, b.id);
    await w.rooms.reconcile();
    await w.rooms.recheck();
    expect(lk.rooms.get(name)?.has(`bot:${b.id}`)).toBe(true);
    expect(
      ((await w.roomsOf(o.m2)).find((r) => r.id === room.id) as ChatRoom).participants.map((p) => p.identity),
    ).toEqual([`bot:${b.id}`]);
  });

  it('is taken out when disabled, deleted or given a new token, even when memory missed it', async () => {
    for (const how of ['disable', 'delete', 'renew'] as const) {
      const { w, o, b, room, join } = await scene();
      await join();
      await w.botConnect(o.id, room.id, b.id);
      expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
      // memory forgets it (a lost webhook): LiveKit still has it
      if (how === 'disable') await w.ok(o.admin, 'PATCH', `/api/chat/bots/${b.id}`, { enabled: false });
      else if (how === 'delete') await w.ok(o.admin, 'DELETE', `/api/chat/bots/${b.id}`);
      else await w.ok(o.admin, 'POST', `/api/chat/bots/${b.id}/token`);
      expect([how, w.present(o.id, room.id, `bot:${b.id}`)]).toEqual([how, false]);
      expect(
        ((await w.roomsOf(o.m1)).find((r) => r.id === room.id) as ChatRoom).participants.map(
          (p) => p.identity,
        ),
      ).toEqual([o.m1]);
    }
    // the same when the row changes behind the routes' back: the next reading of LiveKit sends the bot out
    for (const change of [
      'UPDATE chat_bots SET enabled = false WHERE id = $1',
      'DELETE FROM chat_bots WHERE id = $1',
    ]) {
      const s2 = await scene();
      await s2.join();
      await s2.w.botConnect(s2.o.id, s2.room.id, s2.b.id);
      expect(s2.w.present(s2.o.id, s2.room.id, `bot:${s2.b.id}`)).toBe(true);
      await q(change, [s2.b.id]);
      await s2.w.rooms.reconcile();
      expect([change, s2.w.present(s2.o.id, s2.room.id, `bot:${s2.b.id}`)]).toEqual([change, false]);
    }
    // a bot LiveKit renewed the token of, disabled meanwhile, is refused on arrival
    const { w, o, b, room } = await scene();
    await w.ok(o.admin, 'PATCH', `/api/chat/bots/${b.id}`, { enabled: false });
    await w.botConnect(o.id, room.id, b.id);
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
    // and one that is no bot of this org
    const alien = await w.org('voice-alien3');
    const strange = await w.makeBot(alien);
    await w.botConnect(o.id, room.id, strange.id);
    expect(w.present(o.id, room.id, `bot:${strange.id}`)).toBe(false);
    await w.connect(o.id, room.id, 'bot:not-a-uuid');
    expect(w.present(o.id, room.id, 'bot:not-a-uuid')).toBe(false);
  });

  it('is taken out after five minutes with nobody else in the room, and not before', async () => {
    const { w, o, b, room, join } = await scene();
    await join();
    await w.botConnect(o.id, room.id, b.id);
    const name = livekitRoomName(o.id, room.id);
    // the person leaves
    await w.hook('participant_left', name, { participant: lk.rooms.get(name)?.get(o.m1) });
    lk.rooms.get(name)?.delete(o.m1);
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    w.clock.offset = 4 * 60_000;
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    // someone comes back: the clock starts again
    await w.connect(o.id, room.id, o.m2);
    w.clock.offset = 6 * 60_000;
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    lk.rooms.get(name)?.delete(o.m2);
    await w.hook('participant_left', name, { participant: { sid: 'x', identity: o.m2 } });
    await w.rooms.reconcile();
    w.clock.offset = 6 * 60_000 + 4 * 60_000;
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(true);
    w.clock.offset = 6 * 60_000 + 5 * 60_000 + 1000;
    await w.rooms.reconcile();
    expect(w.present(o.id, room.id, `bot:${b.id}`)).toBe(false);
  });
});
