import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareFolder } from './shadow-compare.ts';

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
