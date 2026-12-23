// The voice rooms' mock server (specs/api/chat-rooms.md), in memory, with the fake media of the mock build
// (rooms/fakeEngine.ts reads who is in the room from here). `window.__mockRooms` drives it from a scenario:
// people coming, leaving, speaking, muting, sharing, a manager removing the caller, and the next join failing.
// `localStorage['plimail.mock.roomsOff']` = `1` (or `__mockNoRooms`) is a server without LiveKit.
import { route } from '@plimail/client';
import type { ChatRoom, ChatRoomAccess, ChatRoomParticipant } from '@plimail/contract';
import { chatState } from './chat.ts';
import * as fx from './fixtures.ts';
import { body, fail, mockRoute } from './settings/route.ts';

const rid = (n: number) => fx.id(7100 + n);
const uid = (n: number) => fx.id(900 + n);

export type Live = ChatRoomParticipant & { speaking: boolean };
type MockRoom = {
  id: string;
  name: string;
  access: ChatRoomAccess;
  limit: number | null;
  createdBy: string | null;
  memberIds: string[];
  people: Live[];
  /** The caller took it off their list. */
  hidden?: boolean;
};
export type RoomsEvent =
  | { type: 'roster' }
  | { type: 'closed'; reason: 'removed' | 'deleted' | 'otherDevice' | 'lost' };

let rooms: MockRoom[] = [];
let meIn: string | null = null;
let nextJoinFails: { status: number; code: string } | null = null;
let counter = 0;
const listeners = new Set<(e: RoomsEvent) => void>();

const live = (userId: string, muted: boolean, sharing = false): Live => {
  const p = chatState.people().find((x) => x.id === userId);
  return {
    identity: userId,
    kind: 'member',
    userId,
    name: p ? (p.displayName ?? p.username) : userId,
    joinedAt: new Date(Date.now() - 60_000).toISOString(),
    muted,
    sharingScreen: sharing,
    camera: false,
    speaking: false,
  };
};

function seedRooms() {
  rooms = [
    {
      id: rid(1),
      name: 'Atelier',
      access: 'org',
      limit: null,
      createdBy: uid(1),
      memberIds: [],
      people: [live(uid(1), false), live(uid(2), true)],
    },
    {
      id: rid(2),
      name: 'Détente',
      access: 'org',
      limit: 4,
      createdBy: fx.me.id,
      memberIds: [],
      people: [],
    },
    {
      id: rid(3),
      name: 'Direction',
      access: 'members',
      limit: null,
      createdBy: uid(3),
      memberIds: [uid(3), uid(2)],
      people: [live(uid(3), false)],
    },
    {
      id: rid(4),
      name: 'Comptabilité',
      access: 'hidden',
      limit: null,
      createdBy: uid(2),
      memberIds: [uid(2), fx.me.id],
      people: [],
    },
  ];
  meIn = null;
  nextJoinFails = null;
}
seedRooms();

const emit = (e: RoomsEvent) => {
  for (const l of listeners) l(e);
};
const changed = () => chatState.send(JSON.stringify({ type: 'chat', kind: 'rooms' }));

const isMine = (r: MockRoom) => r.createdBy === fx.me.id || chatState.isAdmin();
const mayEnter = (r: MockRoom) => r.access === 'org' || r.memberIds.includes(fx.me.id);
const sees = (r: MockRoom) => r.access !== 'hidden' || r.memberIds.includes(fx.me.id) || chatState.isAdmin();

function render(r: MockRoom): ChatRoom {
  const canJoin = mayEnter(r);
  return {
    id: r.id,
    name: r.name,
    access: r.access,
    limit: r.limit,
    createdBy: r.createdBy,
    canJoin,
    canManage: isMine(r),
    memberIds: r.access === 'org' || !canJoin ? [] : r.memberIds,
    participants: canJoin ? r.people.map(({ speaking: _s, ...p }) => p) : [],
    hidden: r.hidden === true,
  };
}

const find = (id: unknown) => rooms.find((r) => r.id === id);
const notFound = () => fail(404, 'Not found', { code: 'chat_not_found' });

