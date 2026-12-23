// The call: one room at a time, above the router so that mail, calendar and the rest keep working. A small state
// machine (idle, joining, connected, reconnecting, failed) over a `RoomEngine` that carries the media. Loaded
// when someone joins a room; livekit-client itself only when the engine is created.
import { ApiError, NetworkError, route } from '@plimail/client';
import { create } from 'zustand';
import { api } from '../app/api.ts';
import { setActiveCall, setCallLive } from './callStore.ts';
import { cue } from './cues.ts';
import { loadPrefs, type RoomPrefs, savePrefs } from './prefs.ts';
import type { CallNotice, CallProblem, EngineEvent, RoomEngine, RoomPerson, RoomShare } from './types.ts';

export type Phase = 'idle' | 'joining' | 'connected' | 'reconnecting' | 'failed';
export type Device = { id: string; label: string };

export type CallState = {
  phase: Phase;
  roomId: string | null;
  roomName: string;
  problem: CallProblem | null;
  notice: CallNotice | null;
  people: RoomPerson[];
  shares: RoomShare[];
  playbackBlocked: boolean;
  /** Everyone silenced locally; the microphone is closed too, as in a voice channel. */
  deafened: boolean;
  /** The user's own microphone is closed (or was never opened: listening only). */
  micMuted: boolean;
  /** The user's own camera is on, or being turned on. */
  camera: boolean;
  prefs: RoomPrefs;
  mics: Device[];
  outputs: Device[];
  cams: Device[];
  /** Said to screen readers: who came or left. */
  announcement: string;
};

const initial = (): CallState => ({
  phase: 'idle',
  roomId: null,
  roomName: '',
  problem: null,
  notice: null,
  people: [],
  shares: [],
  playbackBlocked: false,
  deafened: false,
  micMuted: false,
  camera: false,
  prefs: loadPrefs(),
  mics: [],
  outputs: [],
  cams: [],
  announcement: '',
});

export const useCall = create<CallState>(() => initial());
const set = useCall.setState;
useCall.subscribe((s) =>
  setCallLive(s.phase === 'joining' || s.phase === 'connected' || s.phase === 'reconnecting'),
);
const get = useCall.getState;

let factory: () => Promise<RoomEngine> = async () => {
  if (import.meta.env.MODE === 'mock') return (await import('./fakeEngine.ts')).createFakeEngine();
  return (await import('./livekitEngine.ts')).createLivekitEngine();
};

/** Tests give a fake engine. */
export function setEngineFactory(f: () => Promise<RoomEngine>) {
  factory = f;
}

let engine: RoomEngine | null = null;
let unsubscribe: (() => void) | null = null;
/** Each join takes a number: an answer that arrives after the user left or joined another room is dropped. */
let attempt = 0;
let heard = new Set<string>();
let first = true;
let hooked = false;
let mutedBeforeDeafen = false;
/** Microphone openings the browser has not answered yet. */
let micPending = 0;
/** Camera changes the browser has not answered yet: until then the screen shows the wish. */
let camPending = 0;
/** After a reconnection the people come back one by one: no sound for them until this instant. */
let quietUntil = 0;
const QUIET_MS = 3000;
let selfIdentity = '';

export function problemOf(err: unknown): CallProblem {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'chat_room_full':
        return 'full';
      case 'chat_room_forbidden':
        return 'forbidden';
      case 'chat_not_found':
        return 'gone';
      case 'rate_limited':
        return 'rateLimited';
      case 'chat_rooms_unreachable':
        return 'unreachable';
      case 'chat_rooms_unavailable':
        return 'unavailable';
      default:
        if (err.status === 429) return 'rateLimited';
        return err.status >= 500 ? 'unreachable' : 'failed';
    }
  }
  if (err instanceof NetworkError) return 'unreachable';
  return 'failed';
}

function release() {
  attempt++;
  micPending = 0;
  camPending = 0;
  unsubscribe?.();
  unsubscribe = null;
  engine?.disconnect();
  engine = null;
}

/** A removal nothing explains yet is asked about again after these delays. */
const EXPLAIN_AGAIN_MS = [700, 1500, 3000] as const;

/**
 * What ended a call (or a join) is told by the server, not guessed from LiveKit's reason: "removed" also covers a move
 * to another device and lost access, and a deleted room often shows up as a lost connection. `rest` is the answer when
 * the rooms say nothing more.
 */
