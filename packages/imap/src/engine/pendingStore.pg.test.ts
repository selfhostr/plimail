import { applyCoreMigrations, createDb } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PendingWrite } from '../actions/index.ts';
import { createPendingPushStore } from './pendingStore.ts';

// The store before and after migration 0006: apps/api does not run CORE_MIGRATIONS yet, so the table can be
// missing. Everything lives in a schema of its own here, so no other suite's tables are involved.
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

const schema = `pps_${Math.random().toString(36).slice(2, 10)}`;

describe.skipIf(!url)('pending flag push store without its table (postgres)', () => {
  const base = url ?? 'postgres://x';
  const scoped = `${base}${base.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  const admin = createDb({ databaseUrl: base }, silent);
  const scopedDb = createDb({ databaseUrl: scoped }, silent);
  let accountId = '';

  const write: PendingWrite = {
    accountId: '',
    folder: 'INBOX',
    uid: 1,
    uidValidity: 7,
    messageId: '<a@t>',
    addFlags: ['\\Seen'],
    removeFlags: [],
    uidCeiling: null,
    attempts: 0,
    createdAt: new Date(),
  };

  beforeAll(async () => {
    await admin.pool.query(`CREATE SCHEMA ${schema}`);
    // the schema is all the scoped connections see: a stand-in for the account the table's foreign key names
    await admin.pool.query(
      `CREATE TABLE ${schema}.email_accounts (id UUID PRIMARY KEY DEFAULT gen_random_uuid())`,
    );
    // the other core tables name users too (0065_antispam)
    await admin.pool.query(`CREATE TABLE ${schema}.users (id UUID PRIMARY KEY DEFAULT gen_random_uuid())`);
    const a = await admin.pool.query(`INSERT INTO ${schema}.email_accounts DEFAULT VALUES RETURNING id`);
    accountId = a.rows[0].id;
    write.accountId = accountId;
  });

  afterAll(async () => {
    await scopedDb.db.destroy();
    await admin.pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.db.destroy();
  });

  it('warns once when the table is missing, stays in memory, then takes over once it appears', async () => {
    let clock = 1_000_000;
    const warnings: string[] = [];
    const store = createPendingPushStore(scopedDb.db, {
      log: { warn: (_f, m) => warnings.push(m) },
      now: () => clock,
    });

    // table absent: every operation answers from memory and the warning is logged once, naming the migration
    const memoryId = await store.insert(write);
    expect(await store.update(memoryId, write)).toBe(false);
    expect(await store.load(accountId)).toEqual([]);
    await store.remove(memoryId);
    await store.insert(write);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('0006');

    // the migration is applied, but the database is not asked again before the recheck is due
    await applyCoreMigrations(scopedDb.db);
    clock += 9 * 60_000;
    await store.insert(write);
    expect(await store.load(accountId)).toEqual([]);

    // due: the store reads and writes the table again, with no further warning
    clock += 2 * 60_000;
    const id = await store.insert(write);
    expect(id).not.toBe(memoryId);
    expect(await store.load(accountId)).toMatchObject([{ id, folder: 'INBOX', uid: 1, messageId: '<a@t>' }]);
    expect(await store.update(id, { ...write, attempts: 2 })).toBe(true);
    await store.remove(id);
    expect(await store.load(accountId)).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});
