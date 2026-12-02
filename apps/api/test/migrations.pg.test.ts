// The startup migrations against a real PostgreSQL (the lab's, port 5433): concurrent starts and a restart.
// Skipped unless PLIMAIL_TEST_DATABASE_URL is set. See test/README.md.
import { afterAll, describe, expect, it } from 'vitest';
import { applyMigrations } from '../src/migrations.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);

describe.skipIf(!url)('applyMigrations on PostgreSQL', () => {
  afterAll(() => testDb.close?.());

  it('concurrent starts and restarts neither fail nor change the schema', async () => {
    const count = async (name: string) =>
      (
        await testDb.pool.query(
          'SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = $1',
          [name],
        )
      ).rows[0].n;
    await Promise.all(Array.from({ length: 6 }, () => applyMigrations(testDb.db)));
    await applyMigrations(testDb.db);
    expect(await count('pending_flag_pushes')).toBe(1);
    expect(await count('sessions')).toBe(1);
    const { rows } = await testDb.pool.query('SELECT count(*)::int AS n FROM system_settings');
    expect(rows[0].n).toBe(10);
  });
});