async function explain(roomId: string, identity: string, rest: CallProblem): Promise<CallProblem> {
  try {
    const { rooms } = await api.call(route('chat.rooms'), {});
    const room = rooms.find((r) => r.id === roomId);
    if (!room) return 'deleted';
    if (!room.canJoin) return 'forbidden';
    if (rooms.some((r) => r.id !== roomId && r.participants.some((p) => p.identity === identity)))
      return 'otherDevice';
  } catch {
    // The question failed: keep the answer we have.
  }
  return rest;
}

/** The microphone and the screen must agree: a person shown as muted never has an open microphone. */
function reconcileMic() {
  const mine = get().people.find((p) => p.local);
  if (!mine || !engine) return;
  if (!mine.muted && get().micMuted && get().phase === 'connected') {
    // Open while the screen says muted (a permission prompt answered late): closed at once.
    void engine.setMic(false);
  }
  // The wish (`micMuted`) moves only with the person's action, a manager's mute (`micClosed`) or a failure (a notice):
  // never with a passing snapshot, which a reconnection fills with unpublished and republished tracks.
}

/** A microphone change settled: the screen and the room must agree. */
function afterMic(opened: boolean) {
  reconcileMic();
  // An opening settled and the microphone is still closed (the engine said nothing): the screen says so.
  const mine = get().people.find((p) => p.local);
  if (opened && micPending === 0 && get().phase === 'connected' && mine?.muted) set({ micMuted: true });
}

/** Asks the engine for a microphone state, and tells the screen to wait for the answer meanwhile. */
async function wantMic(on: boolean) {
  const e = engine;
  if (!e) return;
  micPending++;
  try {
    await e.setMic(on);
  } finally {
    micPending = Math.max(0, micPending - 1);
    if (engine === e) afterMic(on);
  }
}

/** The same list when nothing in it changed, and the old object for each entry that did not: a speaker's ring moves one tile. */
export function keepSame<T extends object>(
  old: readonly T[],
  next: readonly T[],
  key: (x: T) => string,
): readonly T[] {
  const before = new Map(old.map((x) => [key(x), x]));
  let same = old.length === next.length;
  const out = next.map((n, i) => {
    const o = before.get(key(n));
    const keep = o && (Object.keys(n) as (keyof T)[]).every((k) => o[k] === n[k]) ? o : n;
    if (keep !== old[i]) same = false;
    return keep;
  });
  return same ? old : out;
}

function onEvent(e: EngineEvent) {
  if (e.type === 'state') {
    // Everyone is read again after a reconnection: no burst of sounds for people who never left.
    if (e.state === 'reconnecting' || get().phase === 'reconnecting') {
      first = true;
      quietUntil = Date.now() + QUIET_MS;
    }
    set({ phase: e.state });
    // A new connection of the same call is a new participant for the server: it must hear of the sound being off again.
    const roomId = get().roomId;
    if (e.state === 'connected' && roomId && get().deafened)
      void announceDeafened(roomId, true).catch(() => {});
    return;
  }
  if (e.type === 'micClosed') return set({ micMuted: true });
  if (e.type === 'notice') {
    if (e.notice === 'micDenied' || e.notice === 'noMic' || e.notice === 'micFailed') set({ micMuted: true });
    return set({ notice: e.notice });
  }
  if (e.type === 'closed') {
    const roomId = get().roomId;
    release();
    cue.leave();
    set({ phase: 'failed', problem: e.reason, people: [], shares: [] });
    // Once connected, an ending is explained by reading the rooms: never "the audio server does not answer".
    if ((e.reason === 'removed' || e.reason === 'lost') && roomId) {
      const mine = attempt;
      const current = () => mine === attempt && get().phase === 'failed';
      const ask = async (delays: readonly number[]) => {
        const problem = await explain(roomId, selfIdentity, e.reason as CallProblem);
        if (!current()) return;
        set({ problem });
        // The old call is cut a moment before the server lists the person in the room they entered elsewhere.
        const [wait, ...rest] = delays;
        if (problem !== 'removed' || wait === undefined) return;
        await new Promise((r) => setTimeout(r, wait));
        if (current()) await ask(rest);
      };
      void ask(EXPLAIN_AGAIN_MS);
    }
    return;
  }
  const { playbackBlocked } = e.snapshot;
  const people = keepSame(get().people, e.snapshot.people, (p) => p.identity) as RoomPerson[];
  const shares = keepSame(get().shares, e.snapshot.shares, (x) => x.id) as RoomShare[];
  const now = new Set(people.map((p) => p.identity));
  let announcement = get().announcement;
  const quiet = Date.now() < quietUntil;
  if (!first && !quiet) {
    const names = new Map(people.map((p) => [p.identity, p.name]));
    const came = [...now].filter((id) => !heard.has(id));
    const went = [...heard].filter((id) => !now.has(id));
    // One sound each way however many people moved at once.
    if (came.length > 0) cue.join();
    if (went.length > 0) cue.leave();
    for (const id of came) announcement = tr().joined(names.get(id) ?? '');
    for (const id of went) announcement = tr().left(lastNames.get(id) ?? '');
  }
  first = false;
  heard = now;
  for (const p of people) lastNames.set(p.identity, p.name);
  set({ people: markSelf(people), shares, playbackBlocked, announcement });
  reconcileMic();
  if (camPending === 0) followCamera();
}

