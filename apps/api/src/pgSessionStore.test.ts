// PgSessionStore on the shared test database (PGlite, or the server of PLIMAIL_TEST_DATABASE_URL).
// The full store, sign-in included, is in test/auth.db.test.ts against the lab Postgres.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgSessionStore } from './pgSessionStore.ts';
import { createTestDb, type TestDb } from './testing/db.ts';

let testDb: TestDb;
let store: PgSessionStore;

beforeAll(async () => {
  testDb = await createTestDb();
  store = new PgSessionStore(testDb.db);
});

afterAll(async () => {
  await testDb?.close();
});

describe('PgSessionStore.update', () => {
  it('keeps a stored lock unless the write is the unlock (security audit follow-up)', async () => {
    const later = new Date(Date.now() + 60_000);
    await store.create('s', { username: 'u', locked: true }, later);
    // A request that loaded the session before auth.lock saves what it read.
    expect(await store.update('s', { username: 'u', locked: false, x: 1 }, later)).toBe(true);
    expect((await store.get('s'))?.data).toEqual({ username: 'u', locked: true, x: 1 });
    await store.update('s', { username: 'u' }, later);
    expect((await store.get('s'))?.data).toEqual({ username: 'u', locked: true });
    await store.update('s', { username: 'u', locked: false }, later, { unlock: true });
    expect((await store.get('s'))?.data).toEqual({ username: 'u', locked: false, lockGen: 1 });
    await store.update('s', { username: 'u', locked: true, sessionEpoch: 2, lockGen: 1 }, later);
    await store.update('s', { username: 'u', locked: false, sessionEpoch: 1, lockGen: 1 }, later);
    expect((await store.get('s'))?.data).toEqual({
      username: 'u',
      locked: true,
      sessionEpoch: 2,
      lockGen: 1,
    });
    await store.update('s', { username: 'u', sessionEpoch: 1 }, later, { unlock: true });
    expect((await store.get('s'))?.data).toEqual({
      username: 'u',
      sessionEpoch: 2,
      locked: false,
      lockGen: 2,
    });
  });

  it('an unlock wins over a save from a request that loaded the session while locked', async () => {
    const later = new Date(Date.now() + 60_000);
    await store.create('r', { username: 'u', locked: true }, later);
    const loaded = (await store.get('r'))?.data ?? {};
    await store.update('r', { ...loaded, locked: false }, later, { unlock: true });
    // auth.me loaded the locked session before the unlock and saves after it.
    await store.update('r', { ...loaded, seen: 1 }, later);
    expect((await store.get('r'))?.data).toMatchObject({ locked: false, lockGen: 1, seen: 1 });
    // A later lock still holds against a save from before it, and against one from before the unlock.
    await store.update('r', { username: 'u', locked: true, lockGen: 1 }, later);
    await store.update('r', { ...loaded, locked: false }, later);
    expect((await store.get('r'))?.data.locked).toBe(true);
  });
});
