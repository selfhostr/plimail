import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareFolder, compareSnapshots, snapshot } from './shadow-compare.ts';

const m = (uid: number, seen = false, flagged = false) => ({ uid, seen, flagged });

test('identical folders do not differ', () => {
  const side = { msgs: [m(1), m(2, true)], counts: { total: 2, unread: 1 } };
  assert.equal(compareFolder(side, structuredClone(side)), null);
});

test('reports missing, extra, flag and count differences', () => {
  const d = compareFolder(
    { msgs: [m(1), m(2), m(3, true), m(4)], counts: { total: 4, unread: 3 } },
    { msgs: [m(2), m(3, false), m(4, false, true), m(9)], counts: { total: 4, unread: 4 } },
  );
  assert.deepEqual(d?.missingInNew, [1]);
  assert.deepEqual(d?.extraInNew, [9]);
  assert.deepEqual(d?.seenDiff, [3]);
  assert.deepEqual(d?.flaggedDiff, [4]);
  assert.equal(d?.countsDiff?.new.unread, 4);
});

test('equal counts do not hide a different UID set', () => {
  const d = compareFolder(
    { msgs: [m(1), m(2)], counts: { total: 2, unread: 2 } },
    { msgs: [m(1), m(3)], counts: { total: 2, unread: 2 } },
  );
  assert.deepEqual(d?.missingInNew, [2]);
  assert.deepEqual(d?.extraInNew, [3]);
});

// A database with one account, one folder and the given messages; WHERE on is_deleted follows SQL's
// three-valued logic for the two forms a query could use.
function fakePool(msgs: Array<{ uid: number; is_deleted: boolean | null }>) {
  return {
    async query(sql: string) {
      if (sql.includes('FROM email_accounts')) return { rows: [{ id: 'a' }] };
      if (sql.includes('FROM folders')) return { rows: [] };
      const live = sql.includes('IS NOT TRUE')
        ? (d: boolean | null) => d !== true
        : (d: boolean | null) => d === false;
      return {
        rows: msgs
          .filter((m) => live(m.is_deleted))
          .map((m) => ({
            account_id: 'a',
            folder: 'INBOX',
            uid: String(m.uid),
            is_read: false,
            is_starred: false,
          })),
      };
    },
  } as never;
}

test('a NULL is_deleted (old rows) is a live message, like false', async () => {
  const oldS = await snapshot(
    fakePool([
      { uid: 1, is_deleted: null },
      { uid: 2, is_deleted: true },
    ]),
  );
  const newS = await snapshot(fakePool([{ uid: 1, is_deleted: false }]));
  assert.deepEqual(compareSnapshots(oldS, newS, 5, true).lines, []);
});

test('skipped accounts are left out on both sides', async () => {
  const oldS = await snapshot(fakePool([{ uid: 1, is_deleted: false }]));
  const newS = await snapshot(fakePool([]));
  assert.equal(compareSnapshots(oldS, newS, 5, true).differing, 1);
  assert.equal(compareSnapshots(oldS, newS, 5, true, new Set(['a'])).differing, 0);
});
