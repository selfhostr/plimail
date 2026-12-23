// The call's state machine against the mock server and the fake media (rooms/fakeEngine.ts): joining, the
// answers of the server, a manager's removal, a refused microphone, deafening, the volumes kept, and one call at a
// time.
import { ApiError } from '@plimail/client';
import { renderHook } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockRooms } from '../mocks/chatRooms.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { getActiveCall, useCallLive } from './callStore.ts';
import {
  attachShare,
  dismissNotice,
  join,
  leave,
  problemOf,
  setEngineFactory,
  setVolume,
  toggleCamera,
  toggleDeafen,
  toggleMute,
  toggleShare,
  useCall,
} from './controller.ts';
import { cue } from './cues.ts';
import { createFakeEngine } from './fakeEngine.ts';
import type { ConnectOptions, EngineEvent, RoomEngine, Snapshot } from './types.ts';

const ATELIER = fx.id(7101);
const DIRECTION = fx.id(7104);
const PAUSE = fx.id(7102);
const state = () => useCall.getState();

beforeEach(() => {
  localStorage.clear();
  mockRooms.reset();
  setEngineFactory(async () => createFakeEngine());
});
afterEach(() => {
  leave();
  localStorage.clear();
  mockRooms.reset();
});

describe('joining', () => {
  it('goes from joining to connected, with who is in the room and the caller among them', async () => {
    const done = join(ATELIER, 'Atelier');
    expect(state().phase).toBe('joining');
    expect(getActiveCall()).toEqual({ id: ATELIER, name: 'Atelier' });
    await done;
    expect(state().phase).toBe('connected');
    expect(state().people.map((p) => p.name)).toContain('Théo Rossier');
    expect(state().people.find((p) => p.local)?.muted).toBe(false);
    expect(state().micMuted).toBe(false);
  });

  it.each([
    [409, 'chat_room_full', 'full'],
    [403, 'chat_room_forbidden', 'forbidden'],
    [404, 'chat_not_found', 'gone'],
    [502, 'chat_rooms_unreachable', 'unreachable'],
    [404, 'chat_rooms_unavailable', 'unavailable'],
  ] as const)(
    'answers %s %s with the problem %s, and keeps the call to show it',
    async (status, code, problem) => {
      mockRooms.failNextJoin(status, code);
      await join(ATELIER, 'Atelier');
      expect(state().phase).toBe('failed');
      expect(state().problem).toBe(problem);
      expect(getActiveCall()?.id).toBe(ATELIER);
      leave();
      expect(getActiveCall()).toBeNull();
      expect(state().phase).toBe('idle');
    },
  );

  it('says the server is unreachable when the request never gets an answer', async () => {
    server.use(http.post('*/api/chat/rooms/:id/join', () => HttpResponse.error()));
    await join(ATELIER, 'Atelier');
    expect(state().problem).toBe('unreachable');
  });

  it('says it when the media server cannot be reached', async () => {
    setEngineFactory(async () => ({
      ...createFakeEngine(),
      connect: () => Promise.reject(new Error('no route')),
    }));
    await join(ATELIER, 'Atelier');
    expect(state().problem).toBe('unreachable');
    expect(state().phase).toBe('failed');
  });

  it('refuses a full room, a limit of 4 being the Détente one', async () => {
    for (const who of [1, 2, 3, 5]) mockRooms.come(PAUSE, fx.id(900 + who));
    await join(PAUSE, 'Détente');
    expect(state().problem).toBe('full');
  });

  it('leaves the first room when another is joined: one call at a time', async () => {
    await join(ATELIER, 'Atelier');
    await join(DIRECTION, 'Comptabilité');
    expect(state().roomId).toBe(DIRECTION);
    expect(mockRooms.currentId()).toBe(DIRECTION);
    expect(mockRooms.roster().some((p) => p.identity === fx.me.id)).toBe(true);
    await join(ATELIER, 'Atelier');
    expect(mockRooms.currentId()).toBe(ATELIER);
  });

  it('drops the answer of a join that was overtaken by a leave', async () => {
    const pending = join(ATELIER, 'Atelier');
    leave();
    await pending;
    expect(state().phase).toBe('idle');
    expect(getActiveCall()).toBeNull();
  });
});

