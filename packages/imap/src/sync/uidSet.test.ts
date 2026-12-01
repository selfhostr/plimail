import { describe, expect, it } from 'vitest';
import { batchNewestFirst, formatUidSet, parseUidSet, rangesHas, toRanges } from './uidSet.ts';

describe('parseUidSet', () => {
  it('reads single UIDs and ranges, merging overlaps and neighbours', () => {
    expect(parseUidSet('9:12,1:5,7,6,11')).toEqual([
      [1, 7],
      [9, 12],
    ]);
  });

  it('accepts ranges written backwards', () => {
    expect(parseUidSet('8:3')).toEqual([[3, 8]]);
  });

  it('resolves * only when the largest UID is given', () => {
    expect(parseUidSet('5:*', 9)).toEqual([[5, 9]]);
    expect(() => parseUidSet('5:*')).toThrow(/largest UID/);
  });

  it('refuses malformed sets instead of guessing', () => {
    for (const bad of ['0', '1:2:3', 'a', '1,,2', '-1', '4294967296', '01']) {
      expect(() => parseUidSet(bad), bad).toThrow();
    }
  });

  it('reads an empty set as no UIDs', () => {
    expect(parseUidSet('  ')).toEqual([]);
  });

  it('keeps a huge range as one range', () => {
    const ranges = parseUidSet('1:4294967295');
    expect(ranges).toEqual([[1, 4294967295]]);
    expect(rangesHas(ranges, 4294967295)).toBe(true);
  });
});

describe('rangesHas', () => {
  it('tests membership at the edges and in the gaps', () => {
    const r = toRanges('2:4,10,20:30');
    const inside = [2, 3, 4, 10, 20, 25, 30];
    const outside = [1, 5, 9, 11, 19, 31];
    for (const u of inside) expect(rangesHas(r, u), String(u)).toBe(true);
    for (const u of outside) expect(rangesHas(r, u), String(u)).toBe(false);
  });
});

describe('formatUidSet', () => {
  it('compacts consecutive UIDs into ranges, never using *', () => {
    expect(formatUidSet([10, 3, 1, 2, 4, 9, 12])).toBe('1:4,9:10,12');
    expect(formatUidSet([])).toBe('');
  });

  it('round-trips through parseUidSet', () => {
    const uids = [5, 6, 7, 100, 3, 42, 43];
    expect(parseUidSet(formatUidSet(uids))).toEqual(toRanges(uids));
  });
});

describe('batchNewestFirst', () => {
  it('splits into batches of at most the size, highest UIDs first, without duplicates', () => {
    expect(batchNewestFirst([1, 2, 3, 4, 5, 5, 9], 3)).toEqual([
      [9, 5, 4],
      [3, 2, 1],
    ]);
  });

  it('rejects a batch size that would loop forever', () => {
    expect(() => batchNewestFirst([1], 0)).toThrow();
  });
});
