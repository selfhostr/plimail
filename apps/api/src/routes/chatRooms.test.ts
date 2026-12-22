// Voice rooms of the team chat (specs/api/chat-rooms.md): the access matrix, the join token, the webhook and its
// forgeries, the limit, kick and mute, the removal of whoever loses access, the reading of LiveKit and a LiveKit that
// does not answer. LiveKit is a fake HTTP server (chat/fakeLiveKit.ts).
import { createHash } from 'node:crypto';
import type { ChatRoom, WsServerEvent } from '@plimail/contract';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FAKE_KEY, FAKE_SECRET, FakeLiveKit, webhook } from '../chat/fakeLiveKit.ts';
import { type LiveKitConfig, livekitRoomName, signJwt, verifyJwt } from '../chat/livekit.ts';
import { createRooms, type Rooms } from '../chat/rooms.ts';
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

type Options = { livekit?: LiveKitConfig | null; reconcileMs?: number; busyMs?: number };

async function world(opts: Options = {}) {
  const livekit = opts.livekit === undefined ? cfg() : opts.livekit;
  const deps: TestDeps = createTestDeps({ appUrl: 'https://mail.example.test', livekit });
  deps.db = t.db;
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const rooms: Rooms = createRooms({
    db: t.db,
    hub: deps.hub,
    log: deps.log,
    config: livekit,
    eventMs: 40,
    reconcileMs: opts.reconcileMs,
    busyMs: opts.busyMs,
  });
  deps.rooms = rooms;
  const { app } = createTestApp(deps);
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
  const list = async (who: string): Promise<ChatRoom[]> => (await ok(who, 'GET', '/api/chat/rooms')).rooms;
  const make = async (who: string, body: Row): Promise<ChatRoom> =>
    (await ok(who, 'POST', '/api/chat/rooms', body)).room;
  const hook = (
    event: string,
    room: string,
    extra?: { participant?: unknown; track?: unknown },
    o?: Parameters<typeof webhook>[3],
  ) => {
    const w = webhook(event, room, extra, o);
    return app.request('/api/chat/rooms/livekit-webhook', {
      method: 'POST',
      headers: w.headers,
      body: w.body,
    });
  };
  /** Someone connects: LiveKit holds them and sends its webhook. */
  const connect = async (orgId: string, roomId: string, identity: string, mic = true) => {
    const name = livekitRoomName(orgId, roomId);
    const p = lk.add(name, identity, { mic });
    const res = await hook('participant_joined', name, { participant: p });
    expect(res.status).toBe(200);
    return p;
  };
  return { deps, app, rooms, root, org, call, ok, list, make, hook, connect, sent, as };
}

const idsOf = (rooms: ChatRoom[]) => rooms.map((r) => r.name);
const room = (rooms: ChatRoom[], name: string) => rooms.find((r) => r.name === name);

describe('without LiveKit', () => {
  it('says so in chat.me and answers 404 chat_rooms_unavailable everywhere', async () => {
    const w = await world({ livekit: null });
    const o = await w.org('off');
    expect((await w.ok(o.m1, 'GET', '/api/chat/me')).features.rooms).toBe(false);
    for (const [method, path, body] of [
      ['GET', '/api/chat/rooms'],
      ['POST', '/api/chat/rooms', { name: 'x', access: 'org' }],
      ['POST', '/api/chat/rooms/00000000-0000-4000-8000-000000000000/join'],
    ] as const) {
      const res = await w.call(o.m1, method, path, body);
      expect(res.status).toBe(404);
      expect((await jsonOf(res)).code).toBe('chat_rooms_unavailable');
    }
    const hook = await w.hook('room_finished', 'x');
    expect(hook.status).toBe(404);
  });

  it('says rooms: true when LiveKit is set up', async () => {
    const w = await world();
    const o = await w.org('on');
    expect((await w.ok(o.m1, 'GET', '/api/chat/me')).features.rooms).toBe(true);
  });
});