describe('what happens in the call', () => {
  it('ends on a manager removing the caller, and says so', async () => {
    await join(ATELIER, 'Atelier');
    mockRooms.close('removed');
    expect(state().phase).toBe('failed');
    expect(state().problem).toBe('removed');
    expect(state().people).toEqual([]);
  });

  it.each(['deleted', 'otherDevice', 'lost'] as const)('ends with %s', async (reason) => {
    await join(ATELIER, 'Atelier');
    mockRooms.close(reason);
    expect(state().problem).toBe(reason);
  });

  it('follows people coming, speaking and sharing', async () => {
    await join(ATELIER, 'Atelier');
    mockRooms.come(ATELIER, fx.id(903));
    expect(state().people.map((p) => p.name)).toContain('Julien Favre');
    mockRooms.patch(fx.id(901), { speaking: true });
    expect(state().people.find((p) => p.name === 'Théo Rossier')?.speaking).toBe(true);
    mockRooms.patch(fx.id(901), { sharingScreen: true });
    expect(state().shares.map((x) => x.name)).toEqual(['Théo Rossier']);
    mockRooms.go(fx.id(901));
    expect(state().people.map((p) => p.name)).not.toContain('Théo Rossier');
  });

  it('announces who comes and goes, not who was there at the start', async () => {
    await join(ATELIER, 'Atelier');
    expect(state().announcement).toBe('');
    mockRooms.come(ATELIER, fx.id(903));
    expect(state().announcement).toContain('Julien Favre');
  });

  it('closes and opens the microphone', async () => {
    await join(ATELIER, 'Atelier');
    await toggleMute();
    expect(state().micMuted).toBe(true);
    expect(state().people.find((p) => p.local)?.muted).toBe(true);
    await toggleMute();
    expect(state().micMuted).toBe(false);
  });

  it('listens only, with a notice, when the microphone is refused or missing', async () => {
    localStorage.setItem('plimail.mock.micDenied', '1');
    await join(ATELIER, 'Atelier');
    expect(state().phase).toBe('connected');
    expect(state().notice).toBe('micDenied');
    expect(state().micMuted).toBe(true);
    dismissNotice();
    expect(state().notice).toBeNull();
    await leave();
    localStorage.removeItem('plimail.mock.micDenied');
    localStorage.setItem('plimail.mock.noMic', '1');
    await join(ATELIER, 'Atelier');
    expect(state().notice).toBe('noMic');
  });

  it('deafens: the microphone closes too, and comes back as it was', async () => {
    await join(ATELIER, 'Atelier');
    await toggleDeafen();
    expect(state().deafened).toBe(true);
    expect(state().micMuted).toBe(true);
    await toggleMute();
    expect(state().micMuted).toBe(true);
    await toggleDeafen();
    expect(state().deafened).toBe(false);
    expect(state().micMuted).toBe(false);
    await toggleMute();
    await toggleDeafen();
    await toggleDeafen();
    expect(state().micMuted).toBe(true);
  });

  it('shares and stops sharing the screen, and says a refusal', async () => {
    await join(ATELIER, 'Atelier');
    await toggleShare();
    expect(state().shares.some((x) => x.local)).toBe(true);
    await toggleShare();
    expect(state().shares).toEqual([]);
    localStorage.setItem('plimail.mock.shareDenied', '1');
    await toggleShare();
    expect(state().notice).toBe('shareDenied');
    expect(state().shares).toEqual([]);
  });

  it('shows the autoplay block and lifts it', async () => {
    localStorage.setItem('plimail.mock.playbackBlocked', '1');
    await join(ATELIER, 'Atelier');
    expect(state().playbackBlocked).toBe(true);
    const { startAudio } = await import('./controller.ts');
    await startAudio();
    expect(state().playbackBlocked).toBe(false);
  });

  it('remembers a volume per person and the devices, in this browser', async () => {
    await join(ATELIER, 'Atelier');
    setVolume(fx.id(901), 0.4);
    expect(state().prefs.volumes[fx.id(901)]).toBe(0.4);
    expect(JSON.parse(localStorage.getItem('plimail.rooms.prefs') ?? '{}').volumes[fx.id(901)]).toBe(0.4);
    leave();
    expect(state().prefs.volumes[fx.id(901)]).toBe(0.4);
  });

  it('gives a no-op detach when nobody is in a call', () => {
    expect(attachShare('x', document.createElement('video'))).toBeTypeOf('function');
  });
});

describe('problemOf', () => {
  it('is "failed" for anything it does not know', () => {
    expect(problemOf(new Error('x'))).toBe('failed');
  });

  it('is "rateLimited" for a 429, by code or by status', () => {
    expect(problemOf(new ApiError('chat.joinRoom', 429, { error: 'Slow down', code: 'rate_limited' }))).toBe(
      'rateLimited',
    );
    expect(problemOf(new ApiError('chat.joinRoom', 429, { error: 'Slow down' }))).toBe('rateLimited');
  });
});

