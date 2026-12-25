// The `X-Idempotency-Key`s of sends in Postgres (specs/api/mail-send.md, "Idempotency of a send"), so that a
// deploy or a restart between two retries of the native app does not send the message twice. Same rules as
// the in-memory `IdempotencyCache` of @plimail/smtp: an in-flight marker for 5 min, the answer for 24 h,
// per user. Table `send_idempotency` (migrations 0062 and 0106); expired rows are skipped, then pruned.
import type { Database } from '@plimail/core';
import {
  IDEMPOTENCY_INFLIGHT_TTL_MS,
  IDEMPOTENCY_RESULT_TTL_MS,
  type IdempotencyEntry,
  type IdempotencyKeys,
  type IdempotencyValue,
  type SendContent,
} from '@plimail/smtp';
import { sql } from 'kysely';

type Stored = Exclude<IdempotencyValue, 'inflight'>;

const json = (v: SendContent | null | undefined) => sql`${v ? JSON.stringify(v) : null}::jsonb`;

export class PgIdempotencyKeys implements IdempotencyKeys {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async get(userId: string, key: string): Promise<IdempotencyValue | null> {
    return (await this.entry(userId, key))?.value ?? null;
  }

  async entry(userId: string, key: string): Promise<IdempotencyEntry | null> {
    const { rows } = await sql<{ value: Stored | null; content: SendContent | null }>`
      SELECT value, content FROM send_idempotency
       WHERE user_id = ${userId}::uuid AND key = ${key} AND expires_at > NOW()`.execute(this.db);
    const [row] = rows;
    if (!row) return null;
    return { value: row.value ?? 'inflight', content: row.content };
  }

  /** One statement: of two concurrent reservations (two replicas, two retries) only one inserts or revives. */
  async reserve(userId: string, key: string, content: SendContent | null = null): Promise<boolean> {
    const until = sql`NOW() + make_interval(secs => ${IDEMPOTENCY_INFLIGHT_TTL_MS / 1000})`;
    const { rows } = await sql<{ key: string }>`
      INSERT INTO send_idempotency (user_id, key, value, content, expires_at)
      VALUES (${userId}::uuid, ${key}, NULL, ${json(content)}, ${until})
      ON CONFLICT (user_id, key) DO UPDATE
         SET value = NULL, content = EXCLUDED.content, expires_at = EXCLUDED.expires_at
       WHERE send_idempotency.expires_at <= NOW()
      RETURNING key`.execute(this.db);
    return rows.length === 1;
  }

  async store(userId: string, key: string, value: Stored, content?: SendContent | null): Promise<void> {
    const until = sql`NOW() + make_interval(secs => ${IDEMPOTENCY_RESULT_TTL_MS / 1000})`;
    await sql`
      INSERT INTO send_idempotency (user_id, key, value, content, expires_at)
      VALUES (${userId}::uuid, ${key}, ${JSON.stringify(value)}::jsonb, ${json(content)}, ${until})
      ON CONFLICT (user_id, key) DO UPDATE
         SET value = EXCLUDED.value, content = COALESCE(EXCLUDED.content, send_idempotency.content),
             expires_at = EXCLUDED.expires_at`.execute(this.db);
    // The user's expired keys go with each new answer: rows stay bounded by what a user sends in 24 h.
    await sql`DELETE FROM send_idempotency WHERE user_id = ${userId}::uuid AND expires_at <= NOW()`.execute(
      this.db,
    );
  }

  async release(userId: string, key: string): Promise<void> {
    await sql`DELETE FROM send_idempotency WHERE user_id = ${userId}::uuid AND key = ${key}`.execute(this.db);
  }

  /** One statement: deletes the row only while it is still this held answer, never started. */
  async releaseLost(userId: string, key: string, pendingId: string): Promise<boolean> {
    const { rows } = await sql<{ key: string }>`
      DELETE FROM send_idempotency
       WHERE user_id = ${userId}::uuid AND key = ${key} AND expires_at > NOW()
         AND value->>'pendingId' = ${pendingId} AND value ? 'pending' AND NOT (value ? 'started')
      RETURNING key`.execute(this.db);
    return rows.length === 1;
  }
}
