// Emoji reactions of the team chat (specs/api/chat.md#reactions, migration 0077_chat_v2). Every query is bounded
// by the org; the route has checked that the caller is a member of the conversation and that the message is of
// that conversation.
import { CHAT_REACTIONS_PER_MESSAGE, CHAT_REACTIONS_PER_USER, type ChatReaction } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

export class ReactionLimitError extends Error {}

/** Namespace of the per-message advisory lock that makes the limit checks and the insert one step. */
const REACTION_LOCK = 7_936_356;

/** The reactions of these messages, by message id, as `viewerId` sees them (`me`), each in first-put order. */
export async function reactionsOf(
  db: Database,
  orgId: string,
  messageIds: readonly string[],
  viewerId: string,
): Promise<Map<string, ChatReaction[]>> {
  const out = new Map<string, ChatReaction[]>();
  if (messageIds.length === 0) return out;
  const { rows } = await sql<{ message_id: string; emoji: string; count: number; me: boolean }>`
    SELECT message_id, emoji, count(*)::int AS count, bool_or(user_id = ${viewerId}::uuid) AS me
    FROM chat_reactions
    WHERE org_id = ${orgId}::uuid AND message_id = ANY(${[...messageIds]}::uuid[])
    GROUP BY message_id, emoji
    ORDER BY message_id, min(created_at), emoji`.execute(db);
  for (const r of rows) {
    const list = out.get(r.message_id) ?? [];
    list.push({ emoji: r.emoji, count: r.count, me: r.me });
    out.set(r.message_id, list);
  }
  return out;
}

/**
 * Puts the caller's emoji on the message; false when it was already there. Throws ReactionLimitError past
 * CHAT_REACTIONS_PER_USER (the caller's emoji on the message) or CHAT_REACTIONS_PER_MESSAGE (distinct emoji).
 */
export async function addReaction(
  db: Database,
  orgId: string,
  conversationId: string,
  messageId: string,
  userId: string,
  emoji: string,
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${REACTION_LOCK}, hashtext(${messageId}))`.execute(trx);
    const { rows } = await sql<{ mine: number; distinct_emoji: number; here: boolean; present: boolean }>`
      SELECT count(*) FILTER (WHERE user_id = ${userId}::uuid)::int AS mine,
        count(DISTINCT emoji)::int AS distinct_emoji,
        bool_or(user_id = ${userId}::uuid AND emoji = ${emoji}) IS TRUE AS here,
        bool_or(emoji = ${emoji}) IS TRUE AS present
      FROM chat_reactions WHERE message_id = ${messageId}::uuid AND org_id = ${orgId}::uuid`.execute(trx);
    const r = rows[0];
    if (r?.here) return false;
    if ((r?.mine ?? 0) >= CHAT_REACTIONS_PER_USER) throw new ReactionLimitError();
    if (!r?.present && (r?.distinct_emoji ?? 0) >= CHAT_REACTIONS_PER_MESSAGE) throw new ReactionLimitError();
    await sql`INSERT INTO chat_reactions (org_id, conversation_id, message_id, user_id, emoji)
      VALUES (${orgId}::uuid, ${conversationId}::uuid, ${messageId}::uuid, ${userId}::uuid, ${emoji})
      ON CONFLICT DO NOTHING`.execute(trx);
    return true;
  });
}

/** Takes the caller's emoji off the message; false when it was not there. */
export async function removeReaction(
  db: Database,
  orgId: string,
  messageId: string,
  userId: string,
  emoji: string,
): Promise<boolean> {
  const res =
    await sql`DELETE FROM chat_reactions WHERE org_id = ${orgId}::uuid AND message_id = ${messageId}::uuid
    AND user_id = ${userId}::uuid AND emoji = ${emoji}`.execute(db);
  return Number(res.numAffectedRows ?? 0) > 0;
}