describe('the engine contract', () => {
  it('is what the fake gives', () => {
    const e: RoomEngine = createFakeEngine();
    expect(Object.keys(e).sort()).toEqual(
      [
        'attachCamera',
        'attachShare',
        'connect',
        'disconnect',
        'setCamera',
        'setCameraDevice',
        'setDeafened',
        'setDenoise',
        'setMic',
        'setMicDevice',
        'setOutputDevice',
        'setVolume',
        'startAudio',
        'startShare',
        'stopShare',
        'subscribe',
      ].sort(),
    );
  });
});

/** An engine the test drives by hand. */
function stub() {
  const listeners = new Set<(e: EngineEvent) => void>();
  const calls = {
    mic: [] as boolean[],
    camera: [] as boolean[],
    connect: [] as ConnectOptions[],
    disconnect: 0,
  };
  const engine: RoomEngine = {
    async connect(_u, _t, o) {
      calls.connect.push(o);
    },
    disconnect() {
      calls.disconnect++;
    },
    async setMic(on) {
      calls.mic.push(on);
    },
    setDeafened() {},
    setVolume() {},
    async setMicDevice() {},
    async setDenoise() {},
    async setOutputDevice() {},
    async startShare() {},
    async stopShare() {},
    async setCamera(on) {
      calls.camera.push(on);
    },
    async setCameraDevice() {},
    attachCamera: () => () => {},
    attachShare: () => () => {},
    async startAudio() {},
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  const emit = (e: EngineEvent) => {
    for (const l of listeners) l(e);
  };
  const snap = (
    people: { id: string; muted?: boolean; local?: boolean; speaking?: boolean; camera?: string }[],
  ): Snapshot => ({
    people: people.map((p) => ({
      identity: p.id,
      name: p.id,
      local: p.local ?? false,
      muted: p.muted ?? false,
      camera: p.camera ?? null,
      speaking: p.speaking ?? false,
      sharing: false,
    })),
    shares: [],
    playbackBlocked: false,
  });
  return { engine, calls, emit, snap };
}

describe('the microphone and what the screen says of it', () => {
  it('closes a microphone found open while the screen says muted (a late permission answer)', async () => {
    const t = stub();
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    await vi.waitFor(() => expect(t.calls.mic).toEqual([true]));
    await toggleDeafen();
    expect(state().micMuted).toBe(true);
    t.calls.mic.length = 0;
    // The prompt is answered: the microphone is open in the room although the screen says muted.
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true, muted: false }]) });
    expect(t.calls.mic).toEqual([false]);
    expect(state().micMuted).toBe(true);
  });

  it('does not show muted while the first opening waits on the prompt', async () => {
    const t = stub();
    let answer: () => void = () => {};
    t.engine.setMic = (on) => {
      t.calls.mic.push(on);
      return new Promise<void>((r) => {
        answer = r;
      });
    };
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true, muted: true }]) });
    expect(state().micMuted).toBe(false);
    answer();
    await vi.waitFor(() => expect(state().micMuted).toBe(true));
  });

  it('follows a manager closing the microphone, and only that', async () => {
    const t = stub();
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    await vi.waitFor(() => expect(t.calls.mic).toEqual([true]));
    await new Promise((r) => setTimeout(r, 0));
    // A snapshot with the microphone closed is not a decision.
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true, muted: true }]) });
    expect(state().micMuted).toBe(false);
    t.emit({ type: 'micClosed' });
    expect(state().micMuted).toBe(true);
  });

  it('keeps the wish through a full reconnection, whatever the snapshots say on the way', async () => {
    for (const wanted of ['open', 'muted'] as const) {
      const t = stub();
      setEngineFactory(async () => t.engine);
      await join(ATELIER, 'Atelier');
      await vi.waitFor(() => expect(t.calls.mic).toEqual([true]));
      await new Promise((r) => setTimeout(r, 0));
      if (wanted === 'muted') await toggleMute();
      t.calls.mic.length = 0;
      const open = wanted === 'open';
      const me = (muted: boolean) => t.snap([{ id: 'me', local: true, muted }]);
      // LiveKit's order: Reconnecting, tracks unpublished, tracks published again, Reconnected.
      t.emit({ type: 'state', state: 'reconnecting' });
      t.emit({ type: 'snapshot', snapshot: me(true) });
      t.emit({ type: 'snapshot', snapshot: me(!open) });
      t.emit({ type: 'state', state: 'connected' });
      t.emit({ type: 'snapshot', snapshot: me(!open) });
      expect(state().micMuted).toBe(!open);
      expect(t.calls.mic).toEqual([]);
      leave();
    }
  });

  it('has the camera off at a join, shows the wish while the browser asks, then what the camera does', async () => {
    const t = stub();
    let answer: () => void = () => {};
    t.engine.setCamera = (on) => {
      t.calls.camera.push(on);
      return new Promise<void>((r) => {
        answer = r;
      });
    };
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    expect(state().camera).toBe(false);
    expect(t.calls.camera).toEqual([]);
    const me = (camera?: string) => t.snap([{ id: 'me', local: true, ...(camera && { camera }) }]);
    const asked = toggleCamera();
    t.emit({ type: 'snapshot', snapshot: me() });
    expect(state().camera).toBe(true);
    // Refused: the button says off again.
    answer();
    await asked;
    expect(state().camera).toBe(false);
    const again = toggleCamera();
    t.emit({ type: 'snapshot', snapshot: me('TR_1') });
    answer();
    await again;
    expect(state().camera).toBe(true);
    // Unplugged.
    t.emit({ type: 'snapshot', snapshot: me() });
    expect(state().camera).toBe(false);
    // Another call does not open it by itself.
    await join(ATELIER, 'Atelier');
    expect(state().camera).toBe(false);
    expect(t.calls.camera).toEqual([true, true]);
  });

  it('keeps a deafened person deafened through a reconnection', async () => {
    const t = stub();
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    await toggleDeafen();
    t.emit({ type: 'state', state: 'reconnecting' });
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true, muted: true }]) });
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true, muted: false }]) });
    t.emit({ type: 'state', state: 'connected' });
    expect(state().deafened).toBe(true);
    expect(state().micMuted).toBe(true);
  });

  it('gives the saved volumes to the engine at connection, and asks for the microphone only after', async () => {
    setVolume('bob', 0.2);
    const t = stub();
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    expect(t.calls.connect[0]?.volumes).toMatchObject({ bob: 0.2 });
    expect(t.calls.connect.length).toBe(1);
  });
});

