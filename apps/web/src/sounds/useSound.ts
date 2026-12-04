// Plays the user's sound when new mail arrives; the choice and the volume are the preferences
// `notificationSound` and `notificationVolume`.
import type { QueryClient } from '@tanstack/react-query';
import { PREFS_KEY } from '../settings/prefs.ts';

/** A `new_messages` event with something worth an alert (the server already left out what a rule muted). */
export function soundForEvent(queryClient: QueryClient, event: { type: string; alertCount?: number }): void {
  if (event.type !== 'new_messages' || !(event.alertCount && event.alertCount > 0)) return;
  const p = queryClient.getQueryData<{ notificationSound?: unknown; notificationVolume?: unknown }>(
    PREFS_KEY,
  );
  // The sounds load with the first alert, not with the first screen.
  void import('./sounds.ts').then(({ playSound, soundOf, volumeOf }) =>
    playSound(soundOf(p?.notificationSound), volumeOf(p?.notificationVolume)),
  );
}
