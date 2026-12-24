// Mailed codes and links that can no longer be used: a day after their end nothing needs them, and each one dates a
// sign-in or holds an address. Invitations stay: the administration shows them, used and expired ones included.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

const TABLES = ['email_otp_tokens', 'password_reset_tokens', 'recovery_email_changes'];

/** Deletes them; main.ts runs it every hour. */
export async function pruneExpiredCodes(db: Database, now: number = Date.now()): Promise<void> {
  const before = new Date(now - 24 * 3_600_000).toISOString();
  for (const table of TABLES)
    await sql`DELETE FROM ${sql.table(table)} WHERE expires_at < ${before}::timestamptz`.execute(db);
}
