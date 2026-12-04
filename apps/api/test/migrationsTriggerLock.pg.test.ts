// The trigger rule of applyMigrations against a real Postgres (lock waits do not exist in PGlite): a CREATE
// TRIGGER waits at most TRIGGER_LOCK_TIMEOUT_MS per attempt behind an open writer, an older trigger is kept
// with a warning, a missing one fails the start, and a trigger already in place takes no lock at all.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyMigrations, TRIGGER_ATTEMPTS, TriggerLockTimeout } from '../src/migrations.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();

describe.skipIf(!url)('migrations: our triggers and the table locks', { timeout: 120_000 }, () => {
  let t: TestDb;
  let writer: pg.Client;
  beforeAll(async () => {
    t = await createTestDb({ backend: 'postgres' });
    const [{ db }] = (await t.pool.query('SELECT current_database() AS db')).rows;
    const u = new URL(url as string);
    u.pathname = `/${db}`;
    writer = new pg.Client({ connectionString: u.toString() });
    await writer.connect();
  });
  afterAll(async () => {
    await writer?.end();
    await t?.close();
  });

  /** An open transaction holding the lock every writer of `messages` holds. */
  const holdWriterLock = async () => {
    await writer.query('BEGIN');
    await writer.query('LOCK TABLE messages IN ROW EXCLUSIVE MODE');
  };
  const release = () => writer.query('ROLLBACK');
  const warnings: string[] = [];
  const log = { warn: (_: object, msg: string) => void warnings.push(msg) };
  const noSleep = { sleep: async () => {} };

  it('a start with every trigger in place does not wait behind a writer', async () => {
    await holdWriterLock();
    try {
      const started = Date.now();
      await applyMigrations(t.db, log, noSleep);
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      await release();
    }
  });

  it('an outdated trigger is kept with one warning when the table stays locked, then replaced', async () => {
    await t.pool.query('COMMENT ON TRIGGER plimail_sync_messages_upd ON messages IS NULL');
    await holdWriterLock();
    try {
      warnings.length = 0;
      await applyMigrations(t.db, log, noSleep);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/previous version/);
    } finally {
      await release();
    }
    const comment = async () =>
      (
        await t.pool.query(
          "SELECT obj_description(oid, 'pg_trigger') AS c FROM pg_trigger WHERE tgname = 'plimail_sync_messages_upd'",
        )
      ).rows[0].c;
    expect(await comment()).toBeNull();
    await applyMigrations(t.db, log, noSleep);
    expect(await comment()).toMatch(/^plimail:/);
  });

  it('a missing trigger fails the start after its attempts, and nothing of that start is kept', async () => {
    await t.pool.query('DROP TRIGGER plimail_sync_messages_upd ON messages');
    await holdWriterLock();
    let sleeps = 0;
    try {
      await expect(applyMigrations(t.db, log, { sleep: async () => void sleeps++ })).rejects.toBeInstanceOf(
        TriggerLockTimeout,
      );
      expect(sleeps).toBe(TRIGGER_ATTEMPTS - 1);
    } finally {
      await release();
    }
    const has = async () =>
      (
        await t.pool.query(
          "SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'plimail_sync_messages_upd'",
        )
      ).rows[0].n;
    expect(await has()).toBe(0);
    await applyMigrations(t.db, log, noSleep);
    expect(await has()).toBe(1);
  });
});
