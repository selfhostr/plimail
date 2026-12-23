// What `list_inbox` gives the assistant (specs/api/ai.md#mail-tools): the unread mails of the user's inboxes, or those
// that wait for an answer of theirs. Counted here from the user's own rows: no search says who answered whom.
import { AI_INBOX_MAX } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { ROW_COLUMNS } from '../mail/lists.ts';

/** Days `waiting` looks back: an older mail nobody answered is not waited for any more. */
export const WAITING_DAYS = 30;
const UNREAD_DAYS = 60;

/** An address nobody reads: its mails wait for no answer. */
const NO_REPLY =
  '^(no[-_.]?reply|do[-_.]?not[-_.]?reply|ne[-_.]?pas[-_.]?repondre|notifications?|mailer-daemon|postmaster|newsletter)';

export type InboxList = {
  rows: Record<string, unknown>[];
  /** Mails of the same kind left out of `rows`. */
  more: number;
  /** Unread newsletters and automatic mails, counted only. */
  bulk: number;
};

/**
 * One row a conversation, its latest mail, those from people the user writes to first, then the starred, then the
 * newest. `mine`: the user's own addresses, in lower case.
 */
export async function inboxRows(
  db: Database,
  userId: string,
  kind: 'unread' | 'waiting',
  mine: readonly string[],
  now: Date,
): Promise<InboxList> {
  const days = kind === 'waiting' ? WAITING_DAYS : UNREAD_DAYS;
  const since = new Date(now.getTime() - days * 86_400_000);
  const own = sql`ANY(${[...mine]}::text[])`;
  const isBulk = sql`(coalesce(m.is_bulk, false) OR m.list_unsubscribe IS NOT NULL
    OR coalesce(m.category, 'primary') <> 'primary' OR lower(coalesce(m.from_email, '')) ~ ${NO_REPLY})`;
  // The last word of the conversation is someone else's, and the user did not answer that mail.
  const waits = sql`NOT ${isBulk} AND lower(coalesce(m.from_email, '')) <> ${own}
    AND NOT coalesce(m.flags ? '\\Answered', false)
    AND NOT EXISTS (SELECT 1 FROM messages later WHERE later.account_id = m.account_id
      AND later.thread_key = m.thread_key AND later.is_deleted = false AND later.date > m.date)`;
  const { rows } = await sql<Record<string, unknown>>`
    WITH kept AS (
      SELECT DISTINCT ON (m.account_id, m.thread_key) ${ROW_COLUMNS}, ${isBulk} AS bulk,
        EXISTS (SELECT 1 FROM contacts co WHERE co.user_id = a.user_id AND co.send_count > 0
          AND co.primary_email = lower(m.from_email)) AS known
      FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE a.user_id = ${userId} AND a.enabled = true AND m.folder = 'INBOX' AND m.is_deleted = false
        AND m.date > ${since} AND ${kind === 'unread' ? sql`coalesce(m.is_read, false) = false` : waits}
      ORDER BY m.account_id, m.thread_key, m.date DESC
    )
    SELECT *, count(*) FILTER (WHERE NOT bulk) OVER () AS people, count(*) FILTER (WHERE bulk) OVER () AS bulks
    FROM kept ORDER BY bulk, known DESC, is_starred DESC, date DESC LIMIT ${AI_INBOX_MAX}`.execute(db);
  const shown = rows.filter((r) => r.bulk !== true);
  return {
    rows: shown,
    more: Math.max(0, Number(rows[0]?.people ?? 0) - shown.length),
    bulk: Number(rows[0]?.bulks ?? 0),
  };
}
