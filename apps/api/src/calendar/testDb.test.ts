import { afterAll, beforeAll, expect, test } from 'vitest';
import { addUser, createPgliteDb, type PgliteDb } from './testDb.ts';

let pg: PgliteDb;
beforeAll(async () => {
  pg = await createPgliteDb();
});
afterAll(() => pg.close());

test('the schema takes a user and an address book', async () => {
  const userId = await addUser(pg.db, 'ann');
  const book = await pg.db
    .insertInto('address_books')
    .values({ user_id: userId })
    .returning(['id', 'name', 'sync_token'])
    .executeTakeFirstOrThrow();
  expect(book.name).toBe('Personal');
  expect(book.sync_token).toHaveLength(32);
});
