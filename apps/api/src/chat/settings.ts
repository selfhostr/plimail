// What a member chose for one conversation (specs/api/chat.md#mute-and-hide, migration 0095_chat_mute): the devices it
// notifies them on, and whether their list shows it; and the voice rooms they took off their list. Every function
// writes the caller's own row only: the routes check first that they are in the conversation or see the room.
import type { ChatConversationSettings, ChatNotifications } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

/** It notifies nobody and counts in no badge: muted everywhere, or off the list. */
export const isSilent = (s: ChatConversationSettings): boolean => s.hidden || s.notifications === 'none';

/** SQL condition: the conversation of the membership `m` is not silent (`isSilent`) for that member. */
export const notSilent = sql`NOT EXISTS (SELECT 1 FROM chat_conversation_settings ss
  WHERE ss.conversation_id = m.conversation_id AND ss.user_id = m.user_id AND (ss.hidden OR ss.notifications = 'none'))`;

/** Changes what is given and keeps the rest; null when the user is not a member (any more). */
export async function setConversationSettings(
  db: Database,
  conversationId: string,
  userId: string,
  change: { notifications?: ChatNotifications; hidden?: boolean },
): Promise<ChatConversationSettings | null> {
  const notifications = change.notifications ?? null;
  const hidden = change.hidden ?? null;
  const { rows } = await sql<ChatConversationSettings>`
    INSERT INTO chat_conversation_settings AS s (conversation_id, user_id, notifications, hidden)
    SELECT m.conversation_id, m.user_id, coalesce(${notifications}::text, 'all'), coalesce(${hidden}::boolean, false)
    FROM chat_conversation_members m
    WHERE m.conversation_id = ${conversationId}::uuid AND m.user_id = ${userId}::uuid
    ON CONFLICT (conversation_id, user_id) DO UPDATE SET
      notifications = coalesce(${notifications}::text, s.notifications),
      hidden = coalesce(${hidden}::boolean, s.hidden)
    RETURNING notifications, hidden`.execute(db);
  return rows[0] ?? null;
}

/** The choices made for a conversation, by user id: whoever is not in it chose nothing. */
export async function settingsOf(
  db: Database,
  conversationId: string,
): Promise<Map<string, ChatConversationSettings>> {
  const { rows } = await sql<ChatConversationSettings & { user_id: string }>`
    SELECT user_id, notifications, hidden FROM chat_conversation_settings
    WHERE conversation_id = ${conversationId}::uuid`.execute(db);
  return new Map(rows.map(({ user_id, ...s }) => [user_id, s]));
}

/**
 * A hidden direct message is back on the lists: of both people when a message comes in, of `userId` alone when they
 * open it. A team stays hidden.
 */
export async function comeBack(db: Database, conversationId: string, userId?: string): Promise<void> {
  await sql`UPDATE chat_conversation_settings s SET hidden = false FROM chat_conversations c
    WHERE s.conversation_id = ${conversationId}::uuid AND s.hidden AND c.id = s.conversation_id AND c.kind = 'direct'
      AND (${userId ?? null}::uuid IS NULL OR s.user_id = ${userId ?? null}::uuid)`.execute(db);
}

export async function setRoomHidden(
  db: Database,
  roomId: string,
  userId: string,
  hidden: boolean,
): Promise<void> {
  if (hidden) {
    await sql`INSERT INTO chat_room_hidden (room_id, user_id)
      VALUES (${roomId}::uuid, ${userId}::uuid)
      ON CONFLICT (room_id, user_id) DO NOTHING`.execute(db);
  } else {
    await sql`DELETE FROM chat_room_hidden
      WHERE room_id = ${roomId}::uuid AND user_id = ${userId}::uuid`.execute(db);
  }
}