describe('access', () => {
  it('shows and opens each room by its access, for each kind of caller', async () => {
    const w = await world();
    const o = await w.org('matrix');
    const other = await w.org('matrix-other');
    const lone = await user('lone');
    await w.make(o.creator, { name: 'Open', access: 'org' });
    await w.make(o.creator, { name: 'Locked', access: 'members', memberIds: [o.m1] });
    await w.make(o.creator, { name: 'Secret', access: 'hidden', memberIds: [o.m1] });

    // a member of the room
    const asM1 = await w.list(o.m1);
    expect(idsOf(asM1)).toEqual(['Locked', 'Open', 'Secret']);
    expect(asM1.map((r) => r.canJoin)).toEqual([true, true, true]);
    expect(room(asM1, 'Locked')?.memberIds.sort()).toEqual([o.creator, o.m1].sort());
    // an org member outside the rooms: the hidden one does not exist, the locked one shows its name only
    const asM2 = await w.list(o.m2);
    expect(idsOf(asM2)).toEqual(['Locked', 'Open']);
    const locked = room(asM2, 'Locked') as ChatRoom;
    expect(locked).toMatchObject({ canJoin: false, canManage: false, memberIds: [], participants: [] });
    // the creator is in every room they made
    const asCreator = await w.list(o.creator);
    expect(asCreator.map((r) => [r.canJoin, r.canManage])).toEqual([
      [true, true],
      [true, true],
      [true, true],
    ]);
    // an org admin sees all of them, manages all, and enters only those their membership opens
    const asAdmin = await w.list(o.admin);
    expect(idsOf(asAdmin)).toEqual(['Locked', 'Open', 'Secret']);
    expect(asAdmin.map((r) => [r.canJoin, r.canManage])).toEqual([
      [false, true],
      [true, true],
      [false, true],
    ]);
    // another org and no org
    expect(await w.list(other.m1)).toEqual([]);
    const none = await w.call(lone, 'GET', '/api/chat/rooms');
    expect(none.status).toBe(404);
    expect((await jsonOf(none)).code).toBe('chat_not_found');

    const id = (name: string) => (room(asCreator, name) as ChatRoom).id;
    const join = async (who: string, name: string) =>
      (await w.call(who, 'POST', `/api/chat/rooms/${id(name)}/join`)).status;
    expect(await join(o.m2, 'Open')).toBe(200);
    expect(await join(o.m2, 'Locked')).toBe(403);
    expect(await join(o.m2, 'Secret')).toBe(404);
    expect(await join(o.m1, 'Secret')).toBe(200);
    expect(await join(o.admin, 'Secret')).toBe(403);
    expect(await join(o.admin, 'Open')).toBe(200);
    expect(await join(other.m1, 'Open')).toBe(404);
    expect(await join(lone, 'Open')).toBe(404);
    const refused = await w.call(o.m2, 'POST', `/api/chat/rooms/${id('Locked')}/join`);
    expect((await jsonOf(refused)).code).toBe('chat_room_forbidden');
  });

  it('lets the creator and the admins manage, and nobody else', async () => {
    const w = await world();
    const o = await w.org('manage');
    const r = await w.make(o.creator, { name: 'Mine', access: 'org' });
    for (const who of [o.m1, o.m2]) {
      const patch = await w.call(who, 'PATCH', `/api/chat/rooms/${r.id}`, { name: 'Stolen' });
      expect(patch.status).toBe(403);
      expect((await jsonOf(patch)).code).toBe('chat_room_manager_required');
      expect((await w.call(who, 'DELETE', `/api/chat/rooms/${r.id}`)).status).toBe(403);
    }
    expect((await w.ok(o.admin, 'PATCH', `/api/chat/rooms/${r.id}`, { name: 'Renamed' })).room.name).toBe(
      'Renamed',
    );
    expect((await w.call(o.creator, 'DELETE', `/api/chat/rooms/${r.id}`)).status).toBe(200);
    expect((await w.call(o.creator, 'DELETE', `/api/chat/rooms/${r.id}`)).status).toBe(404);
  });

  it('refuses names taken in any case, members outside the org, and a hundred and first room', async () => {
    const w = await world();
    const o = await w.org('create');
    const other = await w.org('create-other');
    await w.make(o.m1, { name: 'Lobby', access: 'org' });
    const dup = await w.call(o.m2, 'POST', '/api/chat/rooms', { name: 'lobby', access: 'org' });
    expect(dup.status).toBe(409);
    expect((await jsonOf(dup)).code).toBe('chat_room_exists');
    // the same name in another org is another room
    await w.make(other.m1, { name: 'Lobby', access: 'org' });
    const alien = await w.call(o.m1, 'POST', '/api/chat/rooms', {
      name: 'Alien',
      access: 'members',
      memberIds: [other.m1],
    });
    expect(alien.status).toBe(404);
    await q(`INSERT INTO chat_rooms (org_id, name) SELECT $1, 'bulk' || g FROM generate_series(1, 99) g`, [
      o.id,
    ]);
    const over = await w.call(o.m1, 'POST', '/api/chat/rooms', { name: 'One too many', access: 'org' });
    expect(over.status).toBe(409);
    expect((await jsonOf(over)).code).toBe('chat_room_limit');
  });
});

