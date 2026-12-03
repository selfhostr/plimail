// The signature image cleanup against a real PostgreSQL (two sessions: PGlite has one). A signature saved while
// the cleanup runs must not lose the image it names (audit L4). Skipped unless PLIMAIL_TEST_DATABASE_URL is
// set; the Lab workflow sets it. See test/README.md.
import { afterAll, describe, expect, it } from 'vitest';
import { deleteUnreferencedSignatureImages } from '../src/send/signatureImageCleanup.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);

const USER = '00000000-0000-4000-8000-000000000001';
const ACC = '00000000-0000-4000-8000-0000000000a1';
const IMG = '10000000-0000-4000-8000-000000000001';

type Client = { query(text: string, values?: unknown[]): Promise<unknown>; release(): void };
const session = () => (testDb.pool as unknown as { connect(): Promise<Client> }).connect();

async function oldOrphan() {
  await testDb.pool.query('DELETE FROM signature_images');
  await testDb.pool.query(
    `INSERT INTO signature_images (id, user_id, content_type, data, width, height, created_at)
     VALUES ($1,$2,'image/png','\\x00',1,1, now() - interval '30 days')`,
    [IMG, USER],
  );
}
const kept = async () => (await testDb.pool.query('SELECT 1 FROM signature_images')).rows.length === 1;

describe.runIf(url)('signature image cleanup and concurrent signature saves', () => {
  afterAll(() => testDb.close());

  it('sets up a user and an account', async () => {
    await testDb.pool.query("INSERT INTO users (id, username) VALUES ($1,'u1')", [USER]);
    await testDb.pool.query(
      "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1,$2,'A','a@x.org')",
      [ACC, USER],
    );
  });

  for (const [what, save] of [
    ['a library signature', `INSERT INTO signatures (user_id, name, html) VALUES ($1, 'pasted', $2)`],
    ['an account signature', `UPDATE email_accounts SET signature = $2 WHERE user_id = $1`],
  ] as const) {
    it(`keeps an old image that ${what} being saved names, once the save commits`, async () => {
      await oldOrphan();
      const c = await session();
      try {
        await c.query('BEGIN');
        await c.query(save, [USER, `<img src="/api/signature-images/${IMG}">`]);
        const run = deleteUnreferencedSignatureImages(testDb.db, { retryMs: 20 });
        await new Promise((r) => setTimeout(r, 150));
        await c.query('COMMIT');
        expect(await run).toBe(0);
      } finally {
        c.release();
      }
      expect(await kept()).toBe(true);
      await testDb.pool.query("DELETE FROM signatures WHERE name = 'pasted'");
      await testDb.pool.query('UPDATE email_accounts SET signature = NULL');
    });
  }

  it('deletes it when the save rolls back, and a save during the run waits for it', async () => {
    await oldOrphan();
    const c = await session();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO signatures (user_id, name, html) VALUES ($1, 'pasted', $2)`, [
        USER,
        `<img src="/api/signature-images/${IMG}">`,
      ]);
      const run = deleteUnreferencedSignatureImages(testDb.db, { retryMs: 20 });
      await new Promise((r) => setTimeout(r, 100));
      await c.query('ROLLBACK');
      expect(await run).toBe(1);
    } finally {
      c.release();
    }
    expect(await kept()).toBe(false);
  });

  it('gives up with the lock error while a writer stays in flight', async () => {
    await oldOrphan();
    const c = await session();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE email_accounts SET name = name');
      await expect(
        deleteUnreferencedSignatureImages(testDb.db, { attempts: 3, retryMs: 10 }),
      ).rejects.toMatchObject({ code: '55P03' });
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
    expect(await kept()).toBe(true);
  });
});
