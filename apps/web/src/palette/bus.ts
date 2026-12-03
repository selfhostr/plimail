// Commands the palette sends to the screen that owns them. The palette goes to the right screen first, then
// emits; a screen that can do the command listens with `useCommand`. This keeps the palette out of the
// compose layer and the calendar, which own their own state.
import { useEffect, useEffectEvent } from 'react';

export type CommandId = 'compose' | 'newEvent' | 'newList' | 'newContact' | 'importContacts';

const EVENT = 'plimail:command';

/** How long a command waits for its screen to mount, after the palette navigated to it. */
const WAIT_MS = 3_000;

const listening = new Map<CommandId, number>();
let pending: { id: CommandId; at: number } | null = null;

export function emitCommand(id: CommandId) {
  if (listening.get(id)) {
    window.dispatchEvent(new CustomEvent<CommandId>(EVENT, { detail: id }));
    return;
  }
  // The screen that does it is still mounting (a route renders in a transition, which can take longer than
  // a frame): it runs the command once it listens, instead of the command being dropped.
  pending = { id, at: Date.now() };
}

export function useCommand(id: CommandId, handler: () => void) {
  const run = useEffectEvent(handler);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<CommandId>).detail === id) run();
    };
    window.addEventListener(EVENT, on);
    listening.set(id, (listening.get(id) ?? 0) + 1);
    if (pending?.id === id) {
      const fresh = Date.now() - pending.at < WAIT_MS;
      pending = null;
      if (fresh) run();
    }
    return () => {
      window.removeEventListener(EVENT, on);
      listening.set(id, (listening.get(id) ?? 1) - 1);
    };
  }, [id]);
}