describe('why a call was closed as "removed"', () => {
  const rooms = (body: Record<string, unknown>) =>
    server.use(http.get('*/api/chat/rooms', () => HttpResponse.json(body)));
  const room = (id: string, over: Record<string, unknown> = {}, who: string[] = []) => ({
    id,
    name: id,
    access: 'org',
    limit: null,
    createdBy: null,
    canJoin: true,
    canManage: false,
    memberIds: [],
    participants: who.map((w) => ({
      identity: w,
      kind: 'member',
      userId: w,
      name: w,
      joinedAt: '2026-01-01T00:00:00Z',
      muted: false,
      sharingScreen: false,
      camera: false,
    })),
    ...over,
  });

  async function removed() {
    const t = stub();
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    t.emit({ type: 'closed', reason: 'removed' });
  }

  it('is "deleted" when the room is no longer listed', async () => {
    rooms({ rooms: [] });
    await removed();
    await vi.waitFor(() => expect(state().problem).toBe('deleted'));
  });

  it('explains a lost connection the same way: a deleted room is never an unreachable server', async () => {
    rooms({ rooms: [] });
    const t = stub();
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    t.emit({ type: 'closed', reason: 'lost' });
    await vi.waitFor(() => expect(state().problem).toBe('deleted'));
    leave();
    rooms({ rooms: [room(ATELIER)] });
    await join(ATELIER, 'Atelier');
    t.emit({ type: 'closed', reason: 'lost' });
    await new Promise((r) => setTimeout(r, 20));
    expect(state().problem).toBe('lost');
  });

  it('says the room is gone when it was deleted between the token and the connection', async () => {
    rooms({ rooms: [] });
    setEngineFactory(async () => ({
      ...stub().engine,
      connect: () => Promise.reject(new Error('room not found')),
    }));
    await join(ATELIER, 'Atelier');
    expect(state().problem).toBe('gone');
  });

  it('keeps "unreachable" for a media server that does not answer', async () => {
    rooms({ rooms: [room(ATELIER)] });
    setEngineFactory(async () => ({ ...stub().engine, connect: () => Promise.reject(new Error('timeout')) }));
    await join(ATELIER, 'Atelier');
    expect(state().problem).toBe('unreachable');
  });

  it('is "forbidden" when the access is lost', async () => {
    rooms({ rooms: [room(ATELIER, { canJoin: false })] });
    await removed();
    await vi.waitFor(() => expect(state().problem).toBe('forbidden'));
  });

  it('is "otherDevice" when the person is in another room', async () => {
    rooms({ rooms: [room(ATELIER), room(PAUSE, {}, [fx.me.id])] });
    await removed();
    await vi.waitFor(() => expect(state().problem).toBe('otherDevice'));
  });

  it('becomes "otherDevice" when the server lists the person in the other room a moment later', async () => {
    rooms({ rooms: [room(ATELIER), room(PAUSE)] });
    await removed();
    await vi.waitFor(() => expect(state().problem).toBe('removed'));
    rooms({ rooms: [room(ATELIER), room(PAUSE, {}, [fx.me.id])] });
    await vi.waitFor(() => expect(state().problem).toBe('otherDevice'), { timeout: 3000 });
  });

  it('stays "removed" for a manager, and when the question fails', async () => {
    rooms({ rooms: [room(ATELIER)] });
    await removed();
    await vi.waitFor(() => expect(state().problem).toBe('removed'));
    leave();
    server.use(http.get('*/api/chat/rooms', () => HttpResponse.error()));
    await removed();
    await new Promise((r) => setTimeout(r, 20));
    expect(state().problem).toBe('removed');
  });
});

