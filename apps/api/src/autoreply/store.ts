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
  /** The mail server's vacation does not match these settings yet: Plimail writes it again later. */
  sievePending: boolean;
  /**
   * Fingerprint of the stored password the server refused (auth_failed): Sieve is not tried again with it (a
   * login refused again and again gets the server's address banned by fail2ban), only once it changed.
   */
  sieveFailedPass: string | null;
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
  sieve_pending: boolean;
  sieve_failed_pass: string | null;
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
    sievePending: r.sieve_pending === true,
    sieveFailedPass: r.sieve_failed_pass ?? null,
  };
}

const COLUMNS = sql`account_id, user_id, enabled, start_date::text AS start_date, end_date::text AS end_date,
  time_zone, subject_mode, subject, body_text, body_html, interval_days, mode, engine, engine_reason,
  enabled_at, scan_cursor, updated_at, sieve_pending, sieve_failed_pass`;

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
  row: {
    accountId: string;
    userId: string;
    engine: AutoreplyEngine | null;
    engineReason: string | null;
    sievePending?: boolean;
    sieveFailedPass?: string | null;
  },
  s: AutoreplySettings,
): Promise<AutoreplyRow> {
  const restart = s.enabled && row.engine === 'plimail';
  const pending = row.sievePending === true;
  const failedPass = row.sieveFailedPass ?? null;
  const { rows } = await sql<Raw>`
    INSERT INTO mail_autoreply_settings AS t (account_id, user_id, enabled, start_date, end_date, time_zone,
      subject_mode, subject, body_text, body_html, interval_days, mode, engine, engine_reason, enabled_at,
      scan_cursor, updated_at, sieve_pending, sieve_retry_at, sieve_failed_pass)
    VALUES (${row.accountId}, ${row.userId}, ${s.enabled}, ${s.startDate}::date, ${s.endDate}::date,
      ${s.timeZone}, ${s.subjectMode}, ${s.subject}, ${s.bodyText}, ${s.bodyHtml}, ${s.intervalDays},
      ${s.mode}, ${row.engine}, ${row.engineReason}, CASE WHEN ${restart} THEN NOW() END,
      CASE WHEN ${restart} THEN NOW() END, NOW(), ${pending}, NULL, ${failedPass})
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
      updated_at = NOW(), sieve_pending = EXCLUDED.sieve_pending, sieve_retry_at = NULL,
      sieve_failed_pass = EXCLUDED.sieve_failed_pass
    RETURNING ${COLUMNS}`.execute(db);
  return fromRaw(rows[0] as Raw);
}

