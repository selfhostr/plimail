// The `X-Idempotency-Key`s of sends in Postgres (specs/api/mail-send.md, "Idempotency of a send"), so that a
// deploy or a restart between two retries of the native app does not send the message twice. Same rules as
// the in-memory `IdempotencyCache` of @plimail/smtp: an in-flight marker for 5 min, the answer for 24 h,
// per user. Table `send_idempotency` (migrations 0062 and 0106); expired rows are skipped, then pruned.
import type { Database } from '@plimail/core';
import {
  IDEMPOTENCY_INFLIGHT_TTL_MS,
  IDEMPOTENCY_RESULT_TTL_MS,
  IDEMPOTENCY_TRACE_MS,
  type IdempotencyEntry,
  type IdempotencyKeys,
  type IdempotencyValue,
  type Reserved,
  type SendContent,
} from '@plimail/smtp';
import { type RawBuilder, sql } from 'kysely';

type Stored = Exclude<IdempotencyValue, 'inflight'>;

const AGAIN = sql`'{"again": true}'::jsonb`;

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

  /**
   * One statement: of two concurrent reservations (two replicas, two retries) only one inserts or revives. A revived key
   * is marked `again` in its content, for as long as the row lives.
   */
  async reserve(userId: string, key: string, content: SendContent | null = null): Promise<Reserved> {
    const until = sql`NOW() + make_interval(secs => ${IDEMPOTENCY_INFLIGHT_TTL_MS / 1000})`;
    const { rows } = await sql<{ again: boolean }>`
      INSERT INTO send_idempotency (user_id, key, value, content, expires_at)
      VALUES (${userId}::uuid, ${key}, NULL, ${content ? JSON.stringify(content) : null}::jsonb, ${until})
      ON CONFLICT (user_id, key) DO UPDATE
         SET value = NULL, content = COALESCE(EXCLUDED.content, '{}'::jsonb) || ${AGAIN},
             expires_at = EXCLUDED.expires_at
       WHERE send_idempotency.expires_at <= NOW()
      RETURNING COALESCE(content ? 'again', false) AS again`.execute(this.db);
    const [row] = rows;
    return row ? (row.again ? 'again' : 'fresh') : false;
  }

  async store(userId: string, key: string, value: Stored): Promise<void> {
    const until = sql`NOW() + make_interval(secs => ${IDEMPOTENCY_RESULT_TTL_MS / 1000})`;
    await sql`
      INSERT INTO send_idempotency (user_id, key, value, expires_at)
      VALUES (${userId}::uuid, ${key}, ${JSON.stringify(value)}::jsonb, ${until})
      ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`.execute(
      this.db,
    );
    // The user's old keys go with each new answer: rows stay bounded by what a user sends in a week.
    await sql`
      DELETE FROM send_idempotency
       WHERE user_id = ${userId}::uuid
         AND expires_at <= NOW() - make_interval(secs => ${IDEMPOTENCY_TRACE_MS / 1000})`.execute(this.db);
  }

  async release(userId: string, key: string): Promise<void> {
    await this.free(sql`user_id = ${userId}::uuid AND key = ${key}`);
  }

  /** Only while it is still this held answer, never started unless it `failed`. */
  async releaseLost(userId: string, key: string, pendingId: string, failed = false): Promise<boolean> {
    return this.free(sql`user_id = ${userId}::uuid AND key = ${key} AND expires_at > NOW()
      AND value->>'pendingId' = ${pendingId} AND value ? 'pending' AND (${failed}::boolean OR NOT (value ? 'started'))`);
  }

  /** Deletes the row; one marked `again` lapses instead, and keeps its mark. */
  private async free(which: RawBuilder<unknown>): Promise<boolean> {
    const gone = await sql`
      DELETE FROM send_idempotency WHERE ${which} AND NOT COALESCE(content ? 'again', false)
      RETURNING key`.execute(this.db);
    if (gone.rows.length) return true;
    const lapsed = await sql`
      UPDATE send_idempotency SET value = NULL, content = ${AGAIN}, expires_at = NOW()
       WHERE ${which} AND content ? 'again'
      RETURNING key`.execute(this.db);
    return lapsed.rows.length === 1;
  }
}