describe('snapshots', () => {
  it('keeps the objects of the people who did not change, so that one ring moves one tile', async () => {
    const t = stub();
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true }, { id: 'a' }]) });
    const before = state().people;
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true }, { id: 'a' }]) });
    expect(state().people).toBe(before);
    t.emit({
      type: 'snapshot',
      snapshot: t.snap([
        { id: 'me', local: true },
        { id: 'a', speaking: true },
      ]),
    });
    expect(state().people).not.toBe(before);
    expect(state().people[0]).toBe(before[0]);
    expect(state().people[1]?.speaking).toBe(true);
  });
});

describe('sounds, the page, and the idle lock', () => {
  it('makes one sound for a whole room coming back after a reconnection', async () => {
    const t = stub();
    setEngineFactory(async () => t.engine);
    await join(ATELIER, 'Atelier');
    const join1 = vi.spyOn(cue, 'join');
    const leave1 = vi.spyOn(cue, 'leave');
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true }, { id: 'a' }, { id: 'b' }]) });
    join1.mockClear();
    leave1.mockClear();
    t.emit({ type: 'state', state: 'reconnecting' });
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true }]) });
    t.emit({ type: 'state', state: 'connected' });
    t.emit({ type: 'snapshot', snapshot: t.snap([{ id: 'me', local: true }, { id: 'a' }, { id: 'b' }]) });
    expect(join1).not.toHaveBeenCalled();
    expect(leave1).not.toHaveBeenCalled();
    // Later, in the quiet of the call.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 10_000);
    // Two people arriving together: one sound.
    t.emit({
      type: 'snapshot',
      snapshot: t.snap([{ id: 'me', local: true }, { id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]),
    });
    expect(join1).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('leaves when the page is hidden for good', async () => {
    await join(ATELIER, 'Atelier');
    window.dispatchEvent(new Event('pagehide'));
    expect(state().phase).toBe('idle');
    expect(getActiveCall()).toBeNull();
  });

  it('holds the idle lock only while a call runs, and frees it on every way a call ends', async () => {
    const live = () => renderHook(() => useCallLive()).result.current;
    expect(live()).toBe(false);
    await join(ATELIER, 'Atelier');
    expect(live()).toBe(true);
    leave();
    expect(live()).toBe(false);
    // A refused join.
    mockRooms.failNextJoin(409, 'chat_room_full');
    await join(ATELIER, 'Atelier');
    expect(live()).toBe(false);
    leave();
    // A media server that cannot be reached.
    setEngineFactory(async () => ({ ...createFakeEngine(), connect: () => Promise.reject(new Error('x')) }));
    await join(ATELIER, 'Atelier');
    expect(live()).toBe(false);
    leave();
    // A manager closing the call, and an engine that cannot even be created.
    setEngineFactory(async () => createFakeEngine());
    await join(ATELIER, 'Atelier');
    expect(live()).toBe(true);
    mockRooms.close('removed');
    expect(live()).toBe(false);
    leave();
    setEngineFactory(() => Promise.reject(new Error('chunk')));
    await join(ATELIER, 'Atelier');
    expect(live()).toBe(false);
  });
});
