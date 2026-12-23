// What a client sends on `/ws` (specs/ws.md). Only the server checks these, so the web build leaves the schemas out
// (apps/web/vite.config.ts) and keeps their types: nothing but schemas belongs here.
import { z } from 'zod';

export const WsPing = z.object({ type: z.literal('ping') });

/**
 * What the user does with this socket's page or app (specs/ws.md#activity): sent when the page or app becomes
 * visible or hidden, when the conversation on screen changes, and at most every 30 s while the user interacts
 * (keys, pointer, touch, scroll) with a visible page. `visible`: the page is shown (`document.visibilityState`,
 * the app in the foreground). `conversationId`: the chat conversation open on screen, null or absent when none.
 * No answer. A socket that never sent one counts as hidden. `notify`: this page shows the notifications of the computer
 * itself, because Web Push does not work in its browser: the server then sends it `push` (specs/ws.md#push).
 */
export const WsActivity = z.object({
  type: z.literal('activity'),
  visible: z.boolean(),
  conversationId: z.string().max(64).nullable().optional(),
  notify: z.boolean().optional(),
});
export type WsActivity = z.infer<typeof WsActivity>;

/**
 * The user types a message in a conversation (specs/api/chat.md#typing), or a reply to the post `parentId` of a posts
 * channel. Sent on a key press that leaves some text, at most every CHAT_TYPING_SEND_MS. No answer.
 */
export const WsTyping = z.object({
  type: z.literal('typing'),
  conversationId: z.uuid(),
  parentId: z.uuid().nullable().optional(),
});
export type WsTyping = z.infer<typeof WsTyping>;

/** What a client sends. Anything else is ignored by the server. */
export const WsClientMessage = z.discriminatedUnion('type', [WsPing, WsActivity, WsTyping]);
export type WsClientMessage = z.infer<typeof WsClientMessage>;
