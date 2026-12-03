// The startup migrations against a real PostgreSQL (the lab's, port 5433): concurrent starts and a restart.
// Skipped unless PLIMAIL_TEST_DATABASE_URL is set. See test/README.md.
import { randomBytes } from 'node:crypto';
import { createDb, createLogger } from '@plimail/core';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureBaseSchema, loadBaselineSchema } from '../src/baseline.ts';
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

  it('the pool statement timeout cancels slow requests but not the base schema and the migrations', async () => {
    const name = `plimail_test_${randomBytes(6).toString('hex')}`;
    const target = new URL(url as string);
    target.pathname = `/${name}`;
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const { db, pool } = createDb(
      { databaseUrl: target.toString(), dbStatementTimeoutMs: 100 },
      createLogger({ logLevel: 'silent' }),
    );
    try {
      // One statement slower than the timeout, as a large index or backfill would be, before the dump (which
      // lifts the timeout itself with its own `SET statement_timeout = 0`).
      const slow = () => {
        const schema = loadBaselineSchema();
        return { ...schema, statements: ['SELECT pg_sleep(0.3)', ...schema.statements] };
      };
      expect(await ensureBaseSchema(db, undefined, slow)).toBe('applied');
      await applyMigrations(db);
      await expect(pool.query('SELECT pg_sleep(0.3)')).rejects.toMatchObject({ code: '57014' });
    } finally {
      await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  });
});
