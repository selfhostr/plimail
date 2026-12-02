// Commands the palette sends to the screen that owns them. The palette goes to the right screen first, then
// emits; a screen that can do the command listens with `useCommand`. This keeps the palette out of the
// compose layer and the calendar, which own their own state.
import { useEffect, useEffectEvent } from 'react';

export type CommandId = 'compose' | 'newEvent' | 'newList';

const EVENT = 'plimail:command';

export function emitCommand(id: CommandId) {
  window.dispatchEvent(new CustomEvent<CommandId>(EVENT, { detail: id }));
}

export function useCommand(id: CommandId, handler: () => void) {
  const run = useEffectEvent(handler);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<CommandId>).detail === id) run();
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [id]);
}