/** The button says what the camera does. */
function followCamera() {
  const camera = !!get().people.find((p) => p.local)?.camera;
  if (camera !== get().camera) set({ camera });
}

const lastNames = new Map<string, string>();
// Texts for the announcements: filled by the first component that renders (strings.ts is not imported here, so the
// controller stays free of the i18n tables).
type Announcer = { joined: (name: string) => string; left: (name: string) => string };
let announcer: Announcer = { joined: (n) => n, left: (n) => n };
const tr = () => announcer;
export function setAnnouncer(a: Announcer) {
  announcer = a;
}

function hookPage() {
  if (hooked || typeof window === 'undefined') return;
  hooked = true;
  // Closing the page leaves the room at once instead of waiting for the server to notice.
  window.addEventListener('pagehide', () => leave());
  navigator.mediaDevices?.addEventListener?.('devicechange', () => void refreshDevices());
}

const LABELS = { audioinput: 'Mic', audiooutput: 'Out', videoinput: 'Cam' } as const;

export async function refreshDevices() {
  try {
    const all = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
    const pick = (kind: MediaDeviceKind) =>
      all
        .filter((d) => d.kind === kind && d.deviceId)
        .map((d, i) => ({
          id: d.deviceId,
          label: d.label || `${LABELS[kind]} ${i + 1}`,
        }));
    set({ mics: pick('audioinput'), outputs: pick('audiooutput'), cams: pick('videoinput') });
  } catch {
    set({ mics: [], outputs: [], cams: [] });
  }
}

/** Enters a room; leaves the one the user is in first. */
export async function join(id: string, name: string) {
  hookPage();
  const had = engine !== null;
  release();
  if (had) cue.leave();
  const mine = ++attempt;
  // Until the first microphone answer the screen is not told the microphone is closed: it is only not open yet.
  micPending = 1;
  heard = new Set();
  first = true;
  setActiveCall({ id, name });
  set({
    ...initial(),
    phase: 'joining',
    roomId: id,
    roomName: name,
    prefs: get().prefs,
    mics: get().mics,
    outputs: get().outputs,
    cams: get().cams,
  });
  const fail = (problem: CallProblem) => {
    if (mine !== attempt) return;
    release();
    set({ phase: 'failed', problem });
  };
  let granted: { url: string; token: string; identity: string };
  try {
    granted = await api.call(route('chat.joinRoom'), { params: { id } });
  } catch (err) {
    return fail(problemOf(err));
  }
  if (mine !== attempt) return;
  let next: RoomEngine;
  try {
    next = await factory();
  } catch {
    return fail('failed');
  }
  if (mine !== attempt) return next.disconnect();
  engine = next;
  unsubscribe = next.subscribe(onEvent);
  const { prefs } = get();
  try {
    selfIdentity = granted.identity;
    await next.connect(granted.url, granted.token, {
      micId: prefs.micId,
      camId: prefs.camId,
      outId: prefs.outId,
      denoise: prefs.denoise,
      volumes: prefs.volumes,
    });
  } catch {
    // The room may have been deleted, or closed to this person, between the token and the connection.
    const why = await explain(id, selfIdentity, 'unreachable');
    return fail(why === 'deleted' ? 'gone' : why);
  }
  if (mine !== attempt) return;
  set((s) => ({ phase: s.phase === 'reconnecting' ? s.phase : 'connected' }));
  cue.join();
  void refreshDevices();
  // The microphone last: its permission prompt can stay open a long time, and the room is already there.
  void wantMic(true).then(() => {
    if (mine !== attempt) return;
    micPending = Math.max(0, micPending - 1);
    afterMic(true);
  });
}

/** Leaves the room and clears the call, bar included. */
export function leave() {
  const was = engine !== null;
  release();
  if (was) cue.leave();
  set({ ...initial(), prefs: get().prefs, mics: get().mics, outputs: get().outputs, cams: get().cams });
  setActiveCall(null);
}

