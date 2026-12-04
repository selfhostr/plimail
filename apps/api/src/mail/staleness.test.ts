// counts_stale follows the STATUS cadence the engine measured (#49): a poll-only account with 24 folders
// rotates in minutes, so its healthy folders must not look stale; a rotation that stalls must.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { cadenceOf, listFolders, staleAllowanceMs, unreadCounts } from './reads.ts';

const U = '00000000-0000-0000-0000-000000000001';
const ACC = '00000000-0000-0000-0000-0000000000aa';
const NOW = Date.parse('2026-12-03T12:00:00Z');
const MIN = 60_000;

describe('counts_stale with the measured cadence', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
    await t.pool.query("INSERT INTO users (id, username) VALUES ($1, 'u1')", [U]);
    await t.pool.query(
      "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1, $2, 'A', 'a@x.org')",
      [ACC, U],
    );
    // 24 folders: INBOX observed 5 min ago, the others 9 min ago (a slow 2-min cycle, 6 cycles per rotation).
    await t.pool.query(
      `INSERT INTO folders (account_id, path, name, server_total_count, server_unread_count, server_counts_at)
       VALUES ($1, 'INBOX', 'INBOX', 5, 1, $2)`,
      [ACC, new Date(NOW - 5 * MIN)],
    );
    for (let i = 0; i < 23; i++) {
      await t.pool.query(
        `INSERT INTO folders (account_id, path, name, server_total_count, server_unread_count, server_counts_at)
         VALUES ($1, $2, $2, 3, 0, $3)`,
        [ACC, `F${i}`, new Date(NOW - 9 * MIN)],
      );
    }
  });
  afterAll(() => t.close());

  const stale = async (cadence?: ReturnType<typeof cadenceOf>) =>
    (await listFolders(t.db, U, ACC, NOW, cadence))?.filter((f) => f.counts_stale).map((f) => f.path);

  it('flags them all with the fixed 60 s cycle allowances', async () => {
    expect(await stale()).toHaveLength(24);
    expect((await unreadCounts(t.db, U, NOW)).complete).toBe(false);
  });

  it('flags none while the measured rotation is healthy', async () => {
    const healthy = cadenceOf({
      statusCadence: (id: string) =>
        id === ACC ? { cycleMs: 2 * MIN, rotationMs: 12 * MIN, lastCycleAt: NOW - MIN } : null,
    });
    expect(await stale(healthy)).toEqual([]);
    expect((await unreadCounts(t.db, U, NOW, healthy)).complete).toBe(true);
  });

  it('flags them again once the rotation stalls', async () => {
    const stalled = cadenceOf({
      statusCadence: () => ({ cycleMs: 2 * MIN, rotationMs: 12 * MIN, lastCycleAt: NOW - 7 * MIN }),
    });
    expect(await stale(stalled)).toHaveLength(23);
    // no rotation cycle for 7 min, past three 2-min cycles: the 9 min old folders are stale, INBOX's 5 min
    // (a prompt refresh) stay within the three cycles
    expect(staleAllowanceMs('F0', 24, stalled(ACC), NOW)).toBe(6 * MIN);
  });

  it('reads no cadence from an engine without one, or one that throws', () => {
    expect(cadenceOf({})(ACC)).toBeNull();
    expect(cadenceOf(null)(ACC)).toBeNull();
    expect(
      cadenceOf({
        statusCadence: () => {
          throw new Error('x');
        },
      })(ACC),
    ).toBeNull();
  });
});
