// Voice rooms of the team chat (specs/api/chat-rooms.md): the access matrix, the join token, the webhook and its
// forgeries, the limit, kick and mute, the removal of whoever loses access, the reading of LiveKit and a LiveKit that
// does not answer. LiveKit is a fake HTTP server (chat/fakeLiveKit.ts).
import { createHash } from 'node:crypto';
import type { ChatRoom, WsServerEvent } from '@plimail/contract';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FAKE_KEY, FAKE_SECRET, FakeLiveKit, webhook } from '../chat/fakeLiveKit.ts';
import {
  LiveKitApi,
  type LiveKitConfig,
  LiveKitError,
  livekitRoomName,
  signJwt,
  verifyJwt,
} from '../chat/livekit.ts';
import { activeSessionIds } from '../chat/roomSessions.ts';
import {
  createRooms,
  type Rooms,
  type RoomsDeps,
  roomRecord,
  sessionRef,
  updateRoomRow,
} from '../chat/rooms.ts';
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
  // Every call carried the grant LiveKit asks for that method (DeleteRoom wants roomCreate, not roomAdmin).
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

type Options = {
  livekit?: LiveKitConfig | null;
  reconcileMs?: number;
  busyMs?: number;
  sessionIds?: 'real' | ((userId: string) => string[]);
  joinQueue?: number;
  timeoutMs?: number;
  eventMs?: number;
  now?: () => number;
};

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
    eventMs: opts.eventMs ?? 40,
    now: opts.now,
    reconcileMs: opts.reconcileMs,
    busyMs: opts.busyMs,
    joinQueue: opts.joinQueue,
    // Longer than the 5 s of the app: a machine that stands still meanwhile is no LiveKit that is down.
    api: livekit
      ? new LiveKitApi(livekit, { now: opts.now, timeoutMs: opts.timeoutMs ?? 60_000 })
      : undefined,
    sessionIds: ((): RoomsDeps['sessionIds'] => {
      const own = opts.sessionIds;
      if (own === 'real') return activeSessionIds(deps.sessions, () => t.db);
      return own ? async (ids) => new Map(ids.map((id) => [id, own(id)])) : undefined;
    })(),
  });
  deps.rooms = rooms;
  const { app } = createTestApp(deps);
  const root = await user('root');
  deps.users.add(root, true);
  // Deleting an account reads again, in the database, that who asks is still an administrator.
  await q('UPDATE users SET is_admin = true WHERE id = $1', [root]);
  const cookies = new Map<string, string>();
  const as = async (id: string) => {
    let c = cookies.get(id);
    if (!c) {
      deps.users.add(id, id === root);
      // The administrator has confirmed who they are, as deleting a user or ending their sign-ins asks.
      const backupConfirmation = { userId: id, until: Date.now() + 60_000 };
      c = await loginCookie(deps, { userId: id, ...(id === root && { backupConfirmation }) });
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
  const connect = async (
    orgId: string,
    roomId: string,
    identity: string,
    mic = true,
    attributes?: Record<string, string>,
  ) => {
    const name = livekitRoomName(orgId, roomId);
    const p = lk.add(name, identity, { mic, attributes });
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
    expect(room(asM1, 'Locked')?.memberIds.sort()).toEqual([o.admin, o.creator, o.m1].sort());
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
    // an org admin is in all of them, and manages them
    const asAdmin = await w.list(o.admin);
    expect(idsOf(asAdmin)).toEqual(['Locked', 'Open', 'Secret']);
    expect(asAdmin.map((r) => [r.canJoin, r.canManage])).toEqual([
      [true, true],
      [true, true],
      [true, true],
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
    expect(await join(o.admin, 'Secret')).toBe(200);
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
  it('is a 60 second HS256 token for one LiveKit room, with no admin grant', async () => {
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
      canPublishSources: ['microphone', 'camera', 'screen_share', 'screen_share_audio'],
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
      camera: false,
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
    expect(p).toMatchObject({ muted: false, sharingScreen: true, camera: false });
    const cam = { sid: 'TR_c', type: 'VIDEO', source: 'CAMERA' };
    const camera = async () => (await s.w.list(s.o.m1))[0]?.participants[0]?.camera;
    await s.w.hook('track_published', s.name, { participant: s.person, track: { ...cam, muted: false } });
    expect(await camera()).toBe(true);
    await s.w.hook('track_unpublished', s.name, { participant: s.person, track: cam });
    expect(await camera()).toBe(false);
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
    // the end of the room is only a reason to read LiveKit, which says who is in it
    await s.w.hook('room_finished', s.name);
    await s.w.rooms.reconcile();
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
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { access: 'hidden', memberIds: [o.admin] });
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
    // A window longer than any test: how fast the requests go decides nothing. Its end is run by hand.
    const windowMs = 3_600_000;
    let skew = 0;
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      const w = await world({ eventMs: windowMs, now: () => Date.now() + skew });
      const pending = () =>
        timers.mock.calls.filter(([, ms]) => Number(ms) > windowMs / 2 && Number(ms) <= windowMs);
      const o = await w.org('events');
      const other = await w.org('events-other');
      w.sent.length = 0;
      const events = () => w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'rooms');
      // Making the organisation told its people of its admins: the window of that event is over.
      skew += windowMs;
      const members = [o.admin, o.creator, o.m1, o.m2].sort();
      const told = () =>
        events()
          .map(([u]) => u)
          .sort();
      const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
      // the first one at once
      await vi.waitFor(() => expect(told()).toEqual(members));
      // 6 arrivals in the window: nothing yet, one event waiting for all of them
      for (let i = 0; i < 6; i++) await w.connect(o.id, r.id, i % 2 === 0 ? o.m1 : o.m2);
      expect(told()).toEqual(members);
      expect(pending()).toHaveLength(1);
      // the last change after the wait
      for (const [fire] of pending()) (fire as () => void)();
      await vi.waitFor(() => expect(told()).toEqual([...members, ...members].sort()));
      expect(events().every(([, e]) => Object.keys(e).sort().join() === 'kind,type')).toBe(true);
      expect(events().some(([u]) => u === other.m1)).toBe(false);
      // after the quiet, one change is sent right away
      w.sent.length = 0;
      skew += windowMs;
      await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { name: 'Renamed' });
      await vi.waitFor(() => expect(told()).toEqual(members));
      expect(pending()).toHaveLength(1);
    } finally {
      timers.mockRestore();
    }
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

const ref = (sessionId: string) => sessionRef(FAKE_SECRET, sessionId);

describe('closing a room in LiveKit', () => {
  it('asks with the roomCreate grant, and closes again at the next reading what LiveKit did not close', async () => {
    const w = await world();
    const o = await w.org('closing');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    await w.connect(o.id, r.id, o.m1);
    lk.add(name, 'bot:dj'); // a bot is in it too
    // LiveKit does not answer while the room is deleted
    lk.failing = true;
    expect((await w.call(o.creator, 'DELETE', `/api/chat/rooms/${r.id}`)).status).toBe(200);
    expect(lk.rooms.has(name)).toBe(true);
    lk.failing = false;
    await w.rooms.reconcile();
    expect(lk.rooms.has(name)).toBe(false);
    expect(lk.called('DeleteRoom').at(-1)?.video).toMatchObject({ roomCreate: true });
    expect((await w.list(o.m2)).find((x) => x.id === r.id)).toBeUndefined();
  });
});

describe('LiveKit failing half way', () => {
  it('reads an answer cut short as a failure, never as nobody there', async () => {
    const cut = async () =>
      new Response(new ReadableStream({ start: (c) => c.error(new Error('connection reset')) }), {
        status: 200,
      });
    const api = new LiveKitApi(cfg(), { fetch: cut as typeof fetch });
    await expect(api.listRooms()).rejects.toThrow(LiveKitError);
    await expect(api.listParticipants('r')).rejects.toThrow(LiveKitError);
    await expect(api.removeParticipant('r', 'i')).rejects.toThrow(LiveKitError);
  });

  it('reads LiveKit again soon after a room it could not close, though memory is empty', async () => {
    const w = await world({ reconcileMs: 100_000, busyMs: 400 });
    const o = await w.org('owedclose');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    await w.connect(o.id, r.id, o.m1);
    w.rooms.start();
    await w.rooms.reconcile(); // the first reading is over: the next is a tick of 400 ms away
    lk.failMethods.add('DeleteRoom');
    try {
      expect((await w.call(o.creator, 'DELETE', `/api/chat/rooms/${r.id}`)).status).toBe(200);
    } finally {
      lk.failMethods.clear();
    }
    await vi.waitFor(() => expect(lk.rooms.has(name)).toBe(false), { timeout: 3000 });
    await w.rooms.stop();
  });

  it('keeps trying at the short period while LiveKit refuses to close a deleted room', async () => {
    const w = await world({ reconcileMs: 100_000, busyMs: 30 });
    const o = await w.org('owedroom');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    w.rooms.start();
    await w.connect(o.id, r.id, o.m1);
    lk.failMethods.add('DeleteRoom');
    try {
      expect((await w.call(o.creator, 'DELETE', `/api/chat/rooms/${r.id}`)).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 150)); // several readings fail to close it
      expect(lk.rooms.has(name)).toBe(true);
    } finally {
      lk.failMethods.clear();
    }
    await vi.waitFor(() => expect(lk.rooms.has(name)).toBe(false), { timeout: 1500 });
    await w.rooms.stop();
  });
});

describe('changing a room', () => {
  it('is still possible for an admin once the creator has left the organisation', async () => {
    const w = await world();
    const o = await w.org('left');
    const r = await w.make(o.creator, { name: 'Talk', access: 'members', memberIds: [o.m1] });
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${o.id}/members/${o.creator}`);
    const path = `/api/chat/rooms/${r.id}`;
    const left = [o.admin, o.m2].sort();
    expect((await w.ok(o.admin, 'PATCH', path, { memberIds: left })).room.memberIds).toEqual(left);
    expect((await w.ok(o.admin, 'PATCH', path, { access: 'hidden' })).room).toMatchObject({
      access: 'hidden',
      memberIds: left,
    });
  });

  it('keeps what another change just closed: a rename read before it does not open the room again', async () => {
    const w = await world();
    const o = await w.org('stale');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org', limit: 5 });
    const stale = await roomRecord(t.db, o.creator, r.id);
    if (!stale) throw new Error('no room');
    await w.ok(o.admin, 'PATCH', `/api/chat/rooms/${r.id}`, {
      access: 'hidden',
      memberIds: [o.m1],
      limit: 3,
    });
    await updateRoomRow(t.db, stale, { name: 'Renamed' });
    const now = await roomRecord(t.db, o.creator, r.id);
    expect(now).toMatchObject({ name: 'Renamed', access: 'hidden', limit: 3 });
    expect([...(now?.memberIds ?? [])].sort()).toEqual([o.admin, o.creator, o.m1].sort());
    expect(await roomRecord(t.db, o.m2, r.id)).toBeNull();
  });
});

describe('a call belongs to its session', () => {
  const setup = async () => {
    const sessions = new Map<string, string[]>();
    const w = await world({ sessionIds: (id) => sessions.get(id) ?? [] });
    const o = await w.org('sess');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const name = livekitRoomName(o.id, r.id);
    return { w, o, r, name, sessions };
  };
  const removed = (id: string) => lk.called('RemoveParticipant').some((c) => c.body.identity === id);

  it('puts an opaque reference of the session in the token, never the session id', async () => {
    const w = await world({ sessionIds: 'real' });
    const o = await w.org('tokenref');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    await w.as(o.m1);
    const [stored] = await w.deps.sessions.listUser(o.m1);
    const body = await w.ok(o.m1, 'POST', `/api/chat/rooms/${r.id}/join`);
    const claims = verifyJwt(FAKE_SECRET, body.token) as Row;
    expect(claims.attributes).toEqual({ s: ref(stored?.id as string) });
    expect(body.token.includes(stored?.id as string)).toBe(false);
    expect(JSON.stringify(claims)).not.toContain(stored?.id as string);
  });

  it('ends the call when its session logs out, and keeps the call of a session that stays', async () => {
    const w = await world({ sessionIds: 'real' });
    const o = await w.org('logout');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const other = await w.org('logout2');
    const r2 = await w.make(other.creator, { name: 'Talk', access: 'org' });
    // m1 joins from its session; its call is reported by LiveKit with the token's attributes
    await w.as(o.m1);
    const join = await w.ok(o.m1, 'POST', `/api/chat/rooms/${r.id}/join`);
    const attrs = (verifyJwt(FAKE_SECRET, join.token) as Row).attributes as Record<string, string>;
    await w.connect(o.id, r.id, o.m1, true, attrs);
    // someone else's call goes on
    await w.as(other.m1);
    const join2 = await w.ok(other.m1, 'POST', `/api/chat/rooms/${r2.id}/join`);
    await w.connect(
      other.id,
      r2.id,
      other.m1,
      true,
      (verifyJwt(FAKE_SECRET, join2.token) as Row).attributes as Record<string, string>,
    );
    expect((await w.list(o.m2))[0]?.participants).toHaveLength(1);
    const out = await w.call(o.m1, 'POST', '/api/auth/logout');
    expect(out.status).toBe(200);
    await vi.waitFor(() => expect(removed(o.m1)).toBe(true));
    expect((await w.list(o.m2))[0]?.participants).toEqual([]);
    expect(removed(other.m1)).toBe(false);
  });

  it('ends the calls of the sessions that end, and keeps the call of the session that stays', async () => {
    const { w, o, r, sessions } = await setup();
    const a = await w.org('keepa');
    const ra = await w.make(a.creator, { name: 'Talk', access: 'org' });
    sessions.set(o.m1, ['S1', 'S2']);
    sessions.set(a.m1, ['S1', 'S2']);
    await w.connect(o.id, r.id, o.m1, true, { s: ref('S1') });
    await w.connect(a.id, ra.id, a.m1, true, { s: ref('S2') });
    // every session of the user but S2 ends (a password change): S1's call ends, S2's goes on
    w.deps.hub.closeUser(o.m1, 'S2');
    w.deps.hub.closeUser(a.m1, 'S2');
    await vi.waitFor(() => expect(removed(o.m1)).toBe(true));
    expect(removed(a.m1)).toBe(false);
    // one session ends alone (a lock): only its call
    await w.connect(o.id, r.id, o.m2, true, { s: ref('S9') });
    sessions.set(o.m2, ['S9']);
    w.deps.hub.closeSession('S9', 'Locked');
    await vi.waitFor(() => expect(removed(o.m2)).toBe(true));
  });

  it('keeps who a webhook put in a room when LiveKit still counts the room as empty', async () => {
    const { w, o, r, name, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    lk.staleCounts = true;
    await w.connect(o.id, r.id, o.m1, true, { s: ref('S1') });
    await w.rooms.reconcile();
    expect(w.rooms.participants(r.id).map((p) => p.identity)).toEqual([o.m1]);
    // and what it says of the room later is still read (a muted track, a departure that came late)
    lk.rooms.get(name)?.delete(o.m1);
    await w.rooms.reconcile();
    expect(w.rooms.participants(r.id)).toEqual([]);
    lk.staleCounts = false;
  });

  it('ends the call of a session LiveKit reports but memory never heard of (a lost webhook, a restart)', async () => {
    const { w, o, r, name, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    lk.add(name, o.m1, { attributes: { s: ref('S1') } }); // no webhook came
    expect(w.rooms.participants(r.id)).toEqual([]);
    sessions.set(o.m1, []); // the store no longer lists it when its end is announced
    w.deps.hub.closeSession('S1', 'Unauthorized');
    await vi.waitFor(() => expect(removed(o.m1)).toBe(true));
    expect(lk.rooms.get(name)?.has(o.m1)).toBeFalsy();
  });

  it('reads a room LiveKit counts as empty even with nothing in memory (a restart)', async () => {
    const { w, o, r, name, sessions } = await setup();
    lk.staleCounts = true;
    sessions.set(o.m1, ['S1']);
    sessions.set(o.m2, []);
    lk.add(name, o.m1, { attributes: { s: ref('S1') } });
    lk.add(name, o.m2, { attributes: { s: ref('S2') } }); // their session is over
    await w.rooms.reconcile();
    expect(w.rooms.participants(r.id).map((p) => p.identity)).toEqual([o.m1]);
    expect(lk.rooms.get(name)?.has(o.m2)).toBe(false);
    lk.staleCounts = false;
  });

  it('refuses at arrival a token LiveKit renewed for a session that is gone, or that names none', async () => {
    const { w, o, name, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    sessions.set(o.m2, ['S2']);
    const tryJoin = async (id: string, attributes?: Record<string, string>) => {
      const p = lk.add(name, id, { attributes });
      await w.hook('participant_joined', name, { participant: p });
    };
    await tryJoin(o.m1, { s: ref('S1') });
    await tryJoin(o.m2, { s: ref('S-gone') });
    await tryJoin(o.admin);
    expect(removed(o.m2)).toBe(true);
    // a webhook that shows no reference proves nothing: the reading of LiveKit decides
    expect(removed(o.admin)).toBe(false);
    await w.rooms.reconcile();
    expect(removed(o.admin)).toBe(true);
    const shown = (await w.list(o.m1))[0]?.participants.map((p) => p.identity);
    expect(shown).toEqual([o.m1]);
  });

  it('checks the sessions at each reading: one that expired takes its call away', async () => {
    const { w, o, r, name, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    await w.connect(o.id, r.id, o.m1, true, { s: ref('S1') });
    await w.rooms.reconcile();
    expect(removed(o.m1)).toBe(false);
    sessions.set(o.m1, []); // expired, and no event told us
    await w.rooms.reconcile();
    expect(removed(o.m1)).toBe(true);
    expect(lk.rooms.get(name)?.has(o.m1)).toBeFalsy();
  });
});

describe('joins are bounded', () => {
  it('answers 429 past the per-person rate', async () => {
    const w = await world();
    const o = await w.org('rate');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++)
      statuses.push((await w.call(o.m1, 'POST', `/api/chat/rooms/${r.id}/join`)).status);
    expect(statuses.slice(0, 20).every((x) => x === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    // another person is not held back
    expect((await w.call(o.m2, 'POST', `/api/chat/rooms/${r.id}/join`)).status).toBe(200);
  });

  it('does not queue behind a LiveKit that hangs: a few wait, the rest are refused, then 502 at once', async () => {
    const w = await world({ joinQueue: 2, timeoutMs: 250 });
    const o = await w.org('hang');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    lk.hang = true;
    const who = [o.m1, o.m2, o.creator, o.admin];
    const results = await Promise.all(who.map((u) => w.call(u, 'POST', `/api/chat/rooms/${r.id}/join`)));
    const codes = results.map((x) => x.status).sort();
    expect(codes.filter((c) => c === 429).length).toBe(2);
    expect(codes.filter((c) => c === 502).length).toBe(2);
    // LiveKit is known unreachable now: the answer is immediate, not another timeout
    const started = Date.now();
    expect((await w.call(o.m1, 'POST', `/api/chat/rooms/${r.id}/join`)).status).toBe(502);
    expect(Date.now() - started).toBeLessThan(150);
  });

  it('forgets the place held by a token once its owner has arrived', async () => {
    const w = await world();
    const o = await w.org('pending');
    const r = await w.make(o.creator, { name: 'Pair', access: 'org', limit: 2 });
    await w.connect(o.id, r.id, o.m1);
    expect((await w.call(o.m2, 'POST', `/api/chat/rooms/${r.id}/join`)).status).toBe(200);
    const p = await w.connect(o.id, r.id, o.m2);
    lk.rooms.get(livekitRoomName(o.id, r.id))?.delete(o.m2);
    await w.hook('participant_left', livekitRoomName(o.id, r.id), { participant: p });
    expect((await w.call(o.creator, 'POST', `/api/chat/rooms/${r.id}/join`)).status).toBe(200);
  });
});

describe('the rooms event goes to those whose view changes', () => {
  const rooms = (w: Awaited<ReturnType<typeof world>>) =>
    new Set(w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'rooms').map(([u]) => u));
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));

  it('keeps a hidden room to its members and the org admins', async () => {
    const w = await world();
    const o = await w.org('audience');
    await quiet();
    w.sent.length = 0;
    const r = await w.make(o.creator, { name: 'Secret', access: 'hidden', memberIds: [o.m1] });
    await quiet();
    expect([...rooms(w)].sort()).toEqual([o.admin, o.creator, o.m1].sort());
    // someone arrives: only those who may enter
    w.sent.length = 0;
    await w.connect(o.id, r.id, o.m1);
    await quiet();
    expect([...rooms(w)].sort()).toEqual([o.admin, o.creator, o.m1].sort());
    // opened to the org: those who saw it before and everyone who sees it now
    w.sent.length = 0;
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { access: 'org' });
    await quiet();
    expect(rooms(w).has(o.m2)).toBe(true);
    // closed again: m2 saw it before, so m2 learns it is gone
    w.sent.length = 0;
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { access: 'hidden', memberIds: [o.m1] });
    await quiet();
    expect(rooms(w).has(o.m2)).toBe(true);
    w.sent.length = 0;
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${r.id}`, { name: 'Renamed' });
    await quiet();
    expect(rooms(w).has(o.m2)).toBe(false);
    expect(rooms(w).has(o.admin)).toBe(true);
  });

  it('tells those who may enter when a whole room disappears at a reading', async () => {
    const w = await world();
    const o = await w.org('vanish');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    await w.connect(o.id, r.id, o.m1);
    await quiet();
    w.sent.length = 0;
    lk.rooms.clear(); // the room ended in LiveKit and no webhook came
    await w.rooms.reconcile();
    await quiet();
    expect(rooms(w).has(o.m2)).toBe(true);
    expect((await w.list(o.m2))[0]?.participants).toEqual([]);
  });
});

describe('an honest call is never removed by a decision about another connection', () => {
  const setup = async () => {
    const sessions = new Map<string, string[]>();
    const w = await world({ sessionIds: (id) => sessions.get(id) ?? [] });
    const o = await w.org('honest');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    return { w, o, r, name: livekitRoomName(o.id, r.id), sessions };
  };
  const removed = (id: string) => lk.called('RemoveParticipant').some((c) => c.body.identity === id);

  it('keeps a call when room_finished of an earlier life of the room arrives late', async () => {
    const { w, o, r, name, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    await w.connect(o.id, r.id, o.m1, true, { s: ref('S1') });
    await w.hook('room_finished', name);
    // not dropped on the word of an event: it is still shown before and after LiveKit is read
    expect((await w.list(o.m2))[0]?.participants.map((p) => p.identity)).toEqual([o.m1]);
    await w.rooms.reconcile();
    expect((await w.list(o.m2))[0]?.participants.map((p) => p.identity)).toEqual([o.m1]);
    expect(removed(o.m1)).toBe(false);
  });

  it('leaves the connection that replaced the one a decision was taken about', async () => {
    const { w, o, r, name, sessions } = await setup();
    sessions.set(o.m1, ['S1', 'S2']);
    await w.connect(o.id, r.id, o.m1, true, { s: ref('S1') });
    // she came back on another session: LiveKit holds the new connection, no webhook came yet
    lk.add(name, o.m1, { attributes: { s: ref('S2') }, sid: 'PA_new' });
    w.deps.hub.closeSession('S1', 'Unauthorized');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(removed(o.m1)).toBe(false);
    expect(lk.rooms.get(name)?.get(o.m1)?.sid).toBe('PA_new');
    await w.rooms.reconcile();
    expect(lk.rooms.get(name)?.get(o.m1)?.sid).toBe('PA_new');
  });

  it('does not apply the end of a session to a call that began after it', async () => {
    const { w, o, name, sessions } = await setup();
    sessions.set(o.m1, ['S1', 'S2']);
    lk.delayMs = 40; // a reading is in flight when the session ends
    const reading = w.rooms.reconcile();
    w.deps.hub.closeUser(o.m1, 'S1'); // every session but S1 ended
    lk.add(name, o.m1, { attributes: { s: ref('S2') } }); // S2 is the new one, and it is open
    await reading;
    lk.delayMs = 0;
    await w.rooms.reconcile();
    await w.rooms.reconcile();
    expect(removed(o.m1)).toBe(false);
    expect(lk.rooms.get(name)?.has(o.m1)).toBe(true);
  });

  it('does not let the late arrival of an older call remove the newer one in another room', async () => {
    const { w, o, r, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    const b = await w.make(o.creator, { name: 'Other', access: 'org' });
    const nameB = livekitRoomName(o.id, b.id);
    const nameA = livekitRoomName(o.id, r.id);
    const now = Math.floor(Date.now() / 1000);
    const newer = lk.add(nameB, o.m1, { joinedAt: now, attributes: { s: ref('S1') } });
    expect((await w.hook('participant_joined', nameB, { participant: newer })).status).toBe(200);
    // the webhook of her earlier call in room A, told late
    const older = lk.add(nameA, o.m1, { joinedAt: now - 30, attributes: { s: ref('S1') } });
    await w.hook('participant_joined', nameA, { participant: older });
    await w.rooms.reconcile();
    expect(lk.rooms.get(nameB)?.has(o.m1)).toBe(true);
    expect(lk.rooms.get(nameA)?.has(o.m1)).toBe(false); // the older one is what goes
  });

  it('shows a mute within a reading even when a webhook touched the room meanwhile', async () => {
    const { w, o, r, name, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    const p = await w.connect(o.id, r.id, o.m1, true, { s: ref('S1') });
    lk.delayMs = 40;
    const reading = w.rooms.reconcile();
    const track = lk.rooms.get(name)?.get(o.m1)?.tracks[0];
    if (track) track.muted = true; // muted in the client: LiveKit sends no webhook for it
    await w.hook('track_published', name, {
      participant: p,
      track: { sid: 'TR_other', type: 'VIDEO', source: 'SCREEN_SHARE', muted: false },
    });
    await reading;
    lk.delayMs = 0;
    await w.rooms.reconcile();
    const shown = (await w.list(o.m2))[0]?.participants[0];
    expect(shown?.muted).toBe(true);
  });

  it('does not match a call that began while a session end was being served, whatever the clocks say', async () => {
    const { w, o, r, name, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    await w.connect(o.id, r.id, o.m1, true, { s: ref('S1') });
    lk.delayMs = 40;
    sessions.set(o.m1, ['S2']); // she reset her password and signed in again
    w.deps.hub.closeUser(o.m1);
    lk.add(name, o.m1, {
      attributes: { s: ref('S2') },
      sid: 'PA_new',
      joinedAt: Math.floor(Date.now() / 1000) - 5,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    lk.delayMs = 0;
    await w.rooms.reconcile();
    expect(lk.rooms.get(name)?.get(o.m1)?.sid).toBe('PA_new');
  });

  it('keeps the short period after a failed reading until one goes through', async () => {
    const w = await world({ reconcileMs: 100_000, busyMs: 30 });
    const o = await w.org('owed');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    lk.add(livekitRoomName(o.id, r.id), o.m1);
    w.rooms.start();
    await vi.waitFor(async () => expect((await w.list(o.m2))[0]?.participants).toHaveLength(1));
    lk.failing = true;
    await vi.waitFor(async () => expect((await w.list(o.m2))[0]?.participants).toHaveLength(0));
    lk.failing = false;
    await vi.waitFor(async () => expect((await w.list(o.m2))[0]?.participants).toHaveLength(1), {
      timeout: 1500,
    });
    await w.rooms.stop();
  });

  it('checks a person nobody told of when a webhook touched the room during the reading', async () => {
    const { w, o, r, name, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    const p = await w.connect(o.id, r.id, o.m1, true, { s: ref('S1') });
    lk.add(name, o.m2, { attributes: { s: ref('S9') } }); // no open session, no webhook
    lk.delayMs = 40;
    const reading = w.rooms.reconcile();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await w.hook('track_published', name, {
      participant: p,
      track: { sid: 'TR_x', type: 'VIDEO', source: 'SCREEN_SHARE', muted: false },
    });
    await reading;
    lk.delayMs = 0;
    expect(removed(o.m2)).toBe(true);
    expect(removed(o.m1)).toBe(false);
  });

  it('orders two connections dated the same second by their sid', async () => {
    const { w, o, r, sessions } = await setup();
    sessions.set(o.m1, ['S1']);
    const b = await w.make(o.creator, { name: 'Other', access: 'org' });
    const at = Math.floor(Date.now() / 1000);
    const attributes = { s: ref('S1') };
    lk.add(livekitRoomName(o.id, r.id), o.m1, { sid: 'PA_a', joinedAt: at, attributes });
    lk.add(livekitRoomName(o.id, b.id), o.m1, { sid: 'PA_b', joinedAt: at, attributes });
    await w.rooms.reconcile();
    expect(lk.rooms.get(livekitRoomName(o.id, r.id))?.has(o.m1)).toBe(false);
    expect(lk.rooms.get(livekitRoomName(o.id, b.id))?.has(o.m1)).toBe(true);
  });

  it('lowering the limit under the number of people sends nobody out', async () => {
    const { w, o, sessions } = await setup();
    const room = await w.make(o.creator, { name: 'Trio', access: 'org', limit: 3 });
    const name = livekitRoomName(o.id, room.id);
    for (const u of [o.m1, o.m2, o.admin]) {
      sessions.set(u, ['S1']);
      await w.connect(o.id, room.id, u, true, { s: ref('S1') });
    }
    await w.ok(o.creator, 'PATCH', `/api/chat/rooms/${room.id}`, { limit: 2 });
    await w.rooms.reconcile();
    expect(lk.rooms.get(name)?.size).toBe(3);
  });

  it('survives 200 random joins, leaves, sign-ins and sign-outs, with late webhooks, without removing an honest call', async () => {
    const w = await world({ sessionIds: 'real' });
    const o = await w.org('stress');
    const roomsList = [
      await w.make(o.creator, { name: 'R1', access: 'org' }),
      await w.make(o.creator, { name: 'R2', access: 'org' }),
      await w.make(o.creator, { name: 'R3', access: 'org' }),
    ];
    const users = [o.admin, o.creator, o.m1, o.m2];
    let seed = 20261222;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)] as T;
    type Sess = { cookie: string; alive: boolean };
    const sessions = new Map<string, Sess[]>(users.map((u) => [u, []]));
    type Call = { room: string; sid: string; sess: Sess };
    const calls = new Map<string, Call>(); // the current call of each user
    let sids = 0;
    const headers = (cookie: string) => ({
      cookie,
      'X-Requested-With': 'Plimail',
      'content-type': 'application/json',
    });
    const late: Array<() => unknown> = [];

    const op = async () => {
      const u = pick(users);
      const mine = sessions.get(u) as Sess[];
      const alive = mine.filter((x) => x.alive);
      const kind = rnd();
      if (kind < 0.2 || alive.length === 0) {
        w.deps.users.add(u, false);
        mine.push({ cookie: await loginCookie(w.deps, { userId: u }), alive: true });
      } else if (kind < 0.35) {
        const sess = pick(alive);
        const res = await w.app.request('/api/auth/logout', {
          method: 'POST',
          headers: headers(sess.cookie),
        });
        expect(res.status).toBe(200);
        sess.alive = false;
        const call = calls.get(u);
        if (call?.sess === sess) calls.delete(u); // its call ends with it
      } else if (kind < 0.7) {
        const sess = pick(alive);
        const room = pick(roomsList);
        const res = await w.app.request(`/api/chat/rooms/${room.id}/join`, {
          method: 'POST',
          headers: headers(sess.cookie),
        });
        if (res.status === 429) return; // the per-person rate of joins, which this run exceeds
        expect(res.status).toBe(200);
        const attributes = (verifyJwt(FAKE_SECRET, (await jsonOf(res)).token) as Row).attributes as Record<
          string,
          string
        >;
        const sid = `PA_s${String(++sids).padStart(4, '0')}`;
        const name = livekitRoomName(o.id, room.id);
        const old = calls.get(u);
        const p = lk.add(name, u, { attributes, sid });
        calls.set(u, { room: name, sid, sess });
        if (rnd() < 0.85) await w.hook('participant_joined', name, { participant: p }); // else the webhook is lost
        if (old && rnd() < 0.5) {
          // the departure of her earlier connection, told late
          late.push(() =>
            w.hook('participant_left', old.room, { participant: { sid: old.sid, identity: u } }),
          );
        }
      } else if (kind < 0.8) {
        const call = calls.get(u);
        if (call) {
          lk.rooms.get(call.room)?.delete(u);
          calls.delete(u);
          await w.hook('participant_left', call.room, { participant: { sid: call.sid, identity: u } });
        }
      } else if (kind < 0.88 && late.length > 0) {
        await (late.shift() as () => unknown)();
      } else if (kind < 0.93) {
        await w.hook('room_finished', livekitRoomName(o.id, pick(roomsList).id)); // often an earlier life, told late
      } else {
        await w.rooms.reconcile();
      }
    };
    const honest = () => {
      for (const [u, call] of calls) {
        expect(call.sess.alive).toBe(true);
        expect([u, lk.rooms.get(call.room)?.get(u)?.sid]).toEqual([u, call.sid]);
      }
    };

    for (let i = 0; i < 200; i++) {
      await op();
      await new Promise((resolve) => setTimeout(resolve, 2)); // what the events started finishes
      honest();
    }
    await w.rooms.reconcile();
    await w.rooms.reconcile();
    honest();
    // and what is not an honest call is gone: nobody stays on a session that ended
    for (const [room, people] of lk.rooms) {
      for (const [u, p] of people) {
        const call = calls.get(u);
        expect([room, u, p.sid]).toEqual([room, u, call?.sid ? p.sid : 'none']);
        expect(call?.room).toBe(room);
      }
    }
  }, 60_000);
});

describe('sound turned off (deafened)', () => {
  const setup = async () => {
    const w = await world({ sessionIds: 'real', reconcileMs: 100_000 });
    const o = await w.org('deaf');
    const r = await w.make(o.creator, { name: 'Talk', access: 'org' });
    await w.as(o.m1);
    await w.as(o.m2);
    const [mine] = await w.deps.sessions.listUser(o.m1);
    const sid = mine?.id as string;
    const url = `/api/chat/rooms/${r.id}/presence`;
    const deaf = async (who: string, value: boolean) => w.call(who, 'POST', url, { deafened: value });
    const shown = async (who = o.m2) => (await w.list(who))[0]?.participants.find((p) => p.identity === o.m1);
    return { w, o, r, sid, url, deaf, shown };
  };

  it('shows the state to the others, tells them at once, and takes it back', async () => {
    const { w, o, r, sid, deaf, shown } = await setup();
    await w.connect(o.id, r.id, o.m1, true, { s: ref(sid) });
    expect(await shown()).not.toHaveProperty('deafened');
    w.sent.length = 0;
    expect((await deaf(o.m1, true)).status).toBe(200);
    expect((await shown())?.deafened).toBe(true);
    // the event the column listens to goes to someone who may enter, outside the call as well
    await vi.waitFor(() =>
      expect(w.sent.some(([u, e]) => u === o.m2 && e.type === 'chat' && e.kind === 'rooms')).toBe(true),
    );
    expect((await deaf(o.m1, false)).status).toBe(200);
    expect(await shown()).not.toHaveProperty('deafened');
  });

  it('answers 404 for someone who is not in the room, for another session, and for a room they do not see', async () => {
    const { w, o, r, sid, deaf } = await setup();
    expect((await deaf(o.m1, true)).status).toBe(404); // nobody is in it
    // m1 is in it, but on another session than the one that asks
    await w.connect(o.id, r.id, o.m1, true, { s: ref('S-other-device') });
    expect((await deaf(o.m1, true)).status).toBe(404);
    // m2 is in it: m1 cannot say it for them
    await w.connect(o.id, r.id, o.m2, true, { s: ref(sid) });
    expect((await deaf(o.m1, true)).status).toBe(404);
    expect((await w.list(o.m1))[0]?.participants.some((p) => p.deafened)).toBe(false);
    const hidden = await w.make(o.creator, { name: 'Secret', access: 'hidden', memberIds: [] });
    const res = await w.call(o.m2, 'POST', `/api/chat/rooms/${hidden.id}/presence`, { deafened: true });
    expect(res.status).toBe(404);
    const bad = await w.call(o.m1, 'POST', `/api/chat/rooms/${r.id}/presence`, { deafened: 'yes' });
    expect(bad.status).toBe(400);
  });

  it('ends with the departure and does not come back with the next connection', async () => {
    const { w, o, r, sid, deaf, shown } = await setup();
    const name = livekitRoomName(o.id, r.id);
    const p = await w.connect(o.id, r.id, o.m1, true, { s: ref(sid) });
    await deaf(o.m1, true);
    await w.hook('participant_left', name, { participant: p });
    expect(await shown()).toBeUndefined();
    await w.connect(o.id, r.id, o.m1, true, { s: ref(sid) });
    expect(await shown()).not.toHaveProperty('deafened');
  });

  it('survives the reading of LiveKit, which only replaces what it reads', async () => {
    const { w, o, r, sid, deaf, shown } = await setup();
    await w.connect(o.id, r.id, o.m1, true, { s: ref(sid) });
    await deaf(o.m1, true);
    await w.rooms.reconcile();
    expect((await shown())?.deafened).toBe(true);
  });

  it('limits how often one person may change it', async () => {
    const { w, o, r, sid, deaf } = await setup();
    await w.connect(o.id, r.id, o.m1, true, { s: ref(sid) });
    let last = 200;
    for (let i = 0; i < 40 && last === 200; i++) last = (await deaf(o.m1, i % 2 === 0)).status;
    expect(last).toBe(429);
  });
});
