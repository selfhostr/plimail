// Test database for the calendar and contacts tests: the shared helper (src/testing/db.ts), which loads the
// real schema into PGlite or, with PLIMAIL_TEST_DATABASE_URL, into a throwaway Postgres database.
import type { Database } from '@plimail/core';
import { createTestDb, type TestDb } from '../testing/db.ts';

export type PgliteDb = TestDb;

/** A fresh database with the schema; one per test file (or per test), closed afterwards. */
export const createPgliteDb = (): Promise<PgliteDb> => createTestDb();

/** Inserts a user and returns its id. */
export async function addUser(
  db: Database,
  username = `user-${Math.random().toString(36).slice(2, 8)}`,
  extra: { password_hash?: string | null; totp_enabled?: boolean; is_admin?: boolean } = {},
): Promise<string> {
  const row = await db
    .insertInto('users')
    .values({ username, ...extra })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}
