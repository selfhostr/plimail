// 0003 (messages.is_deleted NOT NULL) and 0004 (unique lower(users.recovery_email)) on a database shaped
// like production before them: nullable column, no index, NULLs and shared addresses already there.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations, logDisplacedRecoveryEmails } from './migrations.ts';
import { createTestDb, type TestDb } from './testing/db.ts';

const U = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const ACC = '00000000-0000-0000-0000-0000000000aa';

/** The schema dump already has the end state: take it back to what the old backend left. */
async function asProduction(t: TestDb) {
  await t.pool.query('DROP INDEX users_recovery_email_lower_key');
  await t.pool.query('ALTER TABLE messages ALTER COLUMN is_deleted DROP NOT NULL');
  await t.pool.query('DROP TABLE IF EXISTS recovery_email_displaced');
}

async function addUser(t: TestDb, n: number, email: string | null, created: string | null) {
  await t.pool.query('INSERT INTO users (id, username, recovery_email, created_at) VALUES ($1,$2,$3,$4)', [
    U(n),
    `u${n}`,
    email,
    created,
  ]);
}

async function addMessages(t: TestDb, values: Array<boolean | null>) {
  await t.pool.query(
    "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1,$2,'A','a@x.org') ON CONFLICT DO NOTHING",
    [ACC, U(1)],
  );
  for (const [i, v] of values.entries()) {
    await t.pool.query(
      "INSERT INTO messages (account_id, uid, folder, message_id, is_deleted) VALUES ($1,$2,'INBOX',$3,$4)",
      [ACC, i + 1, `<m${i}@x>`, v],
    );
  }
}

