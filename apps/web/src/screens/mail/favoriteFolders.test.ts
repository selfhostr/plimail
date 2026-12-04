import { describe, expect, it } from 'vitest';
import { moveKey, splitKey } from './favoriteFolders.ts';

describe('favorite folders', () => {
  it('splits a key at its first colon: a path may hold one', () => {
    expect(splitKey('a1:Projets/2027:x')).toEqual({ accountId: 'a1', path: 'Projets/2027:x' });
    expect(splitKey('nocolon')).toBeNull();
  });

  it('moves a key and leaves a no-op alone', () => {
    expect(moveKey(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    const same = ['a', 'b'];
    expect(moveKey(same, 1, 5)).toBe(same);
  });
});
