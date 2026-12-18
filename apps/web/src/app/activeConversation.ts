// The chat conversation on screen, for the activity signal of `/ws` (specs/ws.md#activity): the chat page says
// which one it shows (null once it leaves), and the reporter in activity.ts passes it on to the server.
let current: string | null = null;
const listeners = new Set<() => void>();

export function setActiveConversation(id: string | null) {
  if (current === id) return;
  current = id;
  for (const fn of listeners) fn();
}

export const activeConversation = (): string | null => current;

export function onActiveConversation(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