export async function toggleMute() {
  if (!engine || get().deafened) return;
  const open = get().micMuted;
  set({ micMuted: !open, notice: null });
  await wantMic(open);
}

/**
 * Tells the others whether the sound is off (chat.roomPresence). Best effort: a failure leaves the call as it is. The
 * server may not have heard of the connection yet (its webhook is a moment behind a join): asked again a few times.
 */
async function announceDeafened(roomId: string, deafened: boolean, tries = 4): Promise<void> {
  for (let i = 0; i < tries; i++) {
    // The state is set just after the first ask starts: only a later try checks that the wish did not move on.
    if (get().roomId !== roomId || (i > 0 && get().deafened !== deafened)) return;
    try {
      await api.call(route('chat.roomPresence'), { params: { id: roomId }, body: { deafened } });
      return;
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 404) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

/** The local person's own state rides on their entry of the list, so that the screens read one place. */
function markSelf(people: RoomPerson[]): RoomPerson[] {
  const deafened = get().deafened;
  // `deafened` is optional and absent means off: the same objects (and list) come back when nothing changed.
  const differs = (p: RoomPerson) => p.local && (p.deafened === true) !== deafened;
  if (!people.some(differs)) return people;
  return people.map((p) => (differs(p) ? { ...p, deafened } : p));
}

export async function toggleDeafen() {
  if (!engine) return;
  const deafened = !get().deafened;
  engine.setDeafened(deafened);
  const roomId = get().roomId;
  if (roomId) void announceDeafened(roomId, deafened).catch(() => {});
  set({ people: markSelf(get().people) });
  if (deafened) {
    mutedBeforeDeafen = get().micMuted;
    set({ deafened, micMuted: true });
    await wantMic(false);
  } else {
    // Back to what the person had before deafening.
    set({ deafened, micMuted: mutedBeforeDeafen });
    if (!mutedBeforeDeafen) await wantMic(true);
  }
}

export async function toggleCamera() {
  const e = engine;
  if (!e) return;
  const camera = !get().camera;
  set({ camera, notice: null });
  camPending++;
  try {
    await e.setCamera(camera);
  } finally {
    if (engine === e) {
      camPending--;
      if (camPending === 0) followCamera();
      // The names of the cameras are only given once one was allowed.
      if (camera) void refreshDevices();
    }
  }
}

export async function toggleShare() {
  if (!engine) return;
  const mine = get().people.find((p) => p.local);
  if (mine?.sharing) await engine.stopShare();
  else {
    set({ notice: null });
    await engine.startShare();
  }
}

export function attachCamera(identity: string, el: HTMLVideoElement): () => void {
  return engine ? engine.attachCamera(identity, el) : () => {};
}

export function attachShare(id: string, el: HTMLVideoElement): () => void {
  return engine ? engine.attachShare(id, el) : () => {};
}

export function setVolume(identity: string, volume: number) {
  const prefs = { ...get().prefs, volumes: { ...get().prefs.volumes, [identity]: volume } };
  savePrefs(prefs);
  set({ prefs });
  engine?.setVolume(identity, volume);
}

export async function chooseMic(id: string | null) {
  const prefs = { ...get().prefs, micId: id };
  savePrefs(prefs);
  set({ prefs });
  await engine?.setMicDevice(id);
}

export async function chooseCamera(id: string | null) {
  const prefs = { ...get().prefs, camId: id };
  savePrefs(prefs);
  set({ prefs });
  await engine?.setCameraDevice(id);
}

export async function chooseDenoise(on: boolean) {
  const prefs = { ...get().prefs, denoise: on };
  savePrefs(prefs);
  set((s) => ({ prefs, notice: s.notice === 'denoiseFailed' ? null : s.notice }));
  await engine?.setDenoise(on);
}

export async function chooseOutput(id: string | null) {
  const prefs = { ...get().prefs, outId: id };
  savePrefs(prefs);
  set({ prefs });
  await engine?.setOutputDevice(id);
}

export async function startAudio() {
  try {
    await engine?.startAudio();
  } catch {
    set({ notice: 'audioFailed' });
  }
}

export function dismissNotice() {
  set({ notice: null });
}

/** Whether this page can open a camera: not over plain http. */
export function canFilm(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

/** Whether this browser can share a screen: not on a phone, which has no `getDisplayMedia`. */
export function canShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

/** Whether the output can be chosen (`setSinkId`). */
export function canChooseOutput(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
}
