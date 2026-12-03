// The per-user upload quota against a real PostgreSQL (several sessions: PGlite has one). Uploads fired at
// once must not together go over MAX_LIVE_BYTES (backlog B3). Skipped unless PLIMAIL_TEST_DATABASE_URL is set;
// the Lab workflow sets it. See test/README.md.
import { afterAll, describe, expect, it } from 'vitest';
import { MAX_LIVE_BYTES, storeUpload } from '../src/send/uploads.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);

const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';
const FILE = 1000;
const ROOM = 3; // files of FILE bytes still allowed once the big one is stored

const liveBytes = async (user: string) =>
  Number(
    (
      await testDb.pool.query(
        'SELECT COALESCE(SUM(size), 0) AS b FROM mail_attachment_uploads WHERE user_id = $1',
        [user],
      )
    ).rows[0].b,
  );

describe.runIf(url)('upload quota under parallel uploads', () => {
  afterAll(() => testDb.close());

  it('stores only what fits when many uploads arrive at once', async () => {
    await testDb.pool.query("INSERT INTO users (id, username) VALUES ($1,'u1'), ($2,'u2')", [U1, U2]);
    // `size` is what the quota sums: one row claims almost all of it without sending megabytes.
    for (const user of [U1, U2]) {
      await testDb.pool.query(
        `INSERT INTO mail_attachment_uploads (user_id, filename, content_type, size, data, expires_at)
         VALUES ($1, 'big.bin', 'application/octet-stream', $2, '\\x00', now() + interval '1 day')`,
        [user, MAX_LIVE_BYTES - ROOM * FILE],
      );
    }
    const now = new Date();
    const upload = (user: string, i: number) =>
      storeUpload(
        testDb.db,
        user,
        { filename: `f${i}.bin`, contentType: 'application/octet-stream', data: Buffer.alloc(FILE) },
        now,
      );
    const results = await Promise.all(Array.from({ length: 24 }, (_, i) => upload(i % 2 ? U2 : U1, i)));
    const stored = (user: number) => results.filter((r, i) => i % 2 === user && r !== 'full').length;
    expect(stored(0)).toBe(ROOM);
    expect(stored(1)).toBe(ROOM);
    expect(await liveBytes(U1)).toBe(MAX_LIVE_BYTES);
    expect(await liveBytes(U2)).toBe(MAX_LIVE_BYTES);
  });
});
