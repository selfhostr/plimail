// When the app may make a sound. Pure, so the rules are tested without audio.

/** Mail arriving within this time of the last sound shares it: one sound for a burst. */
export const BURST_MS = 3000;
/** More alerts than this in one event is a backlog (a new account, a long offline), not mail arriving. */
export const BACKLOG = 20;
/** The first seconds of the page are the initial load: nothing is new yet. */
export const QUIET_AFTER_LOAD_MS = 4000;

export type SoundClock = { loadedAt: number; lastAt: number };

export const newClock = (now: number): SoundClock => ({ loadedAt: now, lastAt: Number.NEGATIVE_INFINITY });

export type NewMailInput = {
  now: number;
  alertCount: number | undefined;
  enabled: boolean;
  /** The user has touched the page: before that the browser refuses sound. */
  interacted: boolean;
};

/** Whether a `new_messages` event makes the new-mail sound; records it when it does. */
export function allowNewMail(clock: SoundClock, input: NewMailInput): boolean {
  const { now, alertCount, enabled, interacted } = input;
  if (!enabled || !interacted) return false;
  if (!alertCount || alertCount <= 0 || alertCount > BACKLOG) return false;
  if (now - clock.loadedAt < QUIET_AFTER_LOAD_MS) return false;
  if (now - clock.lastAt < BURST_MS) return false;
  clock.lastAt = now;
  return true;
}
