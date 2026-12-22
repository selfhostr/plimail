// The call's state machine against the mock server and the fake media (rooms/fakeEngine.ts): joining, the
// answers of the server, a manager's removal, a refused microphone, deafening, the volumes kept, and one call at a
// time.
import { ApiError } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRooms } from '../mocks/chatRooms.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { getActiveCall } from './callStore.ts';
import {
  attachShare,
  dismissNotice,
  join,
  leave,
  problemOf,
  setEngineFactory,
  setVolume,
  toggleDeafen,
  toggleMute,
  toggleShare,
  useCall,
} from './controller.ts';
import { createFakeEngine } from './fakeEngine.ts';
import type { RoomEngine } from './types.ts';

const ATELIER = fx.id(7101);
const PAUSE = fx.id(7102);
const DIRECTION = fx.id(7104);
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
        'attachShare',
        'connect',
        'disconnect',
        'setDeafened',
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