describe('migrations 0003 and 0004', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('turns NULL is_deleted into false, keeps true, and forbids NULL afterwards', async () => {
    t = await createTestDb();
    await asProduction(t);
    await addUser(t, 1, null, '2024-01-01');
    await addMessages(t, [null, true, false, null]);
    await applyMigrations(t.db);
    const { rows } = await t.pool.query('SELECT uid, is_deleted FROM messages ORDER BY uid');
    expect(rows.map((r) => r.is_deleted)).toEqual([false, true, false, false]);
    await expect(
      t.pool.query("INSERT INTO messages (account_id, uid, folder, is_deleted) VALUES ($1,99,'INBOX',NULL)", [
        ACC,
      ]),
    ).rejects.toThrow(/not-null|null value/i);
    await t.pool.query("INSERT INTO messages (account_id, uid, folder) VALUES ($1,100,'INBOX')", [ACC]);
    const d = await t.pool.query('SELECT is_deleted FROM messages WHERE uid = 100');
    expect(d.rows[0].is_deleted).toBe(false); // the default stays false
  });

  it('keeps the oldest holder of a shared recovery address and records the others', async () => {
    t = await createTestDb();
    await asProduction(t);
    await addUser(t, 1, 'Shared@Example.com', '2024-03-01'); // newer
    await addUser(t, 2, 'shared@example.com', '2024-01-01'); // oldest: keeps it
    await addUser(t, 3, 'shared@example.com', '2024-02-01');
    await addUser(t, 4, 'solo@example.com', '2024-01-01');
    await addUser(t, 5, null, null);
    await t.pool.query(
      "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1,'h', now() + interval '1 hour')",
      [U(1)],
    );
    await t.pool.query(
      "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1,'k', now() + interval '1 hour')",
      [U(2)],
    );
    await applyMigrations(t.db);

    const users = await t.pool.query('SELECT id, recovery_email FROM users ORDER BY id');
    expect(users.rows.map((r) => r.recovery_email)).toEqual([
      null,
      'shared@example.com',
      null,
      'solo@example.com',
      null,
    ]);
    const gone = await t.pool.query(
      'SELECT user_id, email, kept_user_id FROM recovery_email_displaced ORDER BY user_id',
    );
    expect(gone.rows).toEqual([
      { user_id: U(1), email: 'Shared@Example.com', kept_user_id: U(2) },
      { user_id: U(3), email: 'shared@example.com', kept_user_id: U(2) },
    ]);
    const tokens = await t.pool.query('SELECT user_id FROM password_reset_tokens');
    expect(tokens.rows.map((r) => r.user_id)).toEqual([U(2)]); // links sent to a lost address die
    await expect(addUser(t, 6, 'SOLO@example.com', null)).rejects.toThrow(/duplicate key|unique/i);
  });

  it('is idempotent: a second run changes nothing', async () => {
    t = await createTestDb();
    await asProduction(t);
    await addUser(t, 1, 'a@x.org', '2024-01-01');
    await addUser(t, 2, 'A@x.org', '2024-02-01');
    await applyMigrations(t.db);
    await addUser(t, 3, null, null);
    await t.pool.query('UPDATE users SET recovery_email = $1 WHERE id = $2', ['b@x.org', U(3)]);
    await applyMigrations(t.db);
    await applyMigrations(t.db);
    const users = await t.pool.query('SELECT recovery_email FROM users ORDER BY id');
    expect(users.rows.map((r) => r.recovery_email)).toEqual(['a@x.org', null, 'b@x.org']);
    expect((await t.pool.query('SELECT 1 FROM recovery_email_displaced')).rows).toHaveLength(1);
  });

  it('on a database already in the end state (schema dump, fresh install) does nothing', async () => {
    t = await createTestDb();
    await applyMigrations(t.db);
    const r = await t.pool.query("SELECT to_regclass('recovery_email_displaced') AS t");
    expect(r.rows[0].t).toBeNull();
  });

  it('warns at each start with the usernames of the displaced accounts, until the table is dropped', async () => {
    t = await createTestDb();
    const log = { warn: vi.fn() };
    expect(await logDisplacedRecoveryEmails(t.db, log)).toBe(0); // fresh install: no table
    await asProduction(t);
    await addUser(t, 1, 'shared@example.com', '2024-03-01');
    await addUser(t, 2, 'Shared@example.com', '2024-01-01');
    await addUser(t, 3, 'shared@example.com', '2024-02-01');
    await applyMigrations(t.db);
    expect(await logDisplacedRecoveryEmails(t.db, log)).toBe(2);
    expect(log.warn).toHaveBeenCalledTimes(1);
    const [fields, msg] = log.warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(fields).toEqual({ count: 2, users: ['u1', 'u3'], keptBy: ['u2', 'u2'], mfaRequired: false });
    expect(msg).not.toMatch(/@/); // no address in the logs
    expect(msg).not.toMatch(/enroll/);

    await t.pool.query("UPDATE system_settings SET value = 'required' WHERE key = 'mfa_enforcement'");
    await logDisplacedRecoveryEmails(t.db, log);
    const [again, msg2] = log.warn.mock.calls[1] as [Record<string, unknown>, string];
    expect(again.mfaRequired).toBe(true);
    expect(msg2).toMatch(/enroll TOTP after the password alone/);

    await t.pool.query('DROP TABLE recovery_email_displaced');
    expect(await logDisplacedRecoveryEmails(t.db, log)).toBe(0);
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it('recovery_email_displaced follows its accounts: cascade on the displaced one, SET NULL on the keeper', async () => {
    t = await createTestDb();
    await asProduction(t);
    await addUser(t, 1, 'a@x.org', '2024-01-01'); // keeps it
    await addUser(t, 2, 'A@x.org', '2024-02-01');
    await addUser(t, 3, 'a@x.org', '2024-03-01');
    await applyMigrations(t.db);
    await t.pool.query('DELETE FROM users WHERE id = $1', [U(2)]);
    await t.pool.query('DELETE FROM users WHERE id = $1', [U(1)]);
    const { rows } = await t.pool.query('SELECT user_id, kept_user_id FROM recovery_email_displaced');
    expect(rows).toEqual([{ user_id: U(3), kept_user_id: null }]);
    await expect(
      t.pool.query("INSERT INTO recovery_email_displaced (user_id, email) VALUES ($1, 'x@x.org')", [U(3)]),
    ).rejects.toThrow(/duplicate key|unique/i); // one row per account
  });

  it('the documented restore query gives the addresses back once the index is dropped', async () => {
    t = await createTestDb();
    await asProduction(t);
    await addUser(t, 1, 'a@x.org', '2024-01-01');
    await addUser(t, 2, 'A@x.org', '2024-02-01');
    await applyMigrations(t.db);
    await t.pool.query('DROP INDEX users_recovery_email_lower_key');
    await t.pool.query(
      `UPDATE users u SET recovery_email = d.email FROM recovery_email_displaced d
       WHERE u.id = d.user_id AND u.recovery_email IS NULL`,
    );
    const users = await t.pool.query('SELECT recovery_email FROM users ORDER BY id');
    expect(users.rows.map((r) => r.recovery_email)).toEqual(['a@x.org', 'A@x.org']);
  });

  it('scripts/backfill-is-deleted.sql leaves no NULL, so 0003 has nothing left to rewrite', async () => {
    t = await createTestDb();
    await asProduction(t);
    await addUser(t, 1, null, null);
    await addMessages(t, [null, true, null, false]);
    const script = readFileSync(new URL('../scripts/backfill-is-deleted.sql', import.meta.url), 'utf8');
    // psql sends each statement on its own (autocommit), which the COMMIT in the DO block needs.
    const statements = script
      .replace(/^--.*$/gm, '')
      .split(/;\n\s*\n/) // a blank line after each statement; none inside the DO block
      .map((x) => x.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(3);
    for (const statement of statements) await t.pool.query(statement);
    const { rows } = await t.pool.query('SELECT is_deleted FROM messages ORDER BY uid');
    expect(rows.map((r) => r.is_deleted)).toEqual([false, true, false, false]);
    const col = await t.pool.query(
      "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'messages' AND column_name = 'is_deleted'",
    );
    expect(col.rows[0].is_nullable).toBe('YES'); // the script does not alter the table, 0003 does
  });
});
