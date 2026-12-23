// The livekit engine against a fake `Room`: the microphone's wanted state against late permission answers, the
// default devices, the volumes, the disconnection reasons, a screen picked after leaving, and the own track-to-element
// map. The fake Room is the only thing replaced: the engine's own code runs.
import { DisconnectReason, LocalAudioTrack, RoomEvent } from 'livekit-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineEvent } from './types.ts';

type Handler = (...args: unknown[]) => void;
type Deferred = { resolve: () => void; reject: (e: Error) => void };

const h = vi.hoisted(() => {
  const state = {
    rooms: [] as unknown[],
    options: [] as Record<string, unknown>[],
  };
  return state;
});

vi.mock('livekit-client', async (orig) => {
  const real = await orig<typeof import('livekit-client')>();
  class FakeRoom {
    handlers = new Map<string, Handler[]>();
    state = 'disconnected';
    canPlaybackAudio = true;
    remoteParticipants = new Map<string, FakeRemote>();
    micOpen = false;
    micCalls: boolean[] = [];
    micPending: Deferred[] = [];
    micFailWith: Error | null = null;
    switches: unknown[][] = [];
    switchFails = 0;
    connectResult: Deferred | null = null;
    screenResult: Deferred | null = null;
    published: unknown[] = [];
    localParticipant: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      h.options.push(options);
      h.rooms.push(this);
      const room = this;
      this.localParticipant = {
        identity: 'me',
        name: 'Me',
        isSpeaking: false,
        isScreenShareEnabled: false,
        get isMicrophoneEnabled() {
          return room.micOpen;
        },
        trackPublications: new Map<string, { track?: { stop: () => void } }>(),
        getTrackPublication: () => undefined,
        setMicrophoneEnabled: (on: boolean) => {
          room.micCalls.push(on);
          return new Promise<void>((resolve, reject) => {
            const done = () => {
              if (room.micFailWith) return reject(room.micFailWith);
              room.micOpen = on;
              resolve();
            };
            if (room.micPending.length === 0 && !room.holdMic) return done();
            room.micPending.push({
              resolve: done,
              reject: (e) => reject(e),
            });
          });
        },
        createScreenTracks: () =>
          new Promise<unknown[]>((resolve) => {
            room.screenResult = { resolve: () => resolve(room.screenTracks), reject: () => {} };
          }),
        publishTrack: async (t: unknown) => {
          room.published.push(t);
        },
        unpublishTrack: async () => {},
        setScreenShareEnabled: async () => {},
      };
    }
    holdMic = false;
    screenTracks: {
      stop: ReturnType<typeof vi.fn>;
      kind: string;
      source: string;
      mediaStreamTrack: EventTarget;
    }[] = [];
    on(event: string, fn: Handler) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]);
      return this;
    }
    fire(event: string, ...args: unknown[]) {
      for (const fn of this.handlers.get(event) ?? []) fn(...args);
    }
    connect() {
      return new Promise<void>((resolve, reject) => {
        this.connectResult = {
          resolve: () => {
            this.state = 'connected';
            resolve();
          },
          reject,
        };
      });
    }
    async disconnect() {
      this.state = 'disconnected';
    }
    async switchActiveDevice(...args: unknown[]) {
      this.switches.push(args);
      if (this.switchFails > 0) {
        this.switchFails--;
        throw Object.assign(new Error('x'), { name: 'OverconstrainedError' });
      }
    }
    async startAudio() {}
  }
  class FakeRemote {
    volumes: [number, unknown][] = [];
    identity: string;
    constructor(identity: string) {
      this.identity = identity;
    }
    name = '';
    isSpeaking = false;
    isMicrophoneEnabled = true;
    isScreenShareEnabled = false;
    getTrackPublication() {
      return undefined;
    }
    setVolume(v: number, source: unknown) {
      this.volumes.push([v, source]);
    }
  }
  (globalThis as { __FakeRemote?: unknown }).__FakeRemote = FakeRemote;
  return { ...real, Room: FakeRoom };
});

const d = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('./denoise.ts', () => ({ createDenoiser: d.create }));

import { createLivekitEngine } from './livekitEngine.ts';

type FR = {
  micOpen: boolean;
  micCalls: boolean[];
  micPending: Deferred[];
  holdMic: boolean;
  micFailWith: Error | null;
  switches: unknown[][];
  switchFails: number;
  connectResult: Deferred;
  screenResult: Deferred | null;
  screenTracks: {
    stop: ReturnType<typeof vi.fn>;
    kind: string;
    source: string;
    mediaStreamTrack: EventTarget;
  }[];
  published: unknown[];
  remoteParticipants: Map<string, { volumes: [number, unknown][] }>;
  fire(event: string, ...args: unknown[]): void;
  state: string;
};
const fake = (): FR => h.rooms.at(-1) as FR;

