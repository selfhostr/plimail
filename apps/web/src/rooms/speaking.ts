// Who is speaking, from the sound itself. LiveKit's own list comes from the server, late and at intervals, and it is
// about loudness: a noise lit the ring, and the ring was out of step with the voice. Here:
// - oneself: the voice gate of the microphone (denoise.worklet.ts), open = the others hear me; the level without it;
// - the others: the level of the track this browser plays, before the volume chosen for them.

export type Voice = {
  identity: string;
  local: boolean;
  muted: boolean;
  /** The microphone, never the sound of a shared screen. */
  track: MediaStreamTrack | undefined;
  /** What LiveKit says: used only where this browser cannot measure. */
  said: boolean;
};

const TICK_MS = 33;
/** 43 ms at 48 kHz: longer than a tick, so that no sound falls between two. */
const WINDOW = 2048;
/** Level (dBFS) that is a sound for sure, and how far under it a voice goes on. */
const ON_DB = -50;
const KEEP_DB = 6;
/** A steady noise (a fan) is not a voice: this much over the quietest level heard lately. */
const OVER_FLOOR_DB = 10;
const FLOOR_RISE_DB_PER_S = 3;
/** Also where it starts: a voice that is there from the first instant is seen. */
const FLOOR_MAX_DB = -45;
/** Two ticks in a row: a click does not light a ring. */
const ON_TICKS = 2;
/** From the last sound; the window above adds about 30 ms. */
const OFF_MS = 240;

/** A level that comes and goes, made into a ring that does not flicker between words. */
export class Ring {
  on = false;
  private floor = FLOOR_MAX_DB;
  private last = 0;
  private loud = 0;

  push(db: number, now: number): boolean {
    this.floor = Math.min(db, FLOOR_MAX_DB, this.floor + (FLOOR_RISE_DB_PER_S * TICK_MS) / 1000);
    const start = Math.max(ON_DB, this.floor + OVER_FLOOR_DB);
    this.loud = db >= start ? this.loud + 1 : 0;
    if (this.loud >= ON_TICKS) this.on = true;
    if (db >= start - KEEP_DB) this.last = now;
    else if (this.on && now - this.last >= OFF_MS) this.on = false;
    return this.on;
  }
}

type Tap = {
  track: MediaStreamTrack;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  ring: Ring;
  /** It gave a sound once. Until then it may be one of the browsers that give silence for a remote track. */
  works: boolean;
};

export type Speaking = {
  /** Call it when people, tracks or mutes moved. Never calls `changed` itself. */
  refresh(): void;
  of(voice: Voice): boolean;
  /** The voice gate of the own microphone: open, closed, or null when there is none. */
  gate(open: boolean | null): void;
  /** A click: the browser may let the sound be measured now. */
  resume(): void;
  close(): void;
};

export function createSpeaking(voices: () => Voice[], changed: () => void): Speaking {
  const taps = new Map<string, Tap>();
  const samples = new Float32Array(WINDOW);
  let context: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let gateOpen: boolean | null = null;
  let closed = false;

  const resume = () => {
    if (context?.state !== 'running') void context?.resume().catch(() => {});
  };
  const drop = (identity: string) => {
    const tap = taps.get(identity);
    tap?.source.disconnect();
    tap?.analyser.disconnect();
    taps.delete(identity);
  };
  const tap = (identity: string, track: MediaStreamTrack) => {
    try {
      if (!context) {
        context = new AudioContext({ latencyHint: 'interactive' });
        // Running late, or interrupted by a phone call: what is shown changes source.
        context.onstatechange = () => !closed && changed();
      }
      resume();
      const source = context.createMediaStreamSource(new MediaStream([track]));
      const analyser = context.createAnalyser();
      analyser.fftSize = WINDOW;
      // Not connected further: measured, never played twice.
      source.connect(analyser);
      taps.set(identity, { track, source, analyser, ring: new Ring(), works: false });
    } catch {
      // Cannot be measured here: LiveKit's word is used.
    }
  };
  const tick = () => {
    const now = performance.now();
    let moved = false;
    for (const t of taps.values()) {
      t.analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < WINDOW; i++) sum += (samples[i] as number) ** 2;
      if (sum > 0 && !t.works) moved = t.works = true;
      const was = t.ring.on;
      if (t.ring.push(10 * Math.log10(sum / WINDOW + 1e-12), now) !== was) moved = true;
    }
    if (moved) changed();
  };
  const run = () => {
    clearInterval(timer);
    timer = undefined;
    if (taps.size > 0 && !document.hidden && !closed) timer = setInterval(tick, TICK_MS);
  };
  const onVisibility = () => {
    // A hidden page's timers are slowed down: nothing is measured there, and no ring stays lit.
    for (const t of taps.values()) t.ring = new Ring();
    if (!document.hidden) resume();
    run();
    changed();
  };
  document.addEventListener('visibilitychange', onVisibility);

  const self: Speaking = {
    refresh() {
      if (closed) return;
      const wanted = new Map<string, MediaStreamTrack>();
      for (const v of voices())
        if (v.track && !v.muted && !(v.local && gateOpen !== null)) wanted.set(v.identity, v.track);
      for (const [identity, t] of taps) if (wanted.get(identity) !== t.track) drop(identity);
      if (typeof AudioContext !== 'undefined')
        for (const [identity, track] of wanted) if (!taps.has(identity)) tap(identity, track);
      if (taps.size > 0 !== (timer !== undefined)) run();
    },
    of(v) {
      if (v.muted) return false;
      if (v.local && gateOpen !== null) return gateOpen;
      if (document.hidden) return false;
      const t = taps.get(v.identity);
      return t?.works && context?.state === 'running' ? t.ring.on : v.said;
    },
    gate(open) {
      if (open === gateOpen || closed) return;
      gateOpen = open;
      changed();
    },
    resume,
    close() {
      closed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      for (const identity of [...taps.keys()]) drop(identity);
      run();
      void context?.close().catch(() => {});
      context = null;
    },
  };
  return self;
}
