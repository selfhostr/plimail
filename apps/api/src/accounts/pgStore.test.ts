// PgAccountStore.insert with a cap, on the shared test database (PGlite, or the server of
// PLIMAIL_TEST_DATABASE_URL): the count and the insert are one step per user, so parallel creates never
// pass the cap together.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { PgAccountStore } from './pgStore.ts';
import { AccountLimitError, type NewAccount } from './store.ts';

let t: TestDb;
let store: PgAccountStore;

beforeAll(async () => {
  t = await createTestDb();
  store = new PgAccountStore(t.db);
});
afterAll(async () => {
  await t?.close();
});

const mkUser = async (name: string) =>
  (await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [name]))
    .rows[0].id as string;

const account = (i: number): NewAccount => ({
  name: `A${i}`,
  sender_name: null,
  email_address: `a${i}@example.test`,
  color: '#000000',
  icon: null,
  protocol: 'imap',
  imap_host: 'imap.example.test',
  imap_port: 993,
  imap_tls: true,
  imap_skip_tls_verify: false,
  smtp_host: 'smtp.example.test',
  smtp_port: 587,
  smtp_tls: 'STARTTLS',
  auth_user: null,
  auth_pass: null,
  smtp_auth_user: null,
  smtp_auth_pass: null,
  signature: null,
  signature_enabled: false,
});

describe('PgAccountStore.insert with max', () => {
  it('lets parallel inserts take only the free slots', async () => {
    const user = await mkUser(`cap-${Date.now()}`);
    for (let i = 0; i < 3; i++) await store.insert(user, account(i), { max: 5 });
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => store.insert(user, account(10 + i), { max: 5 })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    for (const r of results.filter((x) => x.status === 'rejected'))
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(AccountLimitError);
    const rows = await store.list(user);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((a) => a.sort_order)).size).toBe(5);
  });

  it('counts per user and inserts without a cap when none is given', async () => {
    const a = await mkUser(`cap-a-${Date.now()}`);
    const b = await mkUser(`cap-b-${Date.now()}`);
    await store.insert(a, account(1), { max: 1 });
    await expect(store.insert(a, account(2), { max: 1 })).rejects.toBeInstanceOf(AccountLimitError);
    await store.insert(b, account(3), { max: 1 });
    await store.insert(a, account(4));
    expect(await store.list(a)).toHaveLength(2);
  });
});