describe('cross-org', () => {
  it('answers 404 to every route on a room of another org or one hidden from the caller', async () => {
    const w = await world();
    const o = await w.org('cross');
    const other = await w.org('cross-other');
    const r = await w.make(o.creator, { name: 'Secret', access: 'hidden', memberIds: [] });
    await w.connect(o.id, r.id, o.creator);
    const routes: Array<[string, string, Row?]> = [
      ['PATCH', `/api/chat/rooms/${r.id}`, { name: 'x' }],
      ['DELETE', `/api/chat/rooms/${r.id}`],
      ['POST', `/api/chat/rooms/${r.id}/join`],
      ['POST', `/api/chat/rooms/${r.id}/participants/${o.creator}/mute`],
      ['DELETE', `/api/chat/rooms/${r.id}/participants/${o.creator}`],
    ];
    for (const who of [other.admin, other.m1, o.m1]) {
      for (const [method, path, body] of routes) {
        const res = await w.call(who, method, path, body);
        expect([who, method, path, res.status]).toEqual([who, method, path, 404]);
      }
    }
    expect(await w.list(o.creator)).toHaveLength(1);
    expect((await w.list(o.creator))[0]?.participants).toHaveLength(1);
  });
});

describe('join token', () => {
  it('is a 60 second HS256 token for one LiveKit room, with no admin grant and no camera', async () => {
    const w = await world();
    const o = await w.org('token');
    const r = await w.make(o.m1, { name: 'Talk', access: 'org' });
    const res = await w.call(o.m2, 'POST', `/api/chat/rooms/${r.id}/join`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await jsonOf(res);
    expect(body.url).toBe('wss://rtc.example.test');
    expect(body.identity).toBe(o.m2);
    expect(JSON.stringify(body)).not.toContain(FAKE_SECRET);
    const claims = verifyJwt(FAKE_SECRET, body.token) as Row;
    expect(claims).not.toBeNull();
    expect(verifyJwt('another-secret-of-more-than-32-characters', body.token)).toBeNull();
    expect(claims.iss).toBe(FAKE_KEY);
    expect(claims.sub).toBe(o.m2);
    expect(typeof claims.name).toBe('string');
    expect((claims.exp as number) - (claims.nbf as number)).toBe(60);
    const video = claims.video as Row;
    expect(video).toEqual({
      roomJoin: true,
      room: livekitRoomName(o.id, r.id),
      canSubscribe: true,
      canPublish: true,
      canPublishData: false,
      canPublishSources: ['microphone', 'screen_share', 'screen_share_audio'],
    });
    expect(video.roomAdmin).toBeUndefined();
    // the call to LiveKit that came with it carried an admin token of its own, never the member's
    expect(lk.badAuth).toBe(0);
    expect(lk.called('ListParticipants')[0]?.video).toMatchObject({ roomAdmin: true });
  });

  it('answers 502 when LiveKit does not answer, and the chat goes on', async () => {
    const w = await world();
    const o = await w.org('down');
    const r = await w.make(o.m1, { name: 'Talk', access: 'org' });
    lk.failing = true;
    const res = await w.call(o.m2, 'POST', `/api/chat/rooms/${r.id}/join`);
    expect(res.status).toBe(502);
    expect((await jsonOf(res)).code).toBe('chat_rooms_unreachable');
    const listed = await w.list(o.m2);
    expect(listed[0]?.participants).toEqual([]);
    expect((await w.call(o.m2, 'GET', '/api/chat/conversations')).status).toBe(200);
    expect((await w.call(o.m2, 'GET', '/api/chat/me')).status).toBe(200);
  });

  it('a stopped LiveKit gives 502 and empty rooms, then everything comes back', async () => {
    const w = await world();
    const o = await w.org('stopped');
    const r = await w.make(o.m1, { name: 'Talk', access: 'org' });
    await w.connect(o.id, r.id, o.m1);
    expect((await w.list(o.m2))[0]?.participants).toHaveLength(1);
    lk.failing = true;
    await w.rooms.reconcile();
    expect((await w.list(o.m2))[0]?.participants).toEqual([]);
    expect((await w.call(o.m2, 'POST', `/api/chat/rooms/${r.id}/join`)).status).toBe(502);
    lk.failing = false;
    await w.rooms.reconcile();
    expect((await w.list(o.m2))[0]?.participants).toHaveLength(1);
  });
});

describe('webhook', () => {
  const setup = async () => {
    const w = await world();
    const o = await w.org('hook');
    const r = await w.make(o.m1, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    const person = { sid: 'PA_hook', identity: o.m2, name: 'Em Two', joinedAt: '1700000000', tracks: [] };
    return { w, o, r, name, person };
  };
  const shown = async (s: Awaited<ReturnType<typeof setup>>) =>
    (await s.w.list(s.o.m1))[0]?.participants.map((p) => p.identity) ?? [];

  it('applies a signed event, and shows who came, spoke, shared and left', async () => {
    const s = await setup();
    expect((await s.w.hook('participant_joined', s.name, { participant: s.person })).status).toBe(200);
    expect(await shown(s)).toEqual([s.o.m2]);
    let p = (await s.w.list(s.o.m1))[0]?.participants[0];
    expect(p).toMatchObject({
      kind: 'member',
      userId: s.o.m2,
      name: 'Em Two',
      muted: true,
      sharingScreen: false,
    });
    await s.w.hook('track_published', s.name, {
      participant: s.person,
      track: { sid: 'TR_m', type: 'AUDIO', source: 'MICROPHONE', muted: false },
    });
    await s.w.hook('track_published', s.name, {
      participant: s.person,
      track: { sid: 'TR_s', type: 'VIDEO', source: 'SCREEN_SHARE', muted: false },
    });
    p = (await s.w.list(s.o.m1))[0]?.participants[0];
    expect(p).toMatchObject({ muted: false, sharingScreen: true });
    await s.w.hook('track_unpublished', s.name, {
      participant: s.person,
      track: { sid: 'TR_s', source: 'SCREEN_SHARE' },
    });
    expect((await s.w.list(s.o.m1))[0]?.participants[0]?.sharingScreen).toBe(false);
    await s.w.hook('participant_left', s.name, { participant: s.person });
    expect(await shown(s)).toEqual([]);
    // an event we do not read is ignored
    expect((await s.w.hook('egress_started', s.name, { participant: s.person })).status).toBe(200);
    expect(await shown(s)).toEqual([]);
  });

  it('refuses every forgery with 401 and applies nothing', async () => {
    const s = await setup();
    const now = Math.floor(Date.now() / 1000);
    const good = webhook('participant_joined', s.name, { participant: s.person });
    const send = (headers: Record<string, string>, body: string) =>
      s.w.app.request('/api/chat/rooms/livekit-webhook', { method: 'POST', headers, body });
    const forged: Array<[string, Response]> = [];
    const add = async (label: string, headers: Record<string, string>, body = good.body) =>
      forged.push([label, await send(headers, body)]);
    await add('no token', { 'content-type': 'application/webhook+json' });
    await add('garbage', { authorization: 'not-a-jwt' });
    const bad = webhook('participant_joined', s.name, { participant: s.person }, { secret: 'x'.repeat(40) });
    await add('wrong secret', bad.headers);
    const sig = (good.headers.authorization ?? '').split('.');
    await add('bad signature', { authorization: `${sig[0]}.${sig[1]}.${'A'.repeat((sig[2] ?? '').length)}` });
    await add('wrong body hash', good.headers, good.body.replace('PA_hook', 'PA_evil'));
    await add(
      'wrong hash claim',
      webhook(
        'participant_joined',
        s.name,
        { participant: s.person },
        { hash: createHash('sha256').update('x').digest('base64') },
      ).headers,
    );
    await add(
      'expired',
      webhook('participant_joined', s.name, { participant: s.person }, { exp: now - 600 }).headers,
    );
    await add(
      'wrong iss',
      webhook('participant_joined', s.name, { participant: s.person }, { key: 'APIother' }).headers,
    );
    // alg none: a header that says none, with an empty signature, and one with a valid HS256 body re-headed
    const none = (claims: object) =>
      `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;
    const claims = {
      iss: FAKE_KEY,
      exp: now + 300,
      sha256: createHash('sha256').update(good.body).digest('base64'),
    };
    await add('alg none', { authorization: none(claims) });
    const hs384 = `${Buffer.from('{"alg":"HS384","typ":"JWT"}').toString('base64url')}.${sig[1]}.${sig[2]}`;
    await add('other alg', { authorization: hs384 });
    for (const [label, res] of forged) expect([label, res.status]).toEqual([label, 401]);
    // a body over the bound is refused before it is read
    const huge = await send(good.headers, 'x'.repeat(70 * 1024));
    expect(huge.status).toBe(413);
    expect(await shown(s)).toEqual([]);
    // the genuine one is still accepted, with or without the Bearer word
    expect(
      (await send({ ...good.headers, authorization: `Bearer ${good.headers.authorization}` }, good.body))
        .status,
    ).toBe(200);
    expect(await shown(s)).toEqual([s.o.m2]);
  });

  it('is not reached by a browser session or an API token', async () => {
    const s = await setup();
    const res = await s.w.call(s.o.m1, 'POST', '/api/chat/rooms/livekit-webhook', {});
    expect(res.status).toBe(401);
  });

  it('survives two events out of order and an event of a room that is not ours', async () => {
    const s = await setup();
    // the departure comes before the arrival
    await s.w.hook('participant_left', s.name, { participant: s.person });
    await s.w.hook('participant_joined', s.name, { participant: s.person });
    expect(await shown(s)).toEqual([]);
    // a track of a connection that is gone is not an arrival
    await s.w.hook('track_published', s.name, {
      participant: s.person,
      track: { sid: 'T', source: 'MICROPHONE' },
    });
    expect(await shown(s)).toEqual([]);
    // a reconnect (new sid) then the late departure of the old connection: the new one stays
    const next = { ...s.person, sid: 'PA_new' };
    await s.w.hook('participant_joined', s.name, { participant: next });
    await s.w.hook('participant_left', s.name, { participant: { ...s.person, sid: 'PA_old' } });
    expect(await shown(s)).toEqual([s.o.m2]);
    // a track unpublished before it was published stays unpublished
    await s.w.hook('track_unpublished', s.name, {
      participant: next,
      track: { sid: 'T9', source: 'MICROPHONE' },
    });
    await s.w.hook('track_published', s.name, {
      participant: next,
      track: { sid: 'T9', source: 'MICROPHONE', muted: false },
    });
    expect((await s.w.list(s.o.m1))[0]?.participants[0]?.muted).toBe(true);
    // not a room of ours
    expect((await s.w.hook('participant_joined', 'some-other-room', { participant: s.person })).status).toBe(
      200,
    );
    await s.w.hook('room_finished', s.name);
    expect(await shown(s)).toEqual([]);
  });

  it('sends out a member who has no access when they arrive, and an identity that is none', async () => {
    const s = await setup();
    const hidden = await s.w.make(s.o.m1, { name: 'Hidden', access: 'hidden', memberIds: [] });
    const hiddenName = livekitRoomName(s.o.id, hidden.id);
    const p = lk.add(hiddenName, s.o.m2);
    await s.w.hook('participant_joined', hiddenName, { participant: p });
    expect(lk.called('RemoveParticipant')[0]?.body).toMatchObject({ room: hiddenName, identity: s.o.m2 });
    expect((await s.w.list(s.o.m1)).find((r) => r.name === 'Hidden')?.participants).toEqual([]);
    const stranger = lk.add(s.name, 'someone-else');
    await s.w.hook('participant_joined', s.name, { participant: stranger });
    expect(lk.called('RemoveParticipant').at(-1)?.body).toMatchObject({ identity: 'someone-else' });
    expect(await shown(s)).toEqual([]);
  });
});

describe('limit, kick and mute', () => {
  it('refuses a join past the limit, but not the return of someone already in', async () => {
    const w = await world();
    const o = await w.org('limit');
    const r = await w.make(o.m1, { name: 'Pair', access: 'org', limit: 2 });
    await w.connect(o.id, r.id, o.m1);
    await w.connect(o.id, r.id, o.admin);
    const full = await w.call(o.m2, 'POST', `/api/chat/rooms/${r.id}/join`);
    expect(full.status).toBe(409);
    expect((await jsonOf(full)).code).toBe('chat_room_full');
    expect((await w.call(o.m1, 'POST', `/api/chat/rooms/${r.id}/join`)).status).toBe(200);
  });

  it('holds the last place for a token already given, so two joins at once do not both get it', async () => {
    const w = await world();
    const o = await w.org('race');
    const r = await w.make(o.m1, { name: 'Pair', access: 'org', limit: 2 });
    await w.connect(o.id, r.id, o.m1);
    const [a, b] = await Promise.all([
      w.call(o.m2, 'POST', `/api/chat/rooms/${r.id}/join`),
      w.call(o.creator, 'POST', `/api/chat/rooms/${r.id}/join`),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('removes a participant, mutes a microphone, and says 404 for someone who is not there', async () => {
    const w = await world();
    const o = await w.org('kick');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    const p = await w.connect(o.id, r.id, o.m2);
    // a member who is not a manager may do neither
    expect((await w.call(o.m1, 'POST', `/api/chat/rooms/${r.id}/participants/${o.m2}/mute`)).status).toBe(
      403,
    );
    expect((await w.call(o.m1, 'DELETE', `/api/chat/rooms/${r.id}/participants/${o.m2}`)).status).toBe(403);
    expect(
      (await w.call(o.creator, 'POST', `/api/chat/rooms/${r.id}/participants/${o.m1}/mute`)).status,
    ).toBe(404);
    expect((await w.call(o.creator, 'DELETE', `/api/chat/rooms/${r.id}/participants/${o.m1}`)).status).toBe(
      404,
    );
    expect(
      (await w.call(o.creator, 'POST', `/api/chat/rooms/${r.id}/participants/${o.m2}/mute`)).status,
    ).toBe(200);
    expect(lk.called('MutePublishedTrack')[0]?.body).toMatchObject({
      room: name,
      identity: o.m2,
      track_sid: p.tracks[0]?.sid,
      muted: true,
    });
    await w.rooms.reconcile();
    expect((await w.list(o.m1))[0]?.participants[0]?.muted).toBe(true);
    expect((await w.call(o.admin, 'DELETE', `/api/chat/rooms/${r.id}/participants/${o.m2}`)).status).toBe(
      200,
    );
    expect(lk.rooms.get(name)?.has(o.m2)).toBeFalsy();
    expect((await w.list(o.m1))[0]?.participants).toEqual([]);
    lk.failing = true;
    expect((await w.call(o.creator, 'DELETE', `/api/chat/rooms/${r.id}/participants/${o.m2}`)).status).toBe(
      502,
    );
  });
});

describe('access lost', () => {
  const removed = (identity: string, name: string) =>
    lk.called('RemoveParticipant').some((c) => c.body.identity === identity && c.body.room === name);

  it('takes the person out when the room is narrowed, at once', async () => {
    const w = await world();
    const o = await w.org('narrow');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    await w.connect(o.id, r.id, o.m1);
    await w.connect(o.id, r.id, o.m2);
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { access: 'members', memberIds: [o.m1] });
    expect(removed(o.m2, name)).toBe(true);
    expect(removed(o.m1, name)).toBe(false);
    expect((await w.list(o.creator))[0]?.participants.map((p) => p.identity)).toEqual([o.m1]);
    // the member list shrinks to hide the room from m1
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { access: 'hidden', memberIds: [] });
    expect(removed(o.m1, name)).toBe(true);
    // a limit alone changes nobody
    lk.calls.length = 0;
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { limit: 5 });
    expect(lk.called('RemoveParticipant')).toHaveLength(0);
  });

  it('closes the room in LiveKit when it is deleted', async () => {
    const w = await world();
    const o = await w.org('delete');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    await w.connect(o.id, r.id, o.m1);
    expect((await w.call(o.creator, 'DELETE', `/api/chat/rooms/${r.id}`)).status).toBe(200);
    expect(lk.called('DeleteRoom')[0]?.body.room).toBe(livekitRoomName(o.id, r.id));
    expect(lk.rooms.size).toBe(0);
  });

  it('takes the person out when removed from the organisation, and everyone when it is deleted', async () => {
    const w = await world();
    const o = await w.org('leave');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    await w.connect(o.id, r.id, o.m1);
    await w.connect(o.id, r.id, o.m2);
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${o.id}/members/${o.m1}`);
    await vi.waitFor(() => expect(removed(o.m1, name)).toBe(true));
    expect(removed(o.m2, name)).toBe(false);
    // the membership went with the org member
    expect(await q('SELECT 1 FROM chat_room_members WHERE user_id = $1', [o.m1])).toEqual([]);
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${o.id}`);
    await vi.waitFor(() => expect(removed(o.m2, name)).toBe(true));
  });

  it('takes the person out when the account is deleted or its sessions are revoked', async () => {
    const w = await world();
    const o = await w.org('account');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    await w.connect(o.id, r.id, o.m1);
    await w.connect(o.id, r.id, o.m2);
    expect((await w.call(w.root, 'POST', `/api/admin/users/${o.m1}/sessions/revoke`)).status).toBe(200);
    await vi.waitFor(() => expect(removed(o.m1, name)).toBe(true));
    expect((await w.call(w.root, 'DELETE', `/api/admin/users/${o.m2}`)).status).toBe(200);
    await vi.waitFor(() => expect(removed(o.m2, name)).toBe(true));
  });

  it('keeps a person to one room at a time', async () => {
    const w = await world();
    const o = await w.org('one');
    const a = await w.make(o.creator, { name: 'A', access: 'org' });
    const b = await w.make(o.creator, { name: 'B', access: 'org' });
    await w.connect(o.id, a.id, o.m1);
    // joining B takes them out of A
    expect((await w.call(o.m1, 'POST', `/api/chat/rooms/${b.id}/join`)).status).toBe(200);
    expect(removed(o.m1, livekitRoomName(o.id, a.id))).toBe(true);
    expect((await w.list(o.m2)).find((r) => r.name === 'A')?.participants).toEqual([]);
    // and a connection to B that LiveKit reports, while they are still in A, wins over A
    await w.connect(o.id, a.id, o.m2);
    await w.connect(o.id, b.id, o.m2);
    expect((await w.list(o.m1)).find((r) => r.name === 'A')?.participants).toEqual([]);
    expect((await w.list(o.m1)).find((r) => r.name === 'B')?.participants.map((p) => p.identity)).toEqual([
      o.m2,
    ]);
  });
});

describe('reading LiveKit', () => {
  it('makes good a webhook that was lost, forgets one that left unheard, and sends out whoever has no access', async () => {
    const w = await world();
    const o = await w.org('reconcile');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const hidden = await w.make(o.creator, { name: 'Hidden', access: 'hidden', memberIds: [] });
    const name = livekitRoomName(o.id, r.id);
    await w.connect(o.id, r.id, o.m1);
    lk.rooms.get(name)?.delete(o.m1); // left, and the webhook was lost
    lk.add(name, o.m2); // came, and the webhook was lost
    lk.add(livekitRoomName(o.id, hidden.id), o.m1); // got in through a token that should not have worked
    lk.add('not-ours', 'x');
    await w.rooms.reconcile();
    expect((await w.list(o.m2)).find((x) => x.name === 'Talk')?.participants.map((p) => p.identity)).toEqual([
      o.m2,
    ]);
    expect(lk.called('RemoveParticipant').some((c) => c.body.identity === o.m1)).toBe(true);
    expect((await w.list(o.creator)).find((x) => x.name === 'Hidden')?.participants).toEqual([]);
  });

  it('runs at start and every interval, and stops with the app', async () => {
    const w = await world({ reconcileMs: 40 });
    const o = await w.org('timer');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    lk.add(livekitRoomName(o.id, r.id), o.m1);
    w.rooms.start();
    await vi.waitFor(async () => expect((await w.list(o.m2))[0]?.participants).toHaveLength(1));
    lk.rooms.clear();
    await vi.waitFor(async () => expect((await w.list(o.m2))[0]?.participants).toHaveLength(0));
    await w.rooms.stop();
    const calls = lk.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(lk.calls.length).toBe(calls);
  });
});

describe('muted without a webhook', () => {
  it('reads LiveKit at the short period while a room has people, and only at the long one when all are empty', async () => {
    const w = await world({ reconcileMs: 600, busyMs: 30 });
    const o = await w.org('busy');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    w.rooms.start();
    await vi.waitFor(() => expect(lk.called('ListRooms').length).toBeGreaterThan(0));
    // all empty: ticks of 30 ms do not read LiveKit
    const idle = lk.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(lk.calls.length).toBe(idle);
    // someone talks; LiveKit sends no webhook when they mute
    const p = await w.connect(o.id, r.id, o.m1);
    expect((await w.list(o.m2))[0]?.participants[0]?.muted).toBe(false);
    const mic = p.tracks[0];
    if (mic) mic.muted = true;
    await vi.waitFor(async () => expect((await w.list(o.m2))[0]?.participants[0]?.muted).toBe(true), {
      timeout: 1000,
    });
    await w.rooms.stop();
  });
});

describe('websocket', () => {
  it('sends a coalesced rooms event to the members of the org only, the last change always', async () => {
    const w = await world();
    const o = await w.org('events');
    const other = await w.org('events-other');
    w.sent.length = 0;
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    for (let i = 0; i < 6; i++) await w.connect(o.id, r.id, i % 2 === 0 ? o.m1 : o.m2);
    await vi.waitFor(() => {
      const seen = new Set(w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'rooms').map(([u]) => u));
      expect(seen.has(o.m1) && seen.has(o.admin)).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const rooms = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'rooms');
    expect(rooms.every(([, e]) => Object.keys(e).sort().join() === 'kind,type')).toBe(true);
    expect(rooms.some(([u]) => u === other.m1)).toBe(false);
    const perUser = rooms.filter(([u]) => u === o.m1).length;
    expect(perUser).toBeGreaterThanOrEqual(2); // the first one at once and the last change after the wait
    expect(perUser).toBeLessThan(7); // 1 create + 6 arrivals, coalesced
    // after the quiet, one change is sent right away
    w.sent.length = 0;
    await w.hook('participant_left', livekitRoomName(o.id, r.id), {
      participant: { sid: 'PA_x', identity: o.m1 },
    });
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { name: 'Renamed' });
    await vi.waitFor(() =>
      expect(w.sent.some(([u, e]) => u === o.m1 && e.type === 'chat' && e.kind === 'rooms')).toBe(true),
    );
  });
});

describe('token helpers', () => {
  it('refuses a token that is not three parts, and one signed for another secret', () => {
    const good = signJwt(FAKE_SECRET, { iss: 'x' });
    expect(verifyJwt(FAKE_SECRET, good)).toEqual({ iss: 'x' });
    expect(verifyJwt(FAKE_SECRET, `${good}.x`)).toBeNull();
    expect(verifyJwt(FAKE_SECRET, 'a.b')).toBeNull();
    expect(verifyJwt('another-secret-of-more-than-32-characters', good)).toBeNull();
  });
});
