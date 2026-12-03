// Storage of the out-of-office reply (specs/api/autoreply.md#storage): one settings row per mail account, and
// the reply log, one row per (account, sender) with the time of the last reply. Raw SQL: the tables are
// apps/api's own (migration 0018), not in @plimail/core's generated types.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

export type SubjectMode = 'custom' | 'reply';
export type AutoreplyMode = 'auto' | 'sieve' | 'plimail';
export type AutoreplyEngine = 'sieve' | 'plimail';

export type AutoreplySettings = {
  enabled: boolean;
  startDate: string | null;
  endDate: string | null;
  timeZone: string;
  subjectMode: SubjectMode;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  intervalDays: number;
  mode: AutoreplyMode;
};

export type AutoreplyRow = AutoreplySettings & {
  accountId: string;
  userId: string;
  engine: AutoreplyEngine | null;
  engineReason: string | null;
  enabledAt: Date | null;
  scanCursor: Date | null;
  updatedAt: Date | null;
};

export const DEFAULT_SETTINGS: AutoreplySettings = {
  enabled: false,
  startDate: null,
  endDate: null,
  timeZone: 'UTC',
  subjectMode: 'custom',
  subject: '',
  bodyText: '',
  bodyHtml: null,
  intervalDays: 7,
  mode: 'auto',
};

type Raw = {
  account_id: string;
  user_id: string;
  enabled: boolean;
  start_date: string | Date | null;
  end_date: string | Date | null;
  time_zone: string;
  subject_mode: SubjectMode;
  subject: string;
  body_text: string;
  body_html: string | null;
  interval_days: number;
  mode: AutoreplyMode;
  engine: AutoreplyEngine | null;
  engine_reason: string | null;
  enabled_at: Date | string | null;
  scan_cursor: Date | string | null;
  updated_at: Date | string | null;
};

/** A DATE column as `YYYY-MM-DD`, whatever the driver made of it (text cast in the query). */
const day = (v: string | Date | null) =>
  v === null ? null : typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10);
const time = (v: Date | string | null) => (v === null ? null : new Date(v));

function fromRaw(r: Raw): AutoreplyRow {
  return {
    accountId: r.account_id,
    userId: r.user_id,
    enabled: r.enabled,
    startDate: day(r.start_date),
    endDate: day(r.end_date),
    timeZone: r.time_zone,
    subjectMode: r.subject_mode,
    subject: r.subject,
    bodyText: r.body_text,
    bodyHtml: r.body_html,
    intervalDays: Number(r.interval_days),
    mode: r.mode,
    engine: r.engine,
    engineReason: r.engine_reason,
    enabledAt: time(r.enabled_at),
    scanCursor: time(r.scan_cursor),
    updatedAt: time(r.updated_at),
  };
}

const COLUMNS = sql`account_id, user_id, enabled, start_date::text AS start_date, end_date::text AS end_date,
  time_zone, subject_mode, subject, body_text, body_html, interval_days, mode, engine, engine_reason,
  enabled_at, scan_cursor, updated_at`;

export async function getSettings(db: Database, accountId: string): Promise<AutoreplyRow | null> {
  const { rows } = await sql<Raw>`
    SELECT ${COLUMNS} FROM mail_autoreply_settings WHERE account_id = ${accountId}`.execute(db);
  return rows[0] ? fromRaw(rows[0]) : null;
}

/**
 * Writes the settings and where they run. `enabled_at` moves to now when the reply is turned on (or moves
 * from Sieve to Plimail): Plimail answers only mail that arrives after it; the scan cursor starts there too.
 */
export async function saveSettings(
  db: Database,
  row: { accountId: string; userId: string; engine: AutoreplyEngine | null; engineReason: string | null },
  s: AutoreplySettings,
): Promise<AutoreplyRow> {
  const restart = s.enabled && row.engine === 'plimail';
  const { rows } = await sql<Raw>`
    INSERT INTO mail_autoreply_settings AS t (account_id, user_id, enabled, start_date, end_date, time_zone,
      subject_mode, subject, body_text, body_html, interval_days, mode, engine, engine_reason, enabled_at,
      scan_cursor, updated_at)
    VALUES (${row.accountId}, ${row.userId}, ${s.enabled}, ${s.startDate}::date, ${s.endDate}::date,
      ${s.timeZone}, ${s.subjectMode}, ${s.subject}, ${s.bodyText}, ${s.bodyHtml}, ${s.intervalDays},
      ${s.mode}, ${row.engine}, ${row.engineReason}, CASE WHEN ${restart} THEN NOW() END,
      CASE WHEN ${restart} THEN NOW() END, NOW())
    ON CONFLICT (account_id) DO UPDATE SET
      enabled = EXCLUDED.enabled, start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date,
      time_zone = EXCLUDED.time_zone, subject_mode = EXCLUDED.subject_mode, subject = EXCLUDED.subject,
      body_text = EXCLUDED.body_text, body_html = EXCLUDED.body_html, interval_days = EXCLUDED.interval_days,
      mode = EXCLUDED.mode, engine = EXCLUDED.engine, engine_reason = EXCLUDED.engine_reason,
      enabled_at = CASE
        WHEN NOT ${restart} THEN t.enabled_at
        WHEN t.enabled AND t.engine = 'plimail' AND t.enabled_at IS NOT NULL THEN t.enabled_at
        ELSE NOW() END,
      scan_cursor = CASE
        WHEN NOT ${restart} THEN t.scan_cursor
        WHEN t.enabled AND t.engine = 'plimail' AND t.scan_cursor IS NOT NULL THEN t.scan_cursor
        ELSE NOW() END,
      updated_at = NOW()
    RETURNING ${COLUMNS}`.execute(db);
  return fromRaw(rows[0] as Raw);
}

