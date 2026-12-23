// The ring of who speaks: the level turned into on and off, then the sources it is taken from. Web Audio is replaced by
// a level per track; the clock is the test's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSpeaking, Ring, type Voice } from './speaking.ts';

const TICK = 33;
/** The times (ms) at which the ring changed, for a level per tick. */
function changes(levels: number[]): [number, boolean][] {
  const ring = new Ring();
  const out: [number, boolean][] = [];
  let was = false;
  levels.forEach((db, i) => {
    const on = ring.push(db, i * TICK);
    if (on !== was) out.push([i * TICK, on]);
    was = on;
  });
  return out;
}
const times = (ms: number, db: number) => Array<number>(Math.round(ms / TICK)).fill(db);

describe('the ring of one level', () => {
  it('comes within 100 ms of a voice and goes 200 to 300 ms after it', () => {
    const [on, off] = changes([...times(1000, -90), ...times(1000, -30), ...times(1000, -90)]);
    expect((on?.[0] ?? 0) - 1000).toBeLessThanOrEqual(100);
    expect((off?.[0] ?? 0) - 2000).toBeGreaterThanOrEqual(200);
    expect((off?.[0] ?? 0) - 2000).toBeLessThanOrEqual(300);
  });

  it('does not flicker between words', () => {
    const words = Array.from({ length: 10 }, () => [...times(250, -32), ...times(180, -80)]).flat();
    expect(changes([...times(500, -90), ...words])).toHaveLength(1);
  });

  it('stays dark in silence, for a click and for a steady noise', () => {
    expect(changes(times(3000, -120))).toEqual([]);
    expect(changes([...times(500, -90), -20, ...times(500, -90)])).toEqual([]);
    expect(changes(times(5000, -44))).toEqual([]);
  });

  it('lights for a voice over a steady noise, and for a quiet voice', () => {
    expect(changes([...times(1000, -46), ...times(500, -28)])).toHaveLength(1);
    expect(changes([...times(1000, -80), ...times(500, -46)])).toHaveLength(1);
  });
});

describe('who speaks', () => {
  const level = new Map<unknown, number>();
  const contexts: FakeContext[] = [];
  class FakeContext {
    state = 'running';
    onstatechange: (() => void) | null = null;
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {});
    constructor() {
      contexts.push(this);
    }
    createMediaStreamSource(stream: { track: unknown }) {
      return { connect: (a: { track: unknown }) => (a.track = stream.track), disconnect() {} };
    }
    createAnalyser() {
      const a = {
        track: null as unknown,
        disconnect() {},
        getFloatTimeDomainData: (to: Float32Array) => to.fill(level.get(a.track) ?? 0),
      };
      return a;
    }
  }
  const track = (name: string) => ({ name }) as unknown as MediaStreamTrack;
  const voice = (identity: string, more: Partial<Voice> = {}): Voice => ({
    identity,
    local: false,
    muted: false,
    track: track(identity),
    said: false,
    ...more,
  });
  const hide = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  let people: Voice[] = [];
  const changed = vi.fn();
  let s: ReturnType<typeof createSpeaking>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('AudioContext', FakeContext);
    vi.stubGlobal(
      'MediaStream',
      class {
        track: unknown;
        constructor(tracks: unknown[]) {
          this.track = tracks[0];
        }
      },
    );
    level.clear();
    contexts.length = 0;
    changed.mockReset();
    s = createSpeaking(() => people, changed);
  });
  afterEach(() => {
    s.close();
    hide(false);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('follows the sound that is played, and tells only the changes', () => {
    const ben = voice('ben');
    people = [ben, voice('cy')];
    s.refresh();
    vi.advanceTimersByTime(1000);
    expect(changed).not.toHaveBeenCalled();
    level.set(ben.track, 0.05);
    vi.advanceTimersByTime(100);
    expect(s.of(ben)).toBe(true);
    expect(s.of(people[1] as Voice)).toBe(false);
    changed.mockClear();
    vi.advanceTimersByTime(2000);
    expect(changed).not.toHaveBeenCalled();
    level.set(ben.track, 0);
    vi.advanceTimersByTime(300);
    expect(s.of(ben)).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('is the gate for oneself, whatever the level, and the level without a gate', () => {
    const me = voice('me', { local: true });
    people = [me];
    level.set(me.track, 0.05);
    s.gate(false);
    s.refresh();
    vi.advanceTimersByTime(500);
    expect(s.of(me)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    s.gate(true);
    expect(s.of(me)).toBe(true);
    expect(s.of({ ...me, muted: true })).toBe(false);
    s.gate(null);
    s.refresh();
    vi.advanceTimersByTime(100);
    expect(s.of(me)).toBe(true);
  });

  it('never lights a muted person, and stops listening to them', () => {
    const ben = voice('ben');
    people = [ben];
    level.set(ben.track, 0.05);
    s.refresh();
    vi.advanceTimersByTime(100);
    people = [{ ...ben, muted: true, said: true }];
    s.refresh();
    expect(s.of(people[0] as Voice)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no ring lit in a hidden page, and measures nothing there', () => {
    const ben = voice('ben', { said: true });
    people = [ben];
    level.set(ben.track, 0.05);
    s.refresh();
    vi.advanceTimersByTime(100);
    expect(s.of(ben)).toBe(true);
    changed.mockClear();
    hide(true);
    expect(changed).toHaveBeenCalled();
    expect(s.of(ben)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    hide(false);
    vi.advanceTimersByTime(100);
    expect(s.of(ben)).toBe(true);
  });

  it("falls back on LiveKit's word where nothing can be measured", () => {
    const ben = voice('ben', { said: true });
    people = [ben];
    // Silence is all this browser gives for the track, though LiveKit hears the person.
    s.refresh();
    vi.advanceTimersByTime(500);
    expect(s.of(ben)).toBe(true);
    // Once it gave a sound, the measure is believed.
    level.set(ben.track, 0.0001);
    vi.advanceTimersByTime(100);
    expect(s.of(ben)).toBe(false);
    // The context stops (a phone call).
    (contexts[0] as FakeContext).state = 'interrupted';
    expect(s.of(ben)).toBe(true);
  });

  it('works without Web Audio at all', () => {
    vi.stubGlobal('AudioContext', undefined);
    people = [voice('ben', { said: true })];
    s.refresh();
    expect(s.of(people[0] as Voice)).toBe(true);
  });

  it('listens to the new track of a person, and to nobody once closed', () => {
    people = [voice('ben')];
    s.refresh();
    const next = voice('ben');
    people = [next];
    s.refresh();
    level.set(next.track, 0.05);
    vi.advanceTimersByTime(100);
    expect(s.of(next)).toBe(true);
    s.close();
    expect(vi.getTimerCount()).toBe(0);
    expect(contexts[0]?.close).toHaveBeenCalled();
  });
});