async function connected(volumes: Record<string, number> = {}) {
  const engine = createLivekitEngine();
  const events: EngineEvent[] = [];
  engine.subscribe((e) => events.push(e));
  const done = engine.connect('wss://x', 't', {
    micId: null,
    camId: null,
    outId: null,
    denoise: true,
    volumes,
  });
  fake().connectResult.resolve();
  await done;
  return { engine, events };
}

beforeEach(() => {
  d.create
    .mockReset()
    .mockResolvedValue({ context: {}, close: () => {}, processor: () => ({ name: 'test' }) });
  h.rooms.length = 0;
  h.options.length = 0;
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('the microphone, against permission prompts answered late', () => {
  it('closes at once when muted while the prompt is open, then allowed', async () => {
    const { engine } = await connected();
    fake().holdMic = true;
    const opening = engine.setMic(true);
    // The browser's prompt is open: the opening is in flight.
    await vi.waitFor(() => expect(fake().micCalls).toEqual([true]));
    const closing = engine.setMic(false);
    expect(fake().micOpen).toBe(false);
    // The person allows the microphone; every later change the browser answers at once.
    fake().holdMic = false;
    fake().micPending.shift()?.resolve();
    await Promise.all([opening, closing]);
    expect(fake().micOpen).toBe(false);
    expect(fake().micCalls).toEqual([true, false]);
  });

  it('keeps the last wish through any order of asks (open, close, open, close)', async () => {
    const { engine } = await connected();
    fake().holdMic = true;
    const asks = [engine.setMic(true), engine.setMic(false), engine.setMic(true), engine.setMic(false)];
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
      fake().micPending.shift()?.resolve();
    }
    await Promise.all(asks);
    expect(fake().micOpen).toBe(false);
  });

  it('keeps it open when the last wish is open', async () => {
    const { engine } = await connected();
    fake().holdMic = true;
    const asks = [engine.setMic(false), engine.setMic(true)];
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
      fake().micPending.shift()?.resolve();
    }
    await Promise.all(asks);
    expect(fake().micOpen).toBe(true);
  });

  it('says a refused microphone and wants it closed after', async () => {
    const { engine, events } = await connected();
    fake().micFailWith = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    await engine.setMic(true);
    expect(events).toContainEqual({ type: 'notice', notice: 'micDenied' });
    expect(fake().micOpen).toBe(false);
    fake().micFailWith = null;
    await engine.setMic(false);
    expect(fake().micOpen).toBe(false);
  });
});

describe('leaving while the microphone prompt is open', () => {
  it('stops the microphone that the late answer opens', async () => {
    const { engine } = await connected();
    const room = fake() as FR & { localParticipant: { trackPublications: Map<string, unknown> } };
    room.holdMic = true;
    const opening = engine.setMic(true);
    await vi.waitFor(() => expect(room.micPending).toHaveLength(1));
    engine.disconnect();
    const stop = vi.fn();
    // The browser answers after the person left, and the track lands in the publications.
    room.localParticipant.trackPublications.set('mic', { track: { stop } });
    room.micPending[0]?.resolve();
    await opening;
    expect(stop).toHaveBeenCalled();
  });
});

describe('a full reconnection, in LiveKit order', () => {
  /** Reconnecting, tracks unpublished, tracks published again, Reconnected, then the track reported muted. */
  function fullReconnect(r: FR & { localParticipant: unknown }) {
    r.fire(RoomEvent.Reconnecting);
    r.micOpen = false;
    r.fire(RoomEvent.LocalTrackUnpublished);
    r.micOpen = true;
    r.fire(RoomEvent.LocalTrackPublished, { source: 'microphone' });
  }
  const mutedEvent = (r: FR & { localParticipant: unknown }) =>
    r.fire(RoomEvent.TrackMuted, { source: 'microphone' }, r.localParticipant);

  it('brings an open microphone back open, and tells nobody it was closed', async () => {
    const { engine, events } = await connected();
    await engine.setMic(true);
    const r = fake() as FR & { localParticipant: unknown };
    fullReconnect(r);
    r.fire(RoomEvent.Reconnected);
    r.micOpen = false; // the republished track is reported muted
    mutedEvent(r);
    await vi.waitFor(() => expect(r.micOpen).toBe(true));
    expect(events.filter((e) => e.type === 'micClosed')).toEqual([]);
  });

  it('leaves a closed microphone closed', async () => {
    const { engine, events } = await connected();
    await engine.setMic(true);
    await engine.setMic(false);
    const r = fake() as FR & { localParticipant: unknown };
    r.micCalls.length = 0;
    r.fire(RoomEvent.Reconnecting);
    r.fire(RoomEvent.Reconnected);
    mutedEvent(r);
    await new Promise((res) => setTimeout(res, 0));
    expect(r.micOpen).toBe(false);
    expect(r.micCalls.every((c) => c === false)).toBe(true);
    expect(events.filter((e) => e.type === 'micClosed')).toEqual([]);
  });

  it('still tells a manager closing the microphone, and does not reopen it', async () => {
    const { engine, events } = await connected();
    await engine.setMic(true);
    const r = fake() as FR & { localParticipant: unknown };
    // Well after any reconnection.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
    r.micOpen = false;
    mutedEvent(r);
    vi.useRealTimers();
    expect(events).toContainEqual({ type: 'micClosed' });
    await new Promise((res) => setTimeout(res, 0));
    expect(r.micOpen).toBe(false);
  });
});

