// Mailed codes and links that can no longer be used: a day after their end nothing needs them, and each one dates a
// sign-in or holds an address. Invitations stay 30 days: the administration shows the used and expired ones.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

const DAY = 24 * 3_600_000;
const KEPT: Record<string, number> = {
  email_otp_tokens: DAY,
  password_reset_tokens: DAY,
  recovery_email_changes: DAY,
  invites: 30 * DAY,
};

/** Deletes them; main.ts runs it every hour. */
export async function pruneExpiredCodes(db: Database, now: number = Date.now()): Promise<void> {
  for (const [table, kept] of Object.entries(KEPT)) {
    const before = new Date(now - kept).toISOString();
    await sql`DELETE FROM ${sql.table(table)} WHERE expires_at < ${before}::timestamptz`.execute(db);
  }
}
