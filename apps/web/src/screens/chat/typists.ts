// Who is typing in the chat (specs/api/chat.md#typing), kept in memory: what `/ws` says, until it expires or the
// message arrives, and what this tab says of its own user. It comes with the chat's screens, not with the first load:
// what was said before is said again within seconds.
import { CHAT_TYPING_EXPIRE_MS, CHAT_TYPING_SEND_MS, type WsServerEvent } from '@plimail/contract';
import { liveTap } from '../../app/liveTap.ts';

export type Typist = { userId: string; name: string };

const NOBODY: readonly Typist[] = [];
/** Per conversation (or post), who is typing there, the first to start first. */
const typists = new Map<string, readonly Typist[]>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
/** When this user's last signal left, per conversation (or post). */
const sentAt = new Map<string, number>();

const keyOf = (conversationId: string, parentId?: string | null) => `${conversationId}:${parentId ?? ''}`;

function put(key: string, list: readonly Typist[]) {
  if (list.length > 0) typists.set(key, list);
  else typists.delete(key);
  for (const fn of listeners) fn();
}

function remove(key: string, userId: string) {
  const timer = `${key}:${userId}`;
  clearTimeout(timers.get(timer));
  if (!timers.delete(timer)) return;
  put(
    key,
    typistsIn(key).filter((x) => x.userId !== userId),
  );
}

const typistsIn = (key: string) => typists.get(key) ?? NOBODY;

/** Who is typing in a conversation, or in the replies of a post: the same array until it changes. */
export const typingIn = (conversationId: string, parentId?: string | null) =>
  typistsIn(keyOf(conversationId, parentId));

export function onTypingChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Every event of the socket: someone types, or their message is there. Without a socket, all is forgotten. */
function onEvent(event: WsServerEvent | null) {
  if (!event) forget();
  else if (event.type === 'chat_typing') {
    const { userId, name } = event;
    const key = keyOf(event.conversationId, event.parentId);
    const timer = `${key}:${userId}`;
    clearTimeout(timers.get(timer));
    timers.set(
      timer,
      setTimeout(() => remove(key, userId), CHAT_TYPING_EXPIRE_MS),
    );
    const list = typistsIn(key);
    if (!list.some((x) => x.userId === userId)) put(key, [...list, { userId, name }]);
  } else if (event.type === 'chat' && event.kind === 'message' && event.message?.authorId) {
    remove(keyOf(event.message.conversationId, event.message.parentId), event.message.authorId);
  }
}

/** The user typed: said to the server at most every CHAT_TYPING_SEND_MS per conversation (or post). */
export function sayTyping(conversationId: string, parentId?: string) {
  const key = keyOf(conversationId, parentId);
  const now = Date.now();
  if (now - (sentAt.get(key) ?? Number.NEGATIVE_INFINITY) < CHAT_TYPING_SEND_MS) return;
  if (liveTap.send?.({ type: 'typing', conversationId, ...(parentId ? { parentId } : {}) }))
    sentAt.set(key, now);
}

function forget() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  sentAt.clear();
  typists.clear();
  for (const fn of listeners) fn();
}

liveTap.onEvent = onEvent;