function leaveAll(userId: string) {
  for (const r of rooms) r.people = r.people.filter((p) => p.identity !== userId);
}

export const mockRooms = {
  /** The people of the room the caller is in (the fake media reads this). */
  roster: (): Live[] => find(meIn)?.people ?? [],
  currentId: () => meIn,
  listen(fn: (e: RoomsEvent) => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** The caller closes the microphone or shares: the room's roster says so. */
  setMine(patch: Partial<Pick<Live, 'muted' | 'sharingScreen' | 'camera'>>) {
    const me = find(meIn)?.people.find((p) => p.identity === fx.me.id);
    if (!me) return;
    Object.assign(me, patch);
    emit({ type: 'roster' });
    changed();
  },
  left() {
    if (!meIn) return;
    leaveAll(fx.me.id);
    meIn = null;
    changed();
  },
  /** Someone of the organisation comes into a room. */
  come(room: string, userId: string, muted = false, sharing = false) {
    const r = rooms.find((x) => x.name === room || x.id === room);
    if (!r) return;
    leaveAll(userId);
    r.people.push(live(userId, muted, sharing));
    emit({ type: 'roster' });
    changed();
  },
  /** A bot comes into a room (never in a room's `limit`), with what its tile says. */
  comeBot(room: string, botId: string, name: string, status: Live['status'] = null) {
    const r = rooms.find((x) => x.name === room || x.id === room);
    if (!r) return;
    leaveAll(`bot:${botId}`);
    r.people.push({
      identity: `bot:${botId}`,
      kind: 'bot',
      userId: null,
      name,
      joinedAt: new Date().toISOString(),
      muted: false,
      sharingScreen: false,
      camera: false,
      status,
      speaking: false,
    });
    emit({ type: 'roster' });
    changed();
  },
  go(userId: string) {
    leaveAll(userId);
    emit({ type: 'roster' });
    changed();
  },
  patch(userId: string, patch: Partial<Live>) {
    for (const r of rooms) for (const p of r.people) if (p.identity === userId) Object.assign(p, patch);
    emit({ type: 'roster' });
    changed();
  },
  /** A manager takes the caller out, the room is deleted, or the caller entered from another device. */
  close(reason: 'removed' | 'deleted' | 'otherDevice' | 'lost') {
    mockRooms.left();
    emit({ type: 'closed', reason });
  },
  /** The next join answers with this error. */
  failNextJoin(status: number, code: string) {
    nextJoinFails = { status, code };
  },
  reset() {
    seedRooms();
  },
};

if (typeof window !== 'undefined') (window as unknown as { __mockRooms: unknown }).__mockRooms = mockRooms;

const off = () => {
  const g = globalThis as { __mockNoRooms?: boolean };
  if (g.__mockNoRooms || chatState.off()) return true;
  try {
    return globalThis.localStorage?.getItem('plimail.mock.roomsOff') === '1';
  } catch {
    return false;
  }
};
const unavailable = () => fail(404, 'Voice rooms are not set up', { code: 'chat_rooms_unavailable' });
const clash = (name: string, except?: string) =>
  rooms.some((r) => r.id !== except && r.name.toLowerCase() === name.trim().toLowerCase());

export const chatRoomsHandlers = [
  mockRoute(route('chat.rooms'), () =>
    off()
      ? unavailable()
      : {
          rooms: rooms
            .filter(sees)
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(render),
        },
  ),
  mockRoute(route('chat.createRoom'), async ({ request }) => {
    if (off()) return unavailable();
    const b = await body<{
      name: string;
      access: ChatRoomAccess;
      memberIds?: string[];
      limit?: number | null;
    }>(request);
    if (clash(b.name)) return fail(409, 'Exists', { code: 'chat_room_exists' });
    const r: MockRoom = {
      id: fx.id(7200 + ++counter),
      name: b.name.trim(),
      access: b.access,
      limit: b.limit ?? null,
      createdBy: fx.me.id,
      memberIds:
        b.access === 'org' ? [] : [...new Set([fx.me.id, ...(b.memberIds ?? []), ...chatState.adminIds()])],
      people: [],
    };
    rooms.push(r);
    changed();
    return Response.json({ room: render(r) }, { status: 201 });
  }),
  mockRoute(route('chat.setRoomSettings'), async ({ request, params }) => {
    const r = find(params.id);
    if (off()) return unavailable();
    if (!r || !sees(r)) return notFound();
    r.hidden = (await body<{ hidden: boolean }>(request)).hidden;
    changed();
    return { settings: { hidden: r.hidden } };
  }),
  mockRoute(route('chat.updateRoom'), async ({ request, params }) => {
    const r = find(params.id);
    if (off()) return unavailable();
    if (!r || !sees(r)) return notFound();
    if (!isMine(r)) return fail(403, 'Forbidden', { code: 'chat_room_manager_required' });
    const b = await body<{
      name?: string;
      access?: ChatRoomAccess;
      memberIds?: string[];
      limit?: number | null;
    }>(request);
    if (b.name !== undefined && clash(b.name, r.id)) return fail(409, 'Exists', { code: 'chat_room_exists' });
    if (b.name !== undefined) r.name = b.name.trim();
    if (b.access) r.access = b.access;
    if (b.limit !== undefined) r.limit = b.limit;
    if (b.memberIds) r.memberIds = [...new Set([...b.memberIds, ...chatState.adminIds()])];
    if (r.access !== 'org' && r.createdBy && !r.memberIds.includes(r.createdBy))
      r.memberIds.push(r.createdBy);
    changed();
    return { room: render(r) };
  }),
  mockRoute(route('chat.deleteRoom'), ({ params }) => {
    const r = find(params.id);
    if (off()) return unavailable();
    if (!r || !sees(r)) return notFound();
    if (!isMine(r)) return fail(403, 'Forbidden', { code: 'chat_room_manager_required' });
    if (meIn === r.id) mockRooms.close('deleted');
    rooms = rooms.filter((x) => x !== r);
    changed();
    return { ok: true };
  }),
  mockRoute(route('chat.joinRoom'), ({ params }) => {
    if (off()) return unavailable();
    const r = find(params.id);
    if (!r || !sees(r)) return notFound();
    if (nextJoinFails) {
      const f = nextJoinFails;
      nextJoinFails = null;
      return fail(f.status, 'Failed', { code: f.code });
    }
    if (!mayEnter(r)) return fail(403, 'Forbidden', { code: 'chat_room_forbidden' });
    const others = r.people.filter((p) => p.identity !== fx.me.id).length;
    if (r.limit !== null && others >= r.limit) return fail(409, 'Full', { code: 'chat_room_full' });
    leaveAll(fx.me.id);
    r.people.push(live(fx.me.id, false));
    meIn = r.id;
    changed();
    return { url: 'wss://mock.invalid', token: 'mock-token', identity: fx.me.id };
  }),
  mockRoute(route('chat.muteRoomParticipant'), ({ params }) => {
    const r = find(params.id);
    if (!r || !sees(r)) return notFound();
    if (!isMine(r)) return fail(403, 'Forbidden', { code: 'chat_room_manager_required' });
    const p = r.people.find((x) => x.identity === params.identity);
    if (!p) return notFound();
    p.muted = true;
    emit({ type: 'roster' });
    changed();
    return { ok: true };
  }),
  mockRoute(route('chat.roomPresence'), async ({ params, request }) => {
    const b = await body<{ deafened: boolean }>(request);
    const r = find(params.id);
    if (!r || !sees(r) || meIn !== r.id) return notFound();
    const me = r.people.find((x) => x.identity === fx.me.id);
    if (!me) return notFound();
    me.deafened = b.deafened ? true : undefined;
    emit({ type: 'roster' });
    changed();
    return { ok: true };
  }),
  mockRoute(route('chat.removeRoomParticipant'), ({ params }) => {
    const r = find(params.id);
    if (!r || !sees(r)) return notFound();
    if (!isMine(r)) return fail(403, 'Forbidden', { code: 'chat_room_manager_required' });
    if (!r.people.some((x) => x.identity === params.identity)) return notFound();
    if (params.identity === fx.me.id) mockRooms.close('removed');
    else mockRooms.go(String(params.identity));
    return { ok: true };
  }),
];
