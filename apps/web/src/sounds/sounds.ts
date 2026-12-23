// The sound of a new message. Synthesised with Web Audio, no file: the same eleven names as the previous app's
// `notificationSound` preference (`tritone` by default), so a choice made there still plays here.

export type Note = {
  /** Hz. */
  f: number;
  /** Hz it glides to by the end, if any. */
  to?: number;
  wave: OscillatorType;
  vol: number;
  /** Seconds after the start. */
  at: number;
  /** Seconds of decay. */
  dur: number;
};

const n = (f: number, wave: OscillatorType, vol: number, at: number, dur: number, to?: number): Note =>
  to === undefined ? { f, wave, vol, at, dur } : { f, to, wave, vol, at, dur };

export const SOUNDS = {
  tritone: {
    notes: [
      n(1047, 'sine', 0.32, 0, 0.12),
      n(1319, 'sine', 0.32, 0.14, 0.12),
      n(1568, 'sine', 0.35, 0.28, 0.16),
    ],
  },
  marimba: {
    notes: [
      n(784, 'sine', 0.38, 0, 0.85),
      n(988, 'sine', 0.34, 0.22, 0.85),
      n(1175, 'sine', 0.3, 0.44, 0.85),
    ],
  },
  xylophone: {
    notes: [
      n(523, 'triangle', 0.38, 0, 0.4),
      n(659, 'triangle', 0.38, 0.18, 0.4),
      n(784, 'triangle', 0.38, 0.36, 0.4),
    ],
  },
  belltower: {
    notes: [
      n(220, 'sine', 0.35, 0, 2.5),
      n(550, 'sine', 0.18, 0, 2),
      n(440, 'sine', 0.14, 0, 1.8),
      n(660, 'sine', 0.09, 0, 1.4),
      n(1100, 'sine', 0.05, 0, 1),
    ],
  },
  vibraphone: {
    notes: [n(622, 'sine', 0.32, 0, 2), n(1244, 'sine', 0.07, 0, 1.4), n(1866, 'sine', 0.03, 0, 0.9)],
  },
  fanfare: {
    notes: [
      n(523, 'triangle', 0.22, 0, 0.18),
      n(659, 'triangle', 0.22, 0.2, 0.18),
      n(784, 'triangle', 0.22, 0.4, 0.18),
      n(1047, 'triangle', 0.26, 0.6, 0.55),
    ],
  },
  windchimes: {
    notes: [1319, 1568, 1760, 2093, 1480, 1661, 1976].map((f, i) =>
      n(f, 'triangle', 0.16, [0, 0.14, 0.29, 0.41, 0.57, 0.71, 0.84][i] ?? 0, 0.9),
    ),
  },
  bamboo: {
    notes: [n(900, 'triangle', 0.45, 0, 0.1, 250), n(900, 'triangle', 0.45, 0.22, 0.1, 250)],
  },
  orchestra: {
    notes: [
      n(55, 'sine', 0.35, 0, 0.65),
      n(110, 'sine', 0.25, 0, 0.55),
      n(220, 'sine', 0.18, 0, 0.45),
      n(440, 'triangle', 0.1, 0, 0.3),
      n(880, 'triangle', 0.05, 0, 0.2),
    ],
  },
  slack: { notes: [n(520, 'sine', 0.45, 0, 0.22, 180)] },
  tweet: {
    notes: [
      n(1200, 'sine', 0.24, 0, 0.13, 2000),
      n(1400, 'sine', 0.24, 0.18, 0.13, 2200),
      n(1600, 'sine', 0.24, 0.36, 0.13, 2400),
    ],
  },
} as const;

/** The short, soft ones the settings offer; the others stay playable for a choice made in the previous app. */
export const SOUND_CHOICES = ['tritone', 'marimba', 'xylophone', 'vibraphone', 'slack'] as const;

/** « Message envoyé »: one low, short note, quieter than a new mail. */
const SENT_NOTES: readonly Note[] = [n(660, 'sine', 0.22, 0, 0.16, 880)];
/** A chat message: two quick high pops. A calendar reminder: three even chimes going up. */
const KIND_NOTES = {
  chat: [n(1175, 'sine', 0.3, 0, 0.09), n(1568, 'sine', 0.3, 0.09, 0.14)],
  calendar: [
    n(523, 'triangle', 0.32, 0, 0.5),
    n(659, 'triangle', 0.32, 0.22, 0.5),
    n(784, 'triangle', 0.34, 0.44, 0.8),
  ],
} satisfies Record<string, readonly Note[]>;
export type AppSound = SoundId | 'sent' | keyof typeof KIND_NOTES;
const notesOf = (id: AppSound): readonly Note[] =>
  id === 'sent' ? SENT_NOTES : id === 'chat' || id === 'calendar' ? KIND_NOTES[id] : SOUNDS[id].notes;
/** Its level against the chosen volume. */
export const SENT_GAIN = 0.6;

export type SoundId = keyof typeof SOUNDS;
export const SOUND_IDS = Object.keys(SOUNDS) as SoundId[];
export const DEFAULT_SOUND: SoundId = 'tritone';
export const DEFAULT_VOLUME = 70;

/** The stored `notificationSound`: a known name, `none` for silence, `tritone` when unset or unknown. */
export function soundOf(value: unknown): SoundId | 'none' {
  if (value === 'none') return 'none';
  return typeof value === 'string' && value in SOUNDS ? (value as SoundId) : DEFAULT_SOUND;
}

/** The stored volume (0 to 100, text or number) as 0 to 100; 70 when unset or not a number. */
export function volumeOf(value: unknown): number {
  const v = Number(value);
  return value === undefined || value === null || value === '' || !Number.isFinite(v)
    ? DEFAULT_VOLUME
    : Math.min(100, Math.max(0, Math.round(v)));
}

type Ctx = Pick<AudioContext, 'currentTime' | 'destination' | 'createOscillator' | 'createGain'>;

/** Schedules the notes on `ctx`; `volume` is 0 to 100. Returns the number of notes scheduled. */
export function schedule(ctx: Ctx, id: AppSound, volume: number): number {
  const gain = volume / 100;
  if (gain <= 0) return 0;
  const notes = notesOf(id);
  for (const x of notes) {
    const t = ctx.currentTime + x.at;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.connect(g);
    g.connect(ctx.destination);
    osc.type = x.wave;
    osc.frequency.setValueAtTime(x.f, t);
    if (x.to) osc.frequency.exponentialRampToValueAtTime(x.to, t + x.dur);
    g.gain.setValueAtTime(x.vol * gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + x.dur);
    osc.start(t);
    osc.stop(t + x.dur + 0.05);
  }
  return notes.length;
}

let shared: AudioContext | null = null;

/** Plays `id` now. Silent for `none`, for a volume of 0 and where the browser has no Web Audio. */
export function playSound(id: AppSound | 'none', volume: number): void {
  if (id === 'none') return;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    shared ??= new Ctor();
    if (shared.state === 'suspended') void shared.resume();
    schedule(shared, id, volume);
  } catch {
    // A browser that refuses sound (autoplay policy) is not an error worth showing.
  }
}