describe('devices', () => {
  it('asks the default microphone not exactly, a chosen one exactly', async () => {
    const { engine } = await connected();
    await engine.setMicDevice(null);
    await engine.setMicDevice('abc');
    expect(fake().switches).toEqual([
      ['audioinput', 'default', false],
      ['audioinput', 'abc', true],
    ]);
  });

  it('asks the default output with an empty id', async () => {
    const { engine } = await connected();
    await engine.setOutputDevice(null);
    expect(fake().switches).toEqual([['audiooutput', '', false]]);
  });

  it('puts the previous microphone back, and says so, when the new one fails', async () => {
    const { engine, events } = await connected();
    await engine.setMicDevice('first');
    fake().switchFails = 1;
    await engine.setMicDevice('second');
    expect(events).toContainEqual({ type: 'notice', notice: 'noMic' });
    expect(fake().switches.at(-1)).toEqual(['audioinput', 'first', false]);
  });
});

describe('volumes', () => {
  it('applies the saved ones when someone is heard, before any microphone', async () => {
    const { events } = await connected({ bob: 0.3 });
    expect(events.length).toBeGreaterThan(0);
    const Remote = (globalThis as { __FakeRemote?: new (id: string) => { volumes: [number, unknown][] } })
      .__FakeRemote;
    const bob = new (Remote as NonNullable<typeof Remote>)('bob');
    fake().fire(RoomEvent.ParticipantConnected, bob);
    expect(bob.volumes[0]?.[0]).toBe(0.3);
    expect(fake().micCalls).toEqual([]);
  });

  it('applies them again once the sound is started (the Web Audio mix of iPhone and iPad)', async () => {
    const { engine } = await connected({ bob: 0.3 });
    const Remote = (globalThis as { __FakeRemote?: new (id: string) => { volumes: [number, unknown][] } })
      .__FakeRemote;
    const bob = new (Remote as NonNullable<typeof Remote>)('bob');
    fake().remoteParticipants.set('bob', bob);
    await engine.startAudio();
    expect(bob.volumes.length).toBeGreaterThan(0);
    expect(bob.volumes.at(-1)?.[0]).toBe(0.3);
  });

  it('mixes through Web Audio on an iPhone, and not elsewhere', async () => {
    const ua = vi.spyOn(navigator, 'userAgent', 'get');
    ua.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
    createLivekitEngine();
    expect(h.options.at(-1)?.webAudioMix).toBe(true);
    ua.mockReturnValue('Mozilla/5.0 (X11; Linux x86_64) Chrome/120');
    createLivekitEngine();
    expect(h.options.at(-1)?.webAudioMix).toBe(false);
    ua.mockRestore();
  });
});

describe('disconnections', () => {
  it('ignores a disconnection until the connection is made: an unreachable server is not a lost call', async () => {
    const engine = createLivekitEngine();
    const events: EngineEvent[] = [];
    engine.subscribe((e) => events.push(e));
    const done = engine.connect('wss://x', 't', {
      micId: null,
      camId: null,
      outId: null,
      denoise: true,
      volumes: {},
    });
    fake().fire(RoomEvent.Disconnected, DisconnectReason.JOIN_FAILURE);
    fake().connectResult.reject(new Error('unreachable'));
    await expect(done).rejects.toThrow();
    expect(events.filter((e) => e.type === 'closed')).toEqual([]);
  });

  it('says why a joined call closed', async () => {
    const { events } = await connected();
    fake().fire(RoomEvent.Disconnected, DisconnectReason.PARTICIPANT_REMOVED);
    expect(events.at(-1)).toEqual({ type: 'closed', reason: 'removed' });
  });

  it('says nothing about a disconnection the person asked for', async () => {
    const { engine, events } = await connected();
    engine.disconnect();
    fake().fire(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);
    expect(events.filter((e) => e.type === 'closed')).toEqual([]);
  });
});

