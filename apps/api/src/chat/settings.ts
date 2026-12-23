// What a member chose for one conversation (specs/api/chat.md#mute-and-hide, migrations 0095_chat_mute and
// 0101_notification_places): the devices it notifies them on (else their default, the preference `chatNotifications`), and whether their list shows it; and the voice rooms they took off their list. Every function
// writes the caller's own row only: the routes check first that they are in the conversation or see the room.
import type { ChatConversationSettings, ChatNotifications } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

/** It notifies nobody and counts in no badge: muted everywhere, or off the list. */
export const isSilent = (s: ChatConversationSettings): boolean => s.hidden || s.notifications === 'none';

/** The default of the user `u` (`users`) for the conversations they chose nothing for: the preference, else everywhere. */
const defaultOf = (u: string) =>
  sql`CASE WHEN ${sql.raw(u)}.preferences->>'chatNotifications' IN ('computer', 'phone', 'none')
    THEN ${sql.raw(u)}.preferences->>'chatNotifications' ELSE 'all' END`;

/**
 * Where a conversation notifies: the choice of its row `s` (maybe absent, from a LEFT JOIN), else the default of `u`.
 * A row says « everywhere » as an exception to another default with `everywhere`; `all` alone follows the default.
 */
export const notificationsOf = (s: string, u: string) =>
  sql<ChatNotifications>`CASE WHEN ${sql.raw(s)}.notifications <> 'all' THEN ${sql.raw(s)}.notifications
    WHEN ${sql.raw(s)}.everywhere THEN 'all' ELSE ${defaultOf(u)} END`;

/** SQL condition: the conversation of the membership `m` is not silent (`isSilent`) for that member. */
export const notSilent = sql`NOT EXISTS (SELECT 1 FROM users su
  LEFT JOIN chat_conversation_settings ss ON ss.conversation_id = m.conversation_id AND ss.user_id = m.user_id
  WHERE su.id = m.user_id AND (coalesce(ss.hidden, false) OR ${notificationsOf('ss', 'su')} = 'none'))`;

/**
 * Changes what is given and keeps the rest; null when the user is not a member (any more). A choice that is their
 * default is no choice: the conversation follows the default from then on.
 */
export async function setConversationSettings(
  db: Database,
  conversationId: string,
  userId: string,
  change: { notifications?: ChatNotifications; hidden?: boolean },
): Promise<ChatConversationSettings | null> {
  const notifications = change.notifications ?? null;
  const hidden = change.hidden ?? null;
  const { rows } = await sql<ChatConversationSettings>`
    WITH chosen AS (
      SELECT m.conversation_id, m.user_id,
        CASE WHEN ${notifications}::text = ${defaultOf('u')} THEN 'all' ELSE ${notifications}::text END AS notifications,
        ${notifications}::text = 'all' AND ${defaultOf('u')} <> 'all' AS everywhere
      FROM chat_conversation_members m JOIN users u ON u.id = m.user_id
      WHERE m.conversation_id = ${conversationId}::uuid AND m.user_id = ${userId}::uuid
    ), saved AS (
      INSERT INTO chat_conversation_settings AS s (conversation_id, user_id, notifications, everywhere, hidden)
      SELECT conversation_id, user_id, coalesce(notifications, 'all'), coalesce(everywhere, false),
        coalesce(${hidden}::boolean, false)
      FROM chosen
      ON CONFLICT (conversation_id, user_id) DO UPDATE SET
        notifications = CASE WHEN ${notifications}::text IS NULL THEN s.notifications ELSE EXCLUDED.notifications END,
        everywhere = CASE WHEN ${notifications}::text IS NULL THEN s.everywhere ELSE EXCLUDED.everywhere END,
        hidden = coalesce(${hidden}::boolean, s.hidden)
      RETURNING user_id, notifications, everywhere, hidden
    )
    SELECT ${notificationsOf('saved', 'u')} AS notifications, saved.hidden
    FROM saved JOIN users u ON u.id = saved.user_id`.execute(db);
  return rows[0] ?? null;
}

/** What each member of a conversation chose for it, or their default, by user id. */
export async function settingsOf(
  db: Database,
  conversationId: string,
): Promise<Map<string, ChatConversationSettings>> {
  const { rows } = await sql<ChatConversationSettings & { user_id: string }>`
    SELECT m.user_id, ${notificationsOf('s', 'u')} AS notifications, coalesce(s.hidden, false) AS hidden
    FROM chat_conversation_members m JOIN users u ON u.id = m.user_id
    LEFT JOIN chat_conversation_settings s ON s.conversation_id = m.conversation_id AND s.user_id = m.user_id
    WHERE m.conversation_id = ${conversationId}::uuid`.execute(db);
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
