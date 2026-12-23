// The chat history of the assistant (specs/api/ai.md#conversations): `ai_conversations` and
// `ai_conversation_messages` (migrations.ts, 0070). Every statement is scoped by `user_id`: a conversation of
// another user is a conversation that does not exist, for reading, saving and deleting alike.
import {
  AI_CONVERSATION_TITLE_MAX,
  AI_CONVERSATIONS_MAX,
  type AiConversation,
  type AiConversationSummary,
  type AiStoredMessage,
} from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The start of the first message of the user, on one line. */
export function titleOf(messages: readonly AiStoredMessage[]): string {
  const first = messages.find((m) => m.role === 'user') ?? messages[0];
  const text = (first?.content ?? '').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length > AI_CONVERSATION_TITLE_MAX
    ? `${chars
        .slice(0, AI_CONVERSATION_TITLE_MAX - 1)
        .join('')
        .trimEnd()}…`
    : text || '…';
}

/**
 * The `found` column (jsonb): the list of messages, or, when a message has more than that (the event of a
 * question; the events and the reads of an answer), an object with those fields.
 */
type Found = Pick<AiStoredMessage, 'found' | 'event' | 'events' | 'reads'>;
const packed = ({ found, event, events, reads }: AiStoredMessage) =>
  event || events || reads ? { found, event, events, reads } : found;
const unpacked = (v: AiStoredMessage['found'] | Found | null): Found =>
  !v ? {} : Array.isArray(v) ? { found: v } : v;

type Row = { id: string; title: string; updated_at: Date };
const summary = (r: Row): AiConversationSummary => ({
  id: r.id,
  title: r.title,
  updatedAt: r.updated_at.toISOString(),
});

export async function listConversations(db: Database, userId: string): Promise<AiConversationSummary[]> {
  const { rows } = await sql<Row>`
    SELECT id, title, updated_at FROM ai_conversations WHERE user_id = ${userId}::uuid
    ORDER BY updated_at DESC, id LIMIT ${AI_CONVERSATIONS_MAX}`.execute(db);
  return rows.map(summary);
}

export async function getConversation(
  db: Database,
  userId: string,
  id: string,
): Promise<AiConversation | null> {
  if (!UUID.test(id)) return null;
  const { rows } = await sql<Row>`
    SELECT id, title, updated_at FROM ai_conversations
    WHERE id = ${id}::uuid AND user_id = ${userId}::uuid`.execute(db);
  const head = rows[0];
  if (!head) return null;
  const { rows: ms } = await sql<{
    role: 'user' | 'assistant';
    content: string;
    searches: string[] | null;
    found: Parameters<typeof unpacked>[0];
  }>`SELECT role, content, searches, found FROM ai_conversation_messages
     WHERE conversation_id = ${id}::uuid ORDER BY position`.execute(db);
  return {
    ...summary(head),
    messages: ms.map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.searches ? { searches: m.searches } : {}),
      ...unpacked(m.found),
    })),
  };
}

async function writeMessages(db: Database, id: string, messages: readonly AiStoredMessage[]): Promise<void> {
  await sql`DELETE FROM ai_conversation_messages WHERE conversation_id = ${id}::uuid`.execute(db);
  const values = messages.map((m, position) => {
    const found = packed(m);
    return sql`(${id}::uuid, ${position}, ${m.role}, ${m.content},
      ${found ? JSON.stringify(found) : null}::jsonb, ${m.searches ? JSON.stringify(m.searches) : null}::jsonb)`;
  });
  await sql`INSERT INTO ai_conversation_messages (conversation_id, position, role, content, found, searches)
    VALUES ${sql.join(values)}`.execute(db);
}

export async function createConversation(
  db: Database,
  userId: string,
  messages: readonly AiStoredMessage[],
): Promise<AiConversation> {
  const id = await db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ id: string }>`
      INSERT INTO ai_conversations (user_id, title) VALUES (${userId}::uuid, ${titleOf(messages)})
      RETURNING id`.execute(trx);
    const created = rows[0]?.id as string;
    await writeMessages(trx, created, messages);
    // Past the cap the least recently updated go: the list never grows without end.
    await sql`DELETE FROM ai_conversations WHERE user_id = ${userId}::uuid AND id IN (
      SELECT id FROM ai_conversations WHERE user_id = ${userId}::uuid
      ORDER BY updated_at DESC, id OFFSET ${AI_CONVERSATIONS_MAX})`.execute(trx);
    return created;
  });
  return (await getConversation(db, userId, id)) as AiConversation;
}

/** Replaces the messages of a conversation of the user; null when it is not theirs. The title stays. */
export async function updateConversation(
  db: Database,
  userId: string,
  id: string,
  messages: readonly AiStoredMessage[],
): Promise<AiConversation | null> {
  if (!UUID.test(id)) return null;
  const found = await db.transaction().execute(async (trx) => {
    const { rows } = await sql`
      UPDATE ai_conversations SET updated_at = NOW()
      WHERE id = ${id}::uuid AND user_id = ${userId}::uuid RETURNING id`.execute(trx);
    if (rows.length === 0) return false;
    await writeMessages(trx, id, messages);
    return true;
  });
  return found ? getConversation(db, userId, id) : null;
}

export async function deleteConversation(db: Database, userId: string, id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const { rows } = await sql`
    DELETE FROM ai_conversations WHERE id = ${id}::uuid AND user_id = ${userId}::uuid RETURNING id`.execute(
    db,
  );
  return rows.length > 0;
}

export async function deleteConversations(db: Database, userId: string): Promise<number> {
  const { rows } = await sql`
    DELETE FROM ai_conversations WHERE user_id = ${userId}::uuid RETURNING id`.execute(db);
  return rows.length;
}