describe('sharing', () => {
  const track = (kind: string) => ({
    stop: vi.fn(),
    kind,
    source: kind === 'video' ? 'screen_share' : 'screen_share_audio',
    mediaStreamTrack: new EventTarget(),
  });

  it('stops a screen picked after leaving, and publishes nothing', async () => {
    const { engine } = await connected();
    fake().screenTracks = [track('video'), track('audio')];
    const sharing = engine.startShare();
    engine.disconnect();
    fake().screenResult?.resolve();
    await sharing;
    for (const t of fake().screenTracks) expect(t.stop).toHaveBeenCalled();
    expect(fake().published).toEqual([]);
  });

  it('publishes what is picked while the call goes on', async () => {
    const { engine } = await connected();
    fake().screenTracks = [track('video')];
    const sharing = engine.startShare();
    fake().screenResult?.resolve();
    await sharing;
    expect(fake().published).toHaveLength(1);
    expect(fake().screenTracks[0]?.stop).not.toHaveBeenCalled();
  });
});

describe('the audio elements', () => {
  it('removes the element of an unsubscribed track even when detach finds none', async () => {
    await connected();
    const el = document.createElement('audio');
    const track = { kind: 'audio', attach: () => el, detach: () => [] as HTMLElement[] };
    const pub = { trackSid: 'TR_1' };
    const bob = { identity: 'bob', setVolume: () => {} };
    fake().fire(RoomEvent.TrackSubscribed, track, pub, bob);
    expect(document.body.contains(el)).toBe(true);
    fake().fire(RoomEvent.TrackUnsubscribed, track, pub, bob);
    expect(document.body.contains(el)).toBe(false);
  });
});

describe('the noise reduction', () => {
  type Broken = () => void;
  /** A published microphone that keeps its processor as LiveKit does. */
  function micTrack() {
    let current: unknown;
    const track = Object.assign(Object.create(LocalAudioTrack.prototype) as object, {
      getProcessor: () => current,
      setAudioContext: vi.fn(async () => {}),
      setProcessor: vi.fn(async (p: unknown) => {
        current = p;
      }),
      stopProcessor: vi.fn(async () => {
        current = undefined;
      }),
    });
    const room = fake() as unknown as { localParticipant: Record<string, unknown> };
    room.localParticipant.getTrackPublication = (source: string) =>
      source === 'microphone' ? { track, source } : undefined;
    return { track, drop: () => (current = undefined) };
  }
  let broken: Broken[] = [];
  const close = vi.fn();
  beforeEach(() => {
    broken = [];
    close.mockClear();
    d.create.mockReset().mockImplementation(async () => ({
      context: {},
      close,
      processor: (onBroken: Broken) => {
        broken.push(onBroken);
        return { name: 'test' };
      },
    }));
  });

  it('goes on the microphone once it is open, off and on during the call, and ends with it', async () => {
    const { engine } = await connected();
    const { track } = micTrack();
    await engine.setMic(true);
    await vi.waitFor(() => expect(track.getProcessor()).toBeTruthy());
    await engine.setDenoise(false);
    expect(track.getProcessor()).toBeUndefined();
    await engine.setDenoise(true);
    expect(track.getProcessor()).toBeTruthy();
    expect(d.create).toHaveBeenCalledTimes(1);
    expect(fake().micCalls).toEqual([true]);
    engine.disconnect();
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
  });

  it('is not loaded when the person turned it off', async () => {
    const engine = createLivekitEngine();
    const done = engine.connect('wss://x', 't', {
      micId: null,
      camId: null,
      outId: null,
      denoise: false,
      volumes: {},
    });
    fake().connectResult.resolve();
    await done;
    micTrack();
    await engine.setMic(true);
    await engine.setMic(false);
    expect(d.create).not.toHaveBeenCalled();
  });

  it('comes back when a reconnection published the microphone again without it', async () => {
    const { engine } = await connected();
    const { track, drop } = micTrack();
    await engine.setMic(true);
    await vi.waitFor(() => expect(track.getProcessor()).toBeTruthy());
    drop();
    fake().fire(RoomEvent.LocalTrackPublished, { source: 'microphone' });
    await vi.waitFor(() => expect(track.getProcessor()).toBeTruthy());
  });

  it('leaves the microphone open and says so once when it cannot run', async () => {
    d.create.mockRejectedValue(new Error('no wasm'));
    const { engine, events } = await connected();
    micTrack();
    await engine.setMic(true);
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'notice', notice: 'denoiseFailed' }));
    await engine.setMic(false);
    await engine.setMic(true);
    await engine.setMic(true);
    expect(events.filter((e) => e.type === 'notice')).toHaveLength(1);
    expect(fake().micOpen).toBe(true);
  });

  it('does not hold a mute back while it is being downloaded', async () => {
    d.create.mockReturnValue(new Promise(() => {}));
    const { engine } = await connected();
    micTrack();
    await engine.setMic(true);
    await engine.setMic(false);
    expect(fake().micOpen).toBe(false);
  });

  it('is taken off when it breaks during the call: a voice without it, never silence', async () => {
    const { engine, events } = await connected();
    const { track } = micTrack();
    await engine.setMic(true);
    await vi.waitFor(() => expect(broken).toHaveLength(1));
    await vi.waitFor(() => expect(track.getProcessor()).toBeTruthy());
    broken[0]?.();
    await vi.waitFor(() => expect(track.getProcessor()).toBeUndefined());
    expect(events).toContainEqual({ type: 'notice', notice: 'denoiseFailed' });
    expect(fake().micOpen).toBe(true);
  });
});

