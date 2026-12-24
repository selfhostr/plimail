// The helpers that features granting access by address must use, and the Postgres side of the proof rows,
// on the real schema (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  codeHash,
  isVerifiedAddressOf,
  normalizeAddress,
  PROOF_VALID_MS,
  provesAddress,
  sameHash,
  sendLimitHit,
  verificationKey,
  verifiedAddressesOf,
  verifiedAddressHolders,
} from './addressVerification.ts';
import { PgAccountStore } from './pgStore.ts';
import type { AddressVerificationRow } from './store.ts';

let t: TestDb;
let store: PgAccountStore;
let ann: string;
let mallory: string;

const KEY = verificationKey('a'.repeat(64));
const HOUR = 3_600_000;

async function account(userId: string, email: string): Promise<string> {
  const { rows } = await t.pool.query(
    'INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, $2, $3) RETURNING id',
    [userId, email, email],
  );
  return rows[0].id as string;
}

const row = (
  accountId: string,
  userId: string,
  email: string,
  over: Partial<AddressVerificationRow> = {},
) => ({
  account_id: accountId,
  user_id: userId,
  address: normalizeAddress(email) as string,
  account_email: email,
  verified_at: null,
  code_hash: 'aa',
  code_expires_at: new Date(Date.now() + 60_000),
  attempts: 0,
  ...over,
});

async function verify(accountId: string, userId: string, email: string, at = new Date()) {
  await store.saveSentCode(row(accountId, userId, email));
  expect(await store.markAddressVerified(accountId, 'aa', at)).toBe(true);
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
    await verify(id, ann, 'Ann@Example.org');
    expect(await isVerifiedAddressOf(t.db, ann, ' ANN@example.org ')).toBe(true);
    expect(await isVerifiedAddressOf(t.db, mallory, 'ann@example.org')).toBe(false);
    expect(await verifiedAddressesOf(t.db, ann)).toEqual(['ann@example.org']);
    // Mallory declaring the same address proves nothing for her.
    await account(mallory, 'ann@example.org');
    expect(
      await verifiedAddressHolders(t.db, ['ANN@example.org', 'x@example.org', 'not an address']),
    ).toEqual(new Map([['ann@example.org', [ann]]]));
  });

  it('a proof for another address, or an address changed since, does not count', async () => {
    const id = await account(ann, 'carol@example.org');
    await verify(id, ann, 'dave@example.org');
    expect(await isVerifiedAddressOf(t.db, ann, 'carol@example.org')).toBe(false);
    expect(await isVerifiedAddressOf(t.db, ann, 'dave@example.org')).toBe(false);
    const id2 = await account(ann, 'eve@example.org');
    await verify(id2, ann, 'eve@example.org');
    await t.pool.query("UPDATE email_accounts SET email_address = 'EVE@example.org' WHERE id = $1", [id2]);
    expect(await isVerifiedAddressOf(t.db, ann, 'eve@example.org')).toBe(false);
  });

  it('a proof older than a year does not count', async () => {
    const id = await account(ann, 'old@example.org');
    await verify(id, ann, 'old@example.org', new Date(Date.now() - PROOF_VALID_MS - 1000));
    expect(await isVerifiedAddressOf(t.db, ann, 'old@example.org')).toBe(false);
  });

  it('the proof goes with the account', async () => {
    const id = await account(ann, 'erin@example.org');
    await verify(id, ann, 'erin@example.org');
    expect(await isVerifiedAddressOf(t.db, ann, 'erin@example.org')).toBe(true);
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [id]);
    expect(await isVerifiedAddressOf(t.db, ann, 'erin@example.org')).toBe(false);
  });
});

