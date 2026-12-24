// Emoji reactions of the team chat (specs/api/chat.md#reactions, migration 0077_chat_v2). Every query is bounded
// by the org; the route has checked that the caller is a member of the conversation and that the message is of
// that conversation.
import {
  CHAT_REACTION_USERS_MAX,
  CHAT_REACTIONS_PER_MESSAGE,
  CHAT_REACTIONS_PER_USER,
  type ChatReaction,
  type ChatReactionUser,
} from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

export class ReactionLimitError extends Error {}

/** Namespace of the per-message advisory lock that makes the limit checks and the insert one step. */
const REACTION_LOCK = 7_936_356;

/**
 * The reactions of these messages, by message id, as `viewerId` sees them (`me`), each in first-put order, with
 * the first CHAT_REACTION_USERS_MAX members who put it (their name now) in the order they put it. An external viewer
 * is given no name of someone who is no longer in the conversation; `count` still counts them.
 */
export async function reactionsOf(
  db: Database,
  orgId: string,
  messageIds: readonly string[],
  viewerId: string,
): Promise<Map<string, ChatReaction[]>> {
  const out = new Map<string, ChatReaction[]>();
  if (messageIds.length === 0) return out;
  const { rows } = await sql<{
    message_id: string;
    emoji: string;
    count: number;
    me: boolean;
    users: ChatReactionUser[] | string | null;
  }>`
    SELECT r.message_id, r.emoji, count(*)::int AS count, bool_or(r.user_id = ${viewerId}::uuid) AS me,
      to_json((array_agg(json_build_object('userId', r.user_id,
        'name', coalesce(nullif(u.display_name, ''), u.username)) ORDER BY r.created_at, r.user_id)
        FILTER (WHERE NOT EXISTS (SELECT 1 FROM chat_org_people v WHERE v.user_id = ${viewerId}::uuid AND v.external)
          OR EXISTS (SELECT 1 FROM chat_conversation_members cm
            WHERE cm.conversation_id = r.conversation_id AND cm.user_id = r.user_id)))
        [1:${CHAT_REACTION_USERS_MAX}::int]) AS users
    FROM chat_reactions r JOIN users u ON u.id = r.user_id
    WHERE r.org_id = ${orgId}::uuid AND r.message_id = ANY(${[...messageIds]}::uuid[])
    GROUP BY r.message_id, r.emoji
    ORDER BY r.message_id, min(r.created_at), r.emoji`.execute(db);
  for (const r of rows) {
    const list = out.get(r.message_id) ?? [];
    const users = typeof r.users === 'string' ? (JSON.parse(r.users) as ChatReactionUser[]) : r.users;
    list.push({ emoji: r.emoji, count: r.count, me: r.me, users: users ?? [] });
    out.set(r.message_id, list);
  }
  return out;
}

/**
 * The reactions of one message as each of `viewerIds` sees them, in a few queries whatever their number. The names a
 * viewer is given depend on one thing, whether they are external (`reactionsOf`): one reading serves each of the two
 * kinds, and only `me` is set per person.
 */
export async function reactionsForEach(
  db: Database,
  orgId: string,
  messageId: string,
  viewerIds: readonly string[],
): Promise<Map<string, ChatReaction[]>> {
  // One moment for all the readings: nobody changes kind between them.
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute((trx) => readForEach(trx, orgId, messageId, viewerIds));
}

async function readForEach(
  db: Database,
  orgId: string,
  messageId: string,
  viewerIds: readonly string[],
): Promise<Map<string, ChatReaction[]>> {
  const { rows } = await sql<{ id: string; external: boolean; mine: string[] }>`
    SELECT v.id,
      EXISTS (SELECT 1 FROM chat_org_people p WHERE p.user_id = v.id AND p.external) AS external,
      ARRAY(SELECT r.emoji FROM chat_reactions r WHERE r.org_id = ${orgId}::uuid
        AND r.message_id = ${messageId}::uuid AND r.user_id = v.id) AS mine
    FROM unnest(${[...viewerIds]}::uuid[]) AS v(id)`.execute(db);
  const out = new Map<string, ChatReaction[]>();
  for (const external of [false, true]) {
    const viewers = rows.filter((r) => r.external === external);
    const first = viewers[0];
    if (!first) continue;
    const seen = (await reactionsOf(db, orgId, [messageId], first.id)).get(messageId) ?? [];
    for (const v of viewers) {
      const mine = new Set(v.mine);
      out.set(
        v.id,
        seen.map((r) => ({ ...r, me: mine.has(r.emoji) })),
      );
    }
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
