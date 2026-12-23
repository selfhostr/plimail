// The startup migrations against a real PostgreSQL (the lab's, port 5433): concurrent starts and a restart.
// Skipped unless PLIMAIL_TEST_DATABASE_URL is set. See test/README.md.
import { randomBytes } from 'node:crypto';
import { createDb, createLogger } from '@plimail/core';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ensureBaseSchema, loadBaselineSchema } from '../src/baseline.ts';
import { statementNeeded } from '../src/migrationLocks.ts';
import { applyMigrations, MIGRATIONS, MigrationLockTimeoutError } from '../src/migrations.ts';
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

  // Audit v1-readiness-5 P1-1: a session idle in a transaction must not hold the start without end.
  describe('locks', () => {
    const TRACKED = [
      'messages',
      'folders',
      'email_accounts',
      'account_aliases',
      'account_notification_folders',
      'account_notification_places',
      'folder_sync_exclusions',
      'users',
      // 0061_sync_more_kinds
      'calendars',
      'calendar_events',
      'caldav_accounts',
      'carddav_accounts',
      'carddav_books',
      'carddav_cards',
      'contacts',
      'email_account_verifications',
    ];
    const holder = async (sqlText: string) => {
      // Another session on the test database (the kind is postgres here).
      const client = await (testDb.pool as unknown as pg.Pool).connect();
      await client.query('BEGIN');
      await client.query(sqlText);
      return client;
    };

    // A WHEN clause Postgres stores rewritten (pg_get_triggerdef differs from the statement): skipped by its
    // fingerprint comment.
    const migrations = [
      ...MIGRATIONS,
      {
        name: '9999_when',
        statements: [
          `CREATE OR REPLACE TRIGGER plimail_test_when AFTER UPDATE ON messages FOR EACH ROW
            WHEN (ROW(NEW.is_read, NEW.is_starred) IS DISTINCT FROM ROW(OLD.is_read, OLD.is_starred))
            EXECUTE FUNCTION public.plimail_sync_account_parts()`,
        ],
      },
    ];

    it('a second start with everything in place takes no lock on the tracked tables', async () => {
      await applyMigrations(testDb.db, { migrations });
      // EXCLUSIVE lets only plain reads through: a CREATE TRIGGER or CREATE INDEX on them would wait.
      const client = await holder(`LOCK TABLE ${TRACKED.join(', ')} IN EXCLUSIVE MODE`);
      try {
        const started = Date.now();
        await applyMigrations(testDb.db, { migrations, lockTimeoutMs: 2_000, retryDelaysMs: [] });
        expect(Date.now() - started).toBeLessThan(2_000);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('after a start, no trigger of 0056, 0059 or 0061 is needed again (their WHEN clauses included)', async () => {
      await applyMigrations(testDb.db);
      const ours = MIGRATIONS.filter((m) => /^00(56|59|61)_/.test(m.name))
        .flatMap((m) => m.statements)
        .filter((st) => st.startsWith('CREATE OR REPLACE TRIGGER'));
      expect(ours.length).toBeGreaterThan(30);
      const needed: string[] = [];
      for (const st of ours) if (await statementNeeded(testDb.db, st)) needed.push(st.slice(0, 80));
      expect(needed).toEqual([]);
    });

    it('a trigger to replace behind a writer idle in transaction fails fast and says who holds the lock', async () => {
      await testDb.pool.query('DROP TRIGGER plimail_sync_messages_upd ON messages');
      // A writer that went idle in its transaction: ROW EXCLUSIVE on messages, which CREATE TRIGGER waits for.
      const client = await holder('LOCK TABLE messages IN ROW EXCLUSIVE MODE');
      const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
      try {
        const sleeps: number[] = [];
        const warn = vi.fn();
        const started = Date.now();
        const err = await applyMigrations(testDb.db, {
          lockTimeoutMs: 500,
          retryDelaysMs: [10],
          log: { warn },
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        }).catch((e) => e);
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(err).toBeInstanceOf(MigrationLockTimeoutError);
        expect(err.message).toContain(
          'migration 0056_sync_changes waited more than 0.5 s for a lock on messages, 2 times',
        );
        expect(err.message).toContain(`pid ${pid} (idle in transaction`);
        expect(err.message).toContain(`SELECT pg_terminate_backend(${pid})`);
        expect(sleeps).toEqual([10]);
        expect(warn).toHaveBeenCalledTimes(1);
        // Writers are not held behind the start any more.
        await testDb.pool.query('UPDATE messages SET is_read = is_read WHERE false');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      await applyMigrations(testDb.db, { lockTimeoutMs: 2_000, retryDelaysMs: [] });
      const { rows } = await testDb.pool.query(
        "SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'plimail_sync_messages_upd'",
      );
      expect(rows[0].n).toBe(1);
    });

    it('a second replica still waits for the first one past the lock timeout', async () => {
      const client = await holder('SELECT pg_advisory_xact_lock(7361204919)');
      try {
        const run = applyMigrations(testDb.db, { lockTimeoutMs: 200, retryDelaysMs: [] });
        await new Promise((r) => setTimeout(r, 800));
        await client.query('ROLLBACK');
        await run;
      } finally {
        client.release();
      }
    });
  });
});
