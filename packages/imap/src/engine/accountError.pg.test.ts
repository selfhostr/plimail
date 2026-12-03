import { createDb } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngineStore } from './store.ts';

// INV-11: the engine's store writes the error text and its code on the account row, and a success clears both.
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

describe.skipIf(!url)('engine store account error (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('inv11-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 't@e.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  afterAll(async () => {
    await pool.end();
  });

  it('INV-11: stores sync_error and sync_error_code, and clears both on success', async () => {
    const store = createEngineStore(db, '0'.repeat(64), silent);
    const row = () =>
      db
        .selectFrom('email_accounts')
        .select(['sync_error', 'sync_error_code'])
        .where('id', '=', accountId)
        .executeTakeFirstOrThrow();
    await store.setAccountError(accountId, 'Authentication failed.', 'auth_failed');
    expect(await row()).toEqual({ sync_error: 'Authentication failed.', sync_error_code: 'auth_failed' });
    await store.clearAccountError(accountId);
    expect(await row()).toEqual({ sync_error: null, sync_error_code: null });
  });
});
