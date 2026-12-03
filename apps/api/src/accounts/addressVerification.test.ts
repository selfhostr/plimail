// The helpers that features granting access by address must use, and the Postgres side of the proof rows,
// on the real schema (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  afterSend,
  codeHash,
  isVerifiedAddressOf,
  provesAddress,
  sameHash,
  sendWait,
  verifiedAddressesOf,
  verifiedAddressHolders,
} from './addressVerification.ts';
import { PgAccountStore } from './pgStore.ts';
import type { AddressVerificationRow } from './store.ts';

let t: TestDb;
let store: PgAccountStore;
let ann: string;
let mallory: string;

const KEY = 'a'.repeat(64);

async function account(userId: string, email: string): Promise<string> {
  const { rows } = await t.pool.query(
    'INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, $2, $3) RETURNING id',
    [userId, email, email],
  );
  return rows[0].id as string;
}

async function verify(accountId: string, userId: string, address: string) {
  const sent = afterSend(undefined, { accountId, userId, address, hash: 'ab' }, Date.now());
  await store.putAddressVerification({ ...sent, verified_at: new Date(), code_hash: null });
}

beforeAll(async () => {
  t = await createTestDb();
  store = new PgAccountStore(t.db);
  ann = await addUser(t.db, 'ann');
  mallory = await addUser(t.db, 'mallory');
});
afterAll(() => t.close());

describe('address verification helpers', () => {
  it('an address is not verified because an account declares it', async () => {
    await account(mallory, 'Bob@Example.org');
    expect(await isVerifiedAddressOf(t.db, mallory, 'bob@example.org')).toBe(false);
    expect(await verifiedAddressesOf(t.db, mallory)).toEqual([]);
    expect((await verifiedAddressHolders(t.db, ['bob@example.org'])).size).toBe(0);
  });

  it('is verified once proven, for that user only, in any case', async () => {
    const id = await account(ann, 'Ann@Example.org');
    await verify(id, ann, 'ann@example.org');
    expect(await isVerifiedAddressOf(t.db, ann, ' ANN@example.org ')).toBe(true);
    expect(await isVerifiedAddressOf(t.db, mallory, 'ann@example.org')).toBe(false);
    expect(await verifiedAddressesOf(t.db, ann)).toEqual(['ann@example.org']);
    // Mallory declaring the same address proves nothing for her.
    await account(mallory, 'ann@example.org');
    expect(await verifiedAddressHolders(t.db, ['ANN@example.org', 'x@example.org'])).toEqual(
      new Map([['ann@example.org', [ann]]]),
    );
  });

  it('a proof for another address does not count', async () => {
    const id = await account(ann, 'carol@example.org');
    await verify(id, ann, 'dave@example.org');
    expect(await isVerifiedAddressOf(t.db, ann, 'carol@example.org')).toBe(false);
    expect(await isVerifiedAddressOf(t.db, ann, 'dave@example.org')).toBe(false);
  });

  it('the proof goes with the account', async () => {
    const id = await account(ann, 'erin@example.org');
    await verify(id, ann, 'erin@example.org');
    expect(await isVerifiedAddressOf(t.db, ann, 'erin@example.org')).toBe(true);
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [id]);
    expect(await isVerifiedAddressOf(t.db, ann, 'erin@example.org')).toBe(false);
    expect(
      (
        await t.pool.query(
          'SELECT count(*)::int AS n FROM email_account_verifications WHERE account_id = $1',
          [id],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  });

  it('the Postgres store reads, replaces and counts attempts', async () => {
    const id = await account(ann, 'frank@example.org');
    expect(await store.addressVerifications([id])).toEqual([]);
    const row = afterSend(
      undefined,
      { accountId: id, userId: ann, address: 'Frank@example.org', hash: 'cd' },
      1e12,
    );
    await store.putAddressVerification(row);
    expect(await store.countVerificationAttempt(id)).toBe(1);
    expect(await store.countVerificationAttempt(id)).toBe(2);
    const [read] = await store.addressVerifications([id]);
    expect(read).toMatchObject({ address: 'frank@example.org', attempts: 2, sends: 1, code_hash: 'cd' });
    expect(read?.code_expires_at?.getTime()).toBe(1e12 + 30 * 60_000);
    await expect(
      t.pool.query(
        "INSERT INTO email_account_verifications (account_id, user_id, address) VALUES ($1, $2, 'Upper@x.org')",
        [await account(ann, 'u@x.org'), ann],
      ),
    ).rejects.toThrow();
  });
});

describe('pure parts', () => {
  const base = (over: Partial<AddressVerificationRow> = {}): AddressVerificationRow => ({
    account_id: 'a',
    user_id: 'u',
    address: 'x@y.org',
    verified_at: null,
    code_hash: null,
    code_expires_at: null,
    attempts: 0,
    sent_at: null,
    sends: 0,
    sends_since: null,
    ...over,
  });

  it('binds the hash to the account, the address and the code', () => {
    const h = codeHash(KEY, 'a', 'X@y.org', '12345678');
    expect(sameHash(h, codeHash(KEY, 'a', 'x@y.org', '12345678'))).toBe(true);
    expect(sameHash(h, codeHash(KEY, 'b', 'x@y.org', '12345678'))).toBe(false);
    expect(sameHash(h, codeHash(KEY, 'a', 'z@y.org', '12345678'))).toBe(false);
    expect(sameHash(h, codeHash(KEY, 'a', 'x@y.org', '12345679'))).toBe(false);
    expect(sameHash(h, '')).toBe(false);
  });

  it('proves only the current address', () => {
    expect(provesAddress(base({ verified_at: new Date() }), 'X@Y.org')).toBe(true);
    expect(provesAddress(base({ verified_at: new Date() }), 'z@y.org')).toBe(false);
    expect(provesAddress(base(), 'x@y.org')).toBe(false);
    expect(provesAddress(undefined, 'x@y.org')).toBe(false);
  });

  it('drops an old proof when a code goes to another address', () => {
    const old = base({ verified_at: new Date(), address: 'old@y.org' });
    expect(
      afterSend(old, { accountId: 'a', userId: 'u', address: 'new@y.org', hash: 'h' }, 0).verified_at,
    ).toBeNull();
  });

  it('waits a minute between sends and caps them per hour', () => {
    const now = 10 * 3_600_000;
    expect(sendWait(undefined, now)).toBe(0);
    expect(sendWait(base({ sent_at: new Date(now - 10_000) }), now)).toBe(50_000);
    const full = base({ sent_at: new Date(now - 120_000), sends: 5, sends_since: new Date(now - 600_000) });
    expect(sendWait(full, now)).toBe(3_000_000);
    expect(sendWait({ ...full, sends_since: new Date(now - 3_600_001) }, now)).toBe(0);
  });
});
