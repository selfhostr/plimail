// What the first screen carries of the voice rooms: which room the user is in, and the doors to the rest. The call
// itself (controller.ts, the call panel, livekit-client) is a chunk loaded when someone joins, never before.
import { useSyncExternalStore } from 'react';
import type { ActiveCall } from './types.ts';

let active: ActiveCall | null = null;
const listeners = new Set<() => void>();

/** Called by the controller. */
export function setActiveCall(next: ActiveCall | null) {
  if (next?.id === active?.id && next?.name === active?.name) return;
  active = next;
  for (const l of listeners) l();
}

export function getActiveCall(): ActiveCall | null {
  return active;
}

export function useActiveCall(): ActiveCall | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => active,
    () => null,
  );
}

/** Enters a room, leaving the one the user is in. */
export function joinCall(id: string, name: string) {
  setActiveCall({ id, name });
  import('./controller.ts').then(
    (c) => c.join(id, name),
    () => {
      // The chunk did not load (offline, a new version replaced it): nothing was joined, so nothing is held.
      setActiveCall(null);
      setCallLive(false);
      void import('../screens/chat/shellStrings.ts').then(
        ({ tcs }) => say(tcs.rooms.chunkFailed, tcs.rooms.dismiss),
        () => say('Voice rooms failed to load.', 'Close'),
      );
    },
  );
}

function say(text: string, close: string) {
  void import('../toast/store.ts').then((m) => m.showToast({ text, tone: 'error', close: { label: close } }));
}

export function leaveCall() {
  if (active) void import('./controller.ts').then((c) => c.leave());
}

// Whether a call is running (joining, connected or reconnecting), not merely shown: a failed call leaves its bar up.
// The controller keeps it; the idle lock reads it.
let live = false;
const liveListeners = new Set<() => void>();

export function setCallLive(next: boolean) {
  if (next === live) return;
  live = next;
  for (const l of liveListeners) l();
}

export function useCallLive(): boolean {
  return useSyncExternalStore(
    (l) => {
      liveListeners.add(l);
      return () => liveListeners.delete(l);
    },
    () => live,
    () => false,
  );
}
