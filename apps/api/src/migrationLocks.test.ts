import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  isLockTimeout,
  lockedTable,
  lockTimeoutMessage,
  normalizeTriggerDef,
  statementNeeded,
} from './migrationLocks.ts';
import { applyMigrations, MIGRATIONS, MigrationLockTimeoutError } from './migrations.ts';
import { createTestDb, type TestDb } from './testing/db.ts';

const triggers = MIGRATIONS.flatMap((m) => m.statements).filter((s) =>
  /^\s*CREATE OR REPLACE TRIGGER/.test(s),
);
const indexes = MIGRATIONS.flatMap((m) => m.statements).filter((s) =>
  /^\s*CREATE (UNIQUE )?INDEX IF NOT EXISTS/.test(s),
);

describe('statementNeeded', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(() => t.close());

  it('skips every trigger and index of the migrations once they are in place', async () => {
    expect(triggers.length).toBeGreaterThanOrEqual(20);
    for (const s of [...triggers, ...indexes]) expect(await statementNeeded(t.db, s), s).toBe(false);
  });

  it('runs a trigger whose definition, state or existence differs, and an index that is missing', async () => {
    const ins = triggers.find((s) => s.includes('plimail_sync_messages_ins')) as string;
    await t.pool.query('DROP TRIGGER plimail_sync_messages_ins ON messages');
    expect(await statementNeeded(t.db, ins)).toBe(true);
    // Same name, another event: not the same trigger.
    await t.pool.query(`CREATE TRIGGER plimail_sync_messages_ins AFTER UPDATE ON messages
      FOR EACH STATEMENT EXECUTE FUNCTION public.plimail_sync_forget_user()`);
    expect(await statementNeeded(t.db, ins)).toBe(true);
    await applyMigrations(t.db);
    expect(await statementNeeded(t.db, ins)).toBe(false);
    await t.pool.query('ALTER TABLE messages DISABLE TRIGGER plimail_sync_messages_ins');
    expect(await statementNeeded(t.db, ins)).toBe(true);
    await applyMigrations(t.db);
    expect(await statementNeeded(t.db, ins)).toBe(false);
    await t.pool.query('DROP INDEX idx_messages_thread_page');
    expect(
      await statementNeeded(t.db, indexes.find((s) => s.includes('idx_messages_thread_page')) as string),
    ).toBe(true);
    await applyMigrations(t.db);
    expect(
      (await t.pool.query(`SELECT to_regclass('idx_messages_thread_page') AS r`)).rows[0].r,
    ).not.toBeNull();
  });

  it('skips a column that exists, and runs one that is missing or a statement that does more', async () => {
    const columns = MIGRATIONS.flatMap((m) => m.statements).filter((s) =>
      /^\s*ALTER TABLE \S+ ADD COLUMN IF NOT EXISTS/.test(s),
    );
    expect(columns.length).toBeGreaterThanOrEqual(6);
    for (const s of columns) expect(await statementNeeded(t.db, s), s).toBe(false);
    const add = 'ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_verified BOOLEAN';
    await t.pool.query('ALTER TABLE messages DROP COLUMN sender_verified');
    expect(await statementNeeded(t.db, add)).toBe(true);
    await applyMigrations(t.db);
    expect(await statementNeeded(t.db, add)).toBe(false);
    // A second action after the column is never skipped.
    expect(await statementNeeded(t.db, `${add}, ADD COLUMN IF NOT EXISTS not_there TEXT`)).toBe(true);
    expect(await statementNeeded(t.db, 'ALTER TABLE not_there ADD COLUMN IF NOT EXISTS a TEXT')).toBe(true);
  });

  it('every trigger of the migrations carries its fingerprint', async () => {
    const { rows } = await t.pool.query(
      `SELECT t.tgname, obj_description(t.oid, 'pg_trigger') AS c FROM pg_trigger t WHERE t.tgname LIKE 'plimail_%'`,
    );
    expect(rows.length).toBe(triggers.length);
    for (const r of rows) expect(r.c, r.tgname).toMatch(/^plimail:[0-9a-f]{64}:[0-9a-f]{64}$/);
  });

  it('skips a WHEN trigger Postgres rewrote, by its fingerprint, and nothing else', async () => {
    const when = `CREATE OR REPLACE TRIGGER plimail_test_when AFTER UPDATE ON messages FOR EACH ROW
      WHEN (ROW(NEW.is_read, NEW.is_starred) IS DISTINCT FROM ROW(OLD.is_read, OLD.is_starred))
      EXECUTE FUNCTION public.plimail_sync_account_parts()`;
    const migrations = [...MIGRATIONS, { name: '9999_when', statements: [when] }];
    await applyMigrations(t.db, { migrations });
    expect(await statementNeeded(t.db, when)).toBe(false);
    // The stored text is not the statement's: without the fingerprint it would run at every start.
    await t.pool.query('COMMENT ON TRIGGER plimail_test_when ON messages IS NULL');
    expect(await statementNeeded(t.db, when)).toBe(true);
    await applyMigrations(t.db, { migrations });
    expect(await statementNeeded(t.db, when)).toBe(false);
    // Another statement under the same name.
    expect(await statementNeeded(t.db, when.replace('NEW.is_starred', 'NEW.is_deleted'))).toBe(true);
    // Replaced by hand: CREATE OR REPLACE keeps the comment, the stored definition no longer matches it.
    await t.pool.query(`CREATE OR REPLACE TRIGGER plimail_test_when AFTER UPDATE ON messages FOR EACH ROW
      WHEN (NEW.is_read IS DISTINCT FROM OLD.is_read) EXECUTE FUNCTION public.plimail_sync_account_parts()`);
    expect(
      (
        await t.pool.query(
          `SELECT obj_description(oid, 'pg_trigger') AS c FROM pg_trigger WHERE tgname = 'plimail_test_when'`,
        )
      ).rows[0].c,
    ).toMatch(/^plimail:/);
    expect(await statementNeeded(t.db, when)).toBe(true);
    await t.pool.query('DROP TRIGGER plimail_test_when ON messages');
  });

  it('runs every other statement', async () => {
    expect(await statementNeeded(t.db, 'CREATE TABLE IF NOT EXISTS sessions (id text)')).toBe(true);
  });
});