/** The replies Plimail itself sends: enabled rows that run on Plimail, of enabled accounts. */
export async function activePlimailRows(db: Database): Promise<AutoreplyRow[]> {
  const { rows } = await sql<Raw>`
    SELECT s.account_id, s.user_id, s.enabled, s.start_date::text AS start_date,
      s.end_date::text AS end_date, s.time_zone, s.subject_mode, s.subject, s.body_text, s.body_html,
      s.interval_days, s.mode, s.engine, s.engine_reason, s.enabled_at, s.scan_cursor, s.updated_at,
      s.sieve_pending, s.sieve_failed_pass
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

export type Claim =
  | { claimed: true; previous: Map<string, Date | null> }
  | { claimed: false; why: 'window' | 'capped' | 'stopped' };

/**
 * Claims the reply to a sender known by `keys` (its envelope and From addresses), in one transaction under a
 * per-account lock (every claimer takes it): only while the reply is still on and runs on Plimail (a save that
 * turns it off or moves it to Sieve stops the run at the next claim), only under the hourly cap, and only when
 * none of the keys got a reply within `days`. The winner writes now as the last reply of every key; `previous`
 * is what to put back if the send fails.
 */
export async function claimReply(
  db: Database,
  accountId: string,
  keys: readonly string[],
  days: number,
  maxPerHour: number,
): Promise<Claim> {
  const senders = [...new Set(keys.map((k) => k.trim().toLowerCase()).filter(Boolean))];
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${CLAIM_LOCK}, hashtext(${accountId}))`.execute(trx);
    const live = await sql<{ n: number }>`
      SELECT 1 AS n FROM mail_autoreply_settings
      WHERE account_id = ${accountId} AND enabled AND engine = 'plimail'`.execute(trx);
    if (live.rows.length === 0) return { claimed: false, why: 'stopped' } as const;
    // the cap counts replies, not keys: one reply writes one row per key
    const recent = await sql<{ n: string | number }>`
      SELECT count(DISTINCT last_replied_at) AS n FROM mail_autoreply_log
      WHERE account_id = ${accountId} AND last_replied_at > NOW() - interval '1 hour'`.execute(trx);
    if (Number(recent.rows[0]?.n ?? 0) >= maxPerHour) return { claimed: false, why: 'capped' } as const;
    const before = await sql<{ sender: string; last_replied_at: Date | string; recent: boolean }>`
      SELECT sender, last_replied_at, last_replied_at > NOW() - make_interval(days => ${days}) AS recent
      FROM mail_autoreply_log
      WHERE account_id = ${accountId} AND sender = ANY(${sql.val(senders)}::text[])`.execute(trx);
    if (before.rows.some((r) => r.recent)) return { claimed: false, why: 'window' } as const;
    const previous = new Map<string, Date | null>(senders.map((k) => [k, null]));
    for (const r of before.rows) previous.set(r.sender, new Date(r.last_replied_at));
    for (const sender of senders) {
      await sql`
        INSERT INTO mail_autoreply_log (account_id, sender, last_replied_at) VALUES (${accountId}, ${sender}, NOW())
        ON CONFLICT (account_id, sender) DO UPDATE SET last_replied_at = NOW()`.execute(trx);
    }
    return { claimed: true, previous } as const;
  });
}

/** Key space of the claim's advisory lock (the second key is the account). */
const CLAIM_LOCK = 7_361_205;

