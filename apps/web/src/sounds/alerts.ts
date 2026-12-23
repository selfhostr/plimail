// The sound of a chat message or a calendar reminder while the app is open: its own, so that the ear tells it from a
// new mail. The service worker asks (`{type: 'SOUND', kind}` with a port) when a push arrives, since the server already
// decided that it is worth an alert, and shows its notification silently when the answer is true.
import type { QueryClient } from '@tanstack/react-query';
import { PREFS_KEY } from '../settings/prefs.ts';
import { playSound, volumeOf } from './sounds.ts';
import { hasInteracted, soundsOn } from './useSound.ts';

type Prefs = { soundsEnabled?: unknown; notificationVolume?: unknown };

/** Plays it and answers whether it did. */
export function answerSound(queryClient: QueryClient, event: Pick<MessageEvent, 'data' | 'ports'>): void {
  const kind = (event.data as { kind?: unknown }).kind;
  const prefs = queryClient.getQueryData<Prefs>(PREFS_KEY);
  const volume = volumeOf(prefs?.notificationVolume);
  const play = (kind === 'chat' || kind === 'calendar') && soundsOn(prefs) && hasInteracted() && volume > 0;
  if (play) playSound(kind, volume);
  event.ports[0]?.postMessage(play);
}