describe('normalizeTriggerDef', () => {
  it('reads CREATE OR REPLACE and the schema qualifiers as pg_get_triggerdef writes them', () => {
    expect(
      normalizeTriggerDef(`CREATE OR REPLACE TRIGGER a AFTER INSERT ON messages
        REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.f()`),
    ).toBe(
      normalizeTriggerDef(
        'CREATE TRIGGER a AFTER INSERT ON public.messages REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION f()',
      ),
    );
    expect(
      normalizeTriggerDef('CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION f()'),
    ).not.toBe(
      normalizeTriggerDef('CREATE TRIGGER a AFTER INSERT ON m FOR EACH STATEMENT EXECUTE FUNCTION f()'),
    );
  });
});

describe('normalizeTriggerDef, what it never takes for the same trigger', () => {
  const pairs: [string, string][] = [
    [
      'CREATE TRIGGER a AFTER UPDATE ON m FOR EACH ROW WHEN (OLD.x IS DISTINCT FROM NEW.y) EXECUTE FUNCTION f()',
      'CREATE TRIGGER a AFTER UPDATE ON m FOR EACH ROW WHEN (NEW.x IS DISTINCT FROM OLD.y) EXECUTE FUNCTION f()',
    ],
    [
      "CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION f('a.b')",
      "CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION f('c.b')",
    ],
    [
      "CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION f('a  b')",
      "CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION f('a b')",
    ],
    [
      "CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION f('public.x')",
      "CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION f('x')",
    ],
    [
      'CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION other.f()',
      'CREATE TRIGGER a AFTER INSERT ON m FOR EACH ROW EXECUTE FUNCTION public.f()',
    ],
    [
      'CREATE TRIGGER a AFTER INSERT ON other.m FOR EACH ROW EXECUTE FUNCTION f()',
      'CREATE TRIGGER a AFTER INSERT ON public.m FOR EACH ROW EXECUTE FUNCTION f()',
    ],
  ];
  it.each(pairs)('%s', (a, b) => {
    expect(normalizeTriggerDef(a)).not.toBe(normalizeTriggerDef(b));
  });

  it('still drops public. before the table and the function, outside literals', () => {
    expect(
      normalizeTriggerDef(
        "CREATE OR REPLACE TRIGGER a AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION public.f('public.x')",
      ),
    ).toBe("CREATE TRIGGER a AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION f('public.x')");
    expect(
      normalizeTriggerDef(
        'CREATE TRIGGER a AFTER INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION f()',
      ),
    ).toBe('CREATE TRIGGER a AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION f()');
  });
});