/** Undoes a claim whose reply was not sent: every key gets its previous value back. */
export async function releaseReply(
  db: Database,
  accountId: string,
  previous: ReadonlyMap<string, Date | null>,
): Promise<void> {
  for (const [sender, at] of previous) {
    if (at === null) {
      await sql`DELETE FROM mail_autoreply_log WHERE account_id = ${accountId} AND sender = ${sender}`.execute(
        db,
      );
    } else {
      await sql`UPDATE mail_autoreply_log SET last_replied_at = ${at}
        WHERE account_id = ${accountId} AND sender = ${sender}`.execute(db);
    }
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

/** Removes log rows older than 30 days (the longest window): they can no longer hold a reply back. */
export async function pruneLog(db: Database): Promise<void> {
  await sql`DELETE FROM mail_autoreply_log WHERE last_replied_at < NOW() - interval '31 days'`.execute(db);
}

/**
 * A vacation written on the server by another way (the old backend, the server filters route): recorded as a
 * reply that runs on Sieve, so the two engines stay one. On: the row runs on Sieve with that text (Plimail
 * stops answering). Off: a row on Sieve is turned off; a row on Plimail is left as it is.
 */
export async function recordSieveVacation(
  db: Database,
  account: { accountId: string; userId: string },
  v: {
    enabled: boolean;
    subject: string;
    body: string;
    start: string | null;
    end: string | null;
    days: number;
  },
): Promise<void> {
  if (!v.enabled) {
    await sql`UPDATE mail_autoreply_settings SET enabled = FALSE, sieve_pending = FALSE, updated_at = NOW()
      WHERE account_id = ${account.accountId} AND engine = 'sieve'`.execute(db);
    return;
  }
  await sql`
    INSERT INTO mail_autoreply_settings AS t (account_id, user_id, enabled, start_date, end_date, subject_mode,
      subject, body_text, interval_days, mode, engine, updated_at)
    VALUES (${account.accountId}, ${account.userId}, TRUE, ${v.start}::date, ${v.end}::date,
      ${v.subject ? 'custom' : 'reply'}, ${v.subject}, ${v.body}, ${v.days}, 'auto', 'sieve', NOW())
    ON CONFLICT (account_id) DO UPDATE SET enabled = TRUE, start_date = EXCLUDED.start_date,
      end_date = EXCLUDED.end_date, subject_mode = EXCLUDED.subject_mode, subject = EXCLUDED.subject,
      body_text = EXCLUDED.body_text, body_html = NULL, interval_days = EXCLUDED.interval_days, engine = 'sieve',
      engine_reason = NULL, sieve_pending = FALSE, sieve_retry_at = NULL, updated_at = NOW()`.execute(db);
}

/** Like recordSieveVacation, only when the account has no row yet (a vacation found on the server). */
export async function importSieveVacation(
  db: Database,
  account: { accountId: string; userId: string },
  v: {
    enabled: boolean;
    subject: string;
    body: string;
    start: string | null;
    end: string | null;
    days: number;
  },
): Promise<void> {
  await sql`
    INSERT INTO mail_autoreply_settings (account_id, user_id, enabled, start_date, end_date, subject_mode,
      subject, body_text, interval_days, mode, engine, updated_at)
    VALUES (${account.accountId}, ${account.userId}, ${v.enabled}, ${v.start}::date, ${v.end}::date,
      ${v.subject ? 'custom' : 'reply'}, ${v.subject}, ${v.body}, ${v.days}, 'auto', 'sieve', NOW())
    ON CONFLICT (account_id) DO NOTHING`.execute(db);
}

/** Rows whose Sieve side must be written again (pending) or tried again (auto mode after a transient failure). */
export async function sieveWork(db: Database, transient: readonly string[]): Promise<AutoreplyRow[]> {
  const { rows } = await sql<Raw>`
    SELECT ${COLUMNS} FROM mail_autoreply_settings
    WHERE (sieve_retry_at IS NULL OR sieve_retry_at <= NOW())
      AND (sieve_pending
        OR (enabled AND mode = 'auto' AND engine = 'plimail' AND body_html IS NULL
          AND (engine_reason = ANY(${sql.val([...transient])}::text[]) OR engine_reason = 'auth_failed')))
    LIMIT 50`.execute(db);
  return rows.map(fromRaw);
}

/** A failed try: next one in `ms`; `failedPass` set when the server refused the login with that password. */
export async function sieveRetryLater(
  db: Database,
  accountId: string,
  ms: number,
  failedPass: string | null = null,
): Promise<void> {
  await sql`UPDATE mail_autoreply_settings SET sieve_retry_at = NOW() + make_interval(secs => ${ms / 1000}),
      sieve_failed_pass = coalesce(${failedPass}, sieve_failed_pass)
    WHERE account_id = ${accountId}`.execute(db);
}

/**
 * After the server's vacation was written from `seen`: clears the pending mark, and moves a reply on Plimail to
 * Sieve, only if nobody saved since. False when the row changed meanwhile (the caller writes the server again).
 */
export async function sieveWritten(db: Database, seen: AutoreplyRow, toSieve: boolean): Promise<boolean> {
  const { rows } = await sql<{ account_id: string }>`
    UPDATE mail_autoreply_settings SET sieve_pending = FALSE, sieve_retry_at = NULL, sieve_failed_pass = NULL,
      engine = CASE WHEN ${toSieve} THEN 'sieve' ELSE engine END,
      engine_reason = CASE WHEN ${toSieve} THEN NULL ELSE engine_reason END
    WHERE account_id = ${seen.accountId} AND enabled = ${seen.enabled} AND mode = ${seen.mode}
      AND start_date IS NOT DISTINCT FROM ${seen.startDate}::date AND end_date IS NOT DISTINCT FROM ${seen.endDate}::date
      AND subject_mode = ${seen.subjectMode} AND body_html IS NOT DISTINCT FROM ${seen.bodyHtml}
      AND coalesce(engine, '') = ${seen.engine ?? ''} AND sieve_pending = ${seen.sievePending}
      AND body_text = ${seen.bodyText} AND subject = ${seen.subject} AND interval_days = ${seen.intervalDays}
    RETURNING account_id`.execute(db);
  return rows.length > 0;
}

export async function markSievePending(db: Database, accountId: string): Promise<void> {
  await sql`UPDATE mail_autoreply_settings SET sieve_pending = TRUE, sieve_retry_at = NULL
    WHERE account_id = ${accountId}`.execute(db);
}