describe('the camera', () => {
  /** A room whose camera answers when the test says so. */
  function camera() {
    const calls: boolean[] = [];
    const answers: ((err?: Error) => void)[] = [];
    const lp = (fake() as unknown as { localParticipant: Record<string, unknown> }).localParticipant;
    lp.isCameraEnabled = false;
    lp.setCameraEnabled = (on: boolean) => {
      calls.push(on);
      return new Promise<void>((resolve, reject) =>
        answers.push((err) => {
          if (err) return reject(err);
          lp.isCameraEnabled = on;
          resolve();
        }),
      );
    };
    return {
      calls,
      lp,
      answer: (err?: Error) => vi.waitFor(() => answers.length).then(() => answers.shift()?.(err)),
    };
  }

  it('goes off again when it was turned off while the browser was asking', async () => {
    const { engine } = await connected();
    const c = camera();
    const on = engine.setCamera(true);
    await vi.waitFor(() => expect(c.calls).toEqual([true]));
    const off = engine.setCamera(false);
    await c.answer();
    await vi.waitFor(() => expect(c.calls).toEqual([true, false]));
    await c.answer();
    await Promise.all([on, off]);
    expect(c.lp.isCameraEnabled).toBe(false);
  });

  it('is stopped when the answer comes after the person left', async () => {
    const { engine } = await connected();
    const c = camera();
    const on = engine.setCamera(true);
    await vi.waitFor(() => expect(c.calls).toEqual([true]));
    engine.disconnect();
    const stop = vi.fn();
    (c.lp.trackPublications as Map<string, unknown>).set('cam', { track: { stop } });
    await c.answer();
    await on;
    expect(stop).toHaveBeenCalled();
  });

  it('says a refusal, and does not come back after a reconnection', async () => {
    const { engine, events } = await connected();
    const c = camera();
    const on = engine.setCamera(true);
    await c.answer(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    await on;
    expect(events).toContainEqual({ type: 'notice', notice: 'camDenied' });
    fake().fire(RoomEvent.Reconnecting);
    fake().fire(RoomEvent.Reconnected);
    await new Promise((r) => setTimeout(r, 10));
    expect(c.calls).toEqual([true]);
  });

  it('comes back after a reconnection of the call when it was on, not after it was unplugged', async () => {
    const { engine } = await connected();
    const c = camera();
    const on = engine.setCamera(true);
    await c.answer();
    await on;
    fake().fire(RoomEvent.Reconnecting);
    c.lp.isCameraEnabled = false;
    fake().fire(RoomEvent.LocalTrackUnpublished, { source: 'camera' });
    fake().fire(RoomEvent.Reconnected);
    await c.answer();
    await vi.waitFor(() => expect(c.lp.isCameraEnabled).toBe(true));
    // Well after the reconnection.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
    c.lp.isCameraEnabled = false;
    fake().fire(RoomEvent.TrackMuted, { source: 'camera' }, c.lp);
    fake().fire(RoomEvent.Reconnecting);
    fake().fire(RoomEvent.Reconnected);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 10));
    expect(c.calls).toEqual([true, true]);
  });
});