describe('lockedTable', () => {
  it('names the table each kind of statement locks', () => {
    expect(lockedTable(triggers.find((s) => s.includes('account_aliases')) as string)).toBe(
      'account_aliases',
    );
    expect(lockedTable(indexes.find((s) => s.includes('idx_messages_thread_page')) as string)).toBe(
      'messages',
    );
    expect(lockedTable(MIGRATIONS.find((m) => m.name.startsWith('0004'))?.statements[0] as string)).toBe(
      'users',
    );
    expect(lockedTable(MIGRATIONS.find((m) => m.name.startsWith('0002'))?.statements[0] as string)).toBe(
      'system_settings',
    );
    expect(lockedTable('CREATE TABLE IF NOT EXISTS x (id int)')).toBeUndefined();
  });
});

describe('lockTimeoutMessage', () => {
  it('says which migration, which table, who holds it and what to do', () => {
    const text = lockTimeoutMessage({
      migration: '0056_sync_changes',
      table: 'messages',
      lockTimeoutMs: 15_000,
      attempts: 4,
      holders: [
        { pid: 42, state: 'idle in transaction', application: 'psql', user: 'plimail', xactAgeS: 63 },
      ],
    });
    expect(text).toContain(
      'migration 0056_sync_changes waited more than 15 s for a lock on messages, 4 times',
    );
    expect(text).toContain('pid 42 (idle in transaction for 63 s, application "psql", user plimail)');
    expect(text).toContain('SELECT pg_terminate_backend(42)');
    expect(text).toContain('Nothing was changed');
  });
});

describe('applyMigrations on a lock timeout', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(() => t.close());

  const lockTimeout = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
  // PGlite has one session: the lock timeout is simulated by a statement that raises 55P03.
  const failing = (times: number) => {
    let left = times;
    const migration = {
      name: '9998_lock_probe',
      get statements() {
        return left-- > 0
          ? [`DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '55P03', MESSAGE = 'lock timeout'; END $$`]
          : ['CREATE TABLE IF NOT EXISTS lock_probe (x int)'];
      },
    };
    return [migration];
  };

  it('is recognized by its SQLSTATE', () => {
    expect(isLockTimeout(lockTimeout)).toBe(true);
    expect(isLockTimeout(new Error('x'))).toBe(false);
  });

  it('tries again after each delay, logs each time, and succeeds once the lock is free', async () => {
    const warn = vi.fn();
    const sleep = vi.fn(async () => {});
    await applyMigrations(t.db, { migrations: failing(2), retryDelaysMs: [1, 2, 3], log: { warn }, sleep });
    expect(sleep.mock.calls).toEqual([[1], [2]]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[1]).toMatch(
      /migration 9998_lock_probe waited more than 3 s .* Trying again in/,
    );
    expect(
      (await sql<{ r: string | null }>`SELECT to_regclass('lock_probe')::text AS r`.execute(t.db)).rows[0]?.r,
    ).toBe('lock_probe');
  });

  it('gives up with a MigrationLockTimeoutError after the last delay, and does not retry other errors', async () => {
    const sleep = vi.fn(async () => {});
    const err = await applyMigrations(t.db, { migrations: failing(9), retryDelaysMs: [1], sleep }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(MigrationLockTimeoutError);
    expect(err.message).toContain('2 times');
    expect(sleep).toHaveBeenCalledTimes(1);
    const other = vi.fn(async () => {});
    await expect(
      applyMigrations(t.db, {
        migrations: [{ name: '9997_broken', statements: ['SELECT nope()'] }],
        sleep: other,
      }),
    ).rejects.not.toBeInstanceOf(MigrationLockTimeoutError);
    expect(other).not.toHaveBeenCalled();
  });
});