/** The replies Plimail itself sends: enabled rows that run on Plimail, of enabled accounts. */
export async function activePlimailRows(db: Database): Promise<AutoreplyRow[]> {
  const { rows } = await sql<Raw>`
    SELECT s.account_id, s.user_id, s.enabled, s.start_date::text AS start_date,
      s.end_date::text AS end_date, s.time_zone, s.subject_mode, s.subject, s.body_text, s.body_html,
      s.interval_days, s.mode, s.engine, s.engine_reason, s.enabled_at, s.scan_cursor, s.updated_at
    FROM mail_autoreply_settings s
    JOIN email_accounts a ON a.id = s.account_id
    WHERE s.enabled AND s.engine = 'plimail' AND a.enabled IS NOT FALSE`.execute(db);
  return rows.map(fromRaw);
}

export async function setCursor(db: Database, accountId: string, cursor: Date): Promise<void> {
  await sql`UPDATE mail_autoreply_settings SET scan_cursor = GREATEST(coalesce(scan_cursor, ${cursor}), ${cursor})
    WHERE account_id = ${accountId}`.execute(db);
}

/**
 * Nothing synced before `at` is ever answered: sending was off, or the period had not started. Moves both the
 * cursor and `enabled_at`, the floor the scan never goes below (its lookback included).
 */
export async function setFloor(db: Database, accountId: string, at: Date): Promise<void> {
  await sql`UPDATE mail_autoreply_settings
    SET scan_cursor = GREATEST(coalesce(scan_cursor, ${at}), ${at}),
      enabled_at = GREATEST(coalesce(enabled_at, ${at}), ${at})
    WHERE account_id = ${accountId}`.execute(db);
}

/** The account's address and its aliases, lower case. */
export async function ownAddresses(db: Database, accountId: string): Promise<string[]> {
  const { rows } = await sql<{ email: string }>`
    SELECT email_address AS email FROM email_accounts WHERE id = ${accountId}
    UNION SELECT email FROM account_aliases WHERE account_id = ${accountId}`.execute(db);
  return [...new Set(rows.map((r) => r.email.trim().toLowerCase()).filter(Boolean))];
}

/** Alias display names by lower-case address, to answer from the address the message was sent to. */
export async function aliasNames(db: Database, accountId: string): Promise<Map<string, string>> {
  const { rows } = await sql<{ email: string; name: string }>`
    SELECT email, name FROM account_aliases WHERE account_id = ${accountId}`.execute(db);
  return new Map(rows.map((r) => [r.email.trim().toLowerCase(), r.name]));
}

/**
 * Claims the reply to `sender`: writes now as its last reply unless one was sent within `days`. True when this
 * caller won (one statement, so two processes never both reply). `previous` is what to put back on failure.
 */
export async function claimReply(
  db: Database,
  accountId: string,
  sender: string,
  days: number,
): Promise<{ claimed: boolean; previous: Date | null }> {
  const before = await sql<{ last_replied_at: Date | string }>`
    SELECT last_replied_at FROM mail_autoreply_log WHERE account_id = ${accountId} AND sender = ${sender}`.execute(
    db,
  );
  const previous = before.rows[0] ? new Date(before.rows[0].last_replied_at) : null;
  const { rows } = await sql<{ sender: string }>`
    INSERT INTO mail_autoreply_log AS l (account_id, sender, last_replied_at)
    VALUES (${accountId}, ${sender}, NOW())
    ON CONFLICT (account_id, sender) DO UPDATE SET last_replied_at = NOW()
      WHERE l.last_replied_at <= NOW() - make_interval(days => ${days})
    RETURNING sender`.execute(db);
  return { claimed: rows.length > 0, previous };
}

/** Undoes a claim whose reply was not sent. */
export async function releaseReply(
  db: Database,
  accountId: string,
  sender: string,
  previous: Date | null,
): Promise<void> {
  if (previous === null) {
    await sql`DELETE FROM mail_autoreply_log WHERE account_id = ${accountId} AND sender = ${sender}`.execute(
      db,
    );
  } else {
    await sql`UPDATE mail_autoreply_log SET last_replied_at = ${previous}
      WHERE account_id = ${accountId} AND sender = ${sender}`.execute(db);
  }
}

/** Whether `sender` got a reply within `days` (a cheap check before the headers are fetched). */
export async function repliedWithin(
  db: Database,
  accountId: string,
  sender: string,
  days: number,
): Promise<boolean> {
  const { rows } = await sql<{ n: number }>`
    SELECT 1 AS n FROM mail_autoreply_log WHERE account_id = ${accountId} AND sender = ${sender}
      AND last_replied_at > NOW() - make_interval(days => ${days})`.execute(db);
  return rows.length > 0;
}

/** Replies the account sent in the last hour (the hourly cap). */
export async function repliesLastHour(db: Database, accountId: string): Promise<number> {
  const { rows } = await sql<{ n: string | number }>`
    SELECT count(*) AS n FROM mail_autoreply_log
    WHERE account_id = ${accountId} AND last_replied_at > NOW() - interval '1 hour'`.execute(db);
  return Number(rows[0]?.n ?? 0);
}

/** Removes log rows older than 30 days (the longest window): they can no longer hold a reply back. */
export async function pruneLog(db: Database): Promise<void> {
  await sql`DELETE FROM mail_autoreply_log WHERE last_replied_at < NOW() - interval '31 days'`.execute(db);
}