describe('the Postgres store', () => {
  it('takes tries atomically, only against the code read, and never past the limit', async () => {
    const id = await account(ann, 'frank@example.org');
    await store.saveSentCode(row(id, ann, 'frank@example.org'));
    const now = new Date();
    const tries = await Promise.all(
      Array.from({ length: 40 }, () => store.consumeVerificationAttempt(id, 'aa', 5, now)),
    );
    expect(tries.filter((x) => x !== null).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(await store.consumeVerificationAttempt(id, 'other', 5, now)).toBeNull();
    expect(await store.markAddressVerified(id, 'other', now)).toBe(false);
    await store.dropVerificationCode(id, 'aa');
    expect((await store.addressVerifications([id]))[0]).toMatchObject({ code_hash: null, verified_at: null });
  });

  it('refuses a try on an expired code', async () => {
    const id = await account(ann, 'gina@example.org');
    await store.saveSentCode(row(id, ann, 'gina@example.org', { code_expires_at: new Date(Date.now() - 1) }));
    expect(await store.consumeVerificationAttempt(id, 'aa', 5, new Date())).toBeNull();
  });

  it('keeps a proof on a new code for the same address, drops it for another', async () => {
    const id = await account(ann, 'hal@example.org');
    await verify(id, ann, 'hal@example.org');
    await store.saveSentCode(row(id, ann, 'hal@example.org', { code_hash: 'bb' }));
    expect((await store.addressVerifications([id]))[0]?.verified_at).not.toBeNull();
    await store.saveSentCode(row(id, ann, 'hal2@example.org', { code_hash: 'cc' }));
    expect((await store.addressVerifications([id]))[0]?.verified_at).toBeNull();
  });

  it('counts sends per user and per address, across accounts, and releases one', async () => {
    const now = new Date();
    const id = await store.reserveVerificationSend(mallory, 'x@example.org', now);
    await store.reserveVerificationSend(mallory, 'y@example.org', new Date(now.getTime() - 2 * HOUR));
    await store.reserveVerificationSend(ann, 'x@example.org', new Date(now.getTime() - 10_000));
    expect(await store.verificationSendCounts(mallory, 'x@example.org', now)).toEqual({
      pairMinute: 1,
      userHour: 1,
      userDay: 2,
      addressHour: 2,
      instanceHour: 2,
    });
    await store.releaseVerificationSend(id);
    expect((await store.verificationSendCounts(mallory, 'x@example.org', now)).pairMinute).toBe(0);
  });
});

describe('pure parts', () => {
  const base = (over: Partial<AddressVerificationRow> = {}): AddressVerificationRow => ({
    account_id: 'a',
    user_id: 'u',
    address: 'x@y.org',
    account_email: 'X@y.org',
    verified_at: null,
    code_hash: null,
    code_expires_at: null,
    attempts: 0,
    ...over,
  });

  it('normalizes in one place: ASCII local part, IDNA domain, lower case', () => {
    expect(normalizeAddress(' Bob@Example.ORG ')).toBe('bob@example.org');
    expect(normalizeAddress('bob@bücher.example')).toBe('bob@xn--bcher-kva.example');
    expect(normalizeAddress('bob@BÜCHER.example')).toBe('bob@xn--bcher-kva.example');
    expect(normalizeAddress('bob@example.org.')).toBe('bob@example.org');
    for (const bad of [
      'bób@example.org',
      'bKob@example.org', // Kelvin sign
      'a b@example.org',
      'a@b@example.org',
      'a@example',
      'a,b@example.org',
      '"a"@example.org',
      'a@exa mple.org',
      '.a@example.org',
      'a..b@example.org',
      '@example.org',
      'a@',
      'ceo@example.org/x.other.example',
      'ceo@example.org?x.other.example',
      'ceo@example.org#x.other.example',
      'ceo@example.org:25',
      'ceo@example%2eorg',
      'ceo@[example.org]',
      'not an address',
    ]) {
      expect(normalizeAddress(bad), bad).toBeNull();
    }
  });

  it('derives its own key and binds the hash to the account, the address and the code', () => {
    expect(verificationKey('k').equals(Buffer.from('k'))).toBe(false);
    const h = codeHash(KEY, 'a', 'x@y.org', '12345678');
    expect(sameHash(h, codeHash(KEY, 'a', 'x@y.org', '12345678'))).toBe(true);
    expect(sameHash(h, codeHash(verificationKey('b'.repeat(64)), 'a', 'x@y.org', '12345678'))).toBe(false);
    expect(sameHash(h, codeHash(KEY, 'b', 'x@y.org', '12345678'))).toBe(false);
    expect(sameHash(h, codeHash(KEY, 'a', 'z@y.org', '12345678'))).toBe(false);
    expect(sameHash(h, codeHash(KEY, 'a', 'x@y.org', '12345679'))).toBe(false);
    expect(sameHash(h, '')).toBe(false);
  });

  it('proves only the current address, unchanged and for a year', () => {
    const now = Date.now();
    const proof = base({ verified_at: new Date(now - 1000) });
    expect(provesAddress(proof, 'X@y.org', now)).toBe(true);
    expect(provesAddress(proof, 'x@y.org', now)).toBe(false);
    expect(provesAddress(proof, 'z@y.org', now)).toBe(false);
    expect(provesAddress(proof, 'X@y.org', now + PROOF_VALID_MS)).toBe(false);
    expect(provesAddress(base(), 'X@y.org', now)).toBe(false);
    expect(provesAddress(undefined, 'X@y.org', now)).toBe(false);
  });

  it('applies each send limit', () => {
    const ok = { pairMinute: 1, userHour: 10, userDay: 20, addressHour: 5, instanceHour: 200 };
    expect(sendLimitHit(ok)).toBeNull();
    expect(sendLimitHit({ ...ok, pairMinute: 2 })).toEqual({ windowMs: 60_000 });
    expect(sendLimitHit({ ...ok, userHour: 11 })).toEqual({ windowMs: HOUR });
    expect(sendLimitHit({ ...ok, addressHour: 6 })).toEqual({ windowMs: HOUR });
    expect(sendLimitHit({ ...ok, userDay: 21 })).toEqual({ windowMs: 24 * HOUR });
    expect(sendLimitHit({ ...ok, instanceHour: 201 })).toEqual({ windowMs: HOUR });
  });
});
