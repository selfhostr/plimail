// Plays the app's sounds: a new mail (the preferences `notificationSound` and `notificationVolume`) and a sent
// message. `soundsEnabled` (Réglages > Notifications) turns all of them off. The rules are in policy.ts.
import type { QueryClient } from '@tanstack/react-query';
import { PREFS_KEY } from '../settings/prefs.ts';
import { allowNewMail, newClock } from './policy.ts';

type Prefs = { soundsEnabled?: unknown; notificationSound?: unknown; notificationVolume?: unknown };

const clock = newClock(Date.now());
let interacted = false;

/** The browser's autoplay policy: sound only after the user touched the page once. */
export function noteInteraction() {
  interacted = true;
}
export const hasInteracted = () => interacted;
if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'keydown', 'touchstart'] as const)
    window.addEventListener(type, noteInteraction, { once: true, capture: true, passive: true });
}

const prefsOf = (queryClient: QueryClient) => queryClient.getQueryData<Prefs>(PREFS_KEY);
/** On unless the user turned it off. */
export const soundsOn = (p: Prefs | undefined) => p?.soundsEnabled !== false;

/** A `new_messages` event with something worth an alert (the server already left out what a rule muted). */
export function soundForEvent(queryClient: QueryClient, event: { type: string; alertCount?: number }): void {
  if (event.type !== 'new_messages') return;
  const p = prefsOf(queryClient);
  if (
    !allowNewMail(clock, { now: Date.now(), alertCount: event.alertCount, enabled: soundsOn(p), interacted })
  )
    return;
  // The sounds load with the first alert, not with the first screen.
  void import('./sounds.ts').then(({ playSound, soundOf, volumeOf }) =>
    playSound(soundOf(p?.notificationSound), volumeOf(p?.notificationVolume)),
  );
}

/** « Message envoyé »: a discreet sound, at a lower level than a new mail. */
export function soundForSent(queryClient: QueryClient): void {
  const p = prefsOf(queryClient);
  if (!soundsOn(p) || !interacted) return;
  void import('./sounds.ts').then(({ playSound, soundOf, volumeOf, SENT_GAIN }) => {
    if (soundOf(p?.notificationSound) === 'none') return;
    playSound('sent', Math.round(volumeOf(p?.notificationVolume) * SENT_GAIN));
  });
}
