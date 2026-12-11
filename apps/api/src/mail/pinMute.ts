// Plimail's own per-message and per-thread state (specs/api/mail-actions.md#mailpinmessage, #mailmutethread):
// neither is an IMAP flag. A pin is a row of `message_pins`. A mute is an entry of the user's `mutedThreads`
// preference, the very list Réglages > Notifications edits and the push and WebSocket rules read, so there is one
// source of truth for what is muted.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { MUTED_THREADS_MAX } from '../auth/preferences.ts';

const SUBJECT_MAX = 200;

/** Pins or unpins a live message of the user. False when it is not theirs (or is deleted): nothing was written. */
export async function setMessagePinned(
  db: Database,
  userId: string,
  messageId: string,
  pinned: boolean,
): Promise<boolean> {
  // One statement: the message is the user's and live, or nothing is written.
  const { rows } = await sql<{ id: string }>`
    WITH mine AS (
      SELECT m.id FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE m.id = ${messageId} AND a.user_id = ${userId} AND m.is_deleted = false
    ), ${
      pinned
        ? sql`written AS (INSERT INTO message_pins (message_id) SELECT id FROM mine ON CONFLICT (message_id) DO NOTHING)`
        : sql`written AS (DELETE FROM message_pins WHERE message_id IN (SELECT id FROM mine))`
    }
    SELECT id FROM mine`.execute(db);
  return rows.length > 0;
}

/**
 * Adds or removes `threadKey` in the user's `mutedThreads`. `not_found`: the user has no live message of that
 * thread (an unmute still works for an entry already listed, whose mail may be gone). `full`: the list holds
 * `MUTED_THREADS_MAX` entries. The user row is locked for the read-modify-write, so two mutes, or a mute and a
 * preferences save, never overwrite each other.
 */
export async function setThreadMuted(
  db: Database,
  userId: string,
  threadKey: string,
  muted: boolean,
): Promise<'ok' | 'not_found' | 'full'> {
  return db.transaction().execute(async (trx) => {
    const { rows: users } = await sql<{ list: unknown }>`
      SELECT CASE WHEN jsonb_typeof(preferences->'mutedThreads') = 'array' THEN preferences->'mutedThreads'
                  ELSE '[]'::jsonb END AS list
      FROM users WHERE id = ${userId} FOR UPDATE`.execute(trx);
    const user = users[0];
    if (!user) return 'not_found';
    const list = (user.list as { id?: unknown; subject?: unknown }[]).filter(
      (e) => e && typeof e === 'object',
    );
    const listed = list.some((e) => e.id === threadKey);

    const { rows: opener } = await sql<{ subject: string | null }>`
      SELECT m.subject FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE a.user_id = ${userId} AND m.thread_key = ${threadKey} AND m.is_deleted = false
      ORDER BY m.date ASC NULLS LAST, m.id LIMIT 1`.execute(trx);
    if (!opener[0] && !(listed && !muted)) return 'not_found';

    let next = list;
    if (muted) {
      if (listed) return 'ok';
      if (list.length >= MUTED_THREADS_MAX) return 'full';
      const subject = Array.from(opener[0]?.subject ?? '')
        .slice(0, SUBJECT_MAX)
        .join('');
      next = [...list, { id: threadKey, subject }];
    } else {
      if (!listed) return 'ok';
      next = list.filter((e) => e.id !== threadKey);
    }
    await sql`UPDATE users SET preferences = jsonb_set(preferences, '{mutedThreads}', ${JSON.stringify(next)}::jsonb, true)
      WHERE id = ${userId}`.execute(trx);
    return 'ok';
  });
}
