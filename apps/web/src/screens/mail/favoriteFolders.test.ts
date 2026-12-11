import { describe, expect, it } from 'vitest';
import { placeKey, splitKey } from './favoriteFolders.ts';

describe('favorite folders', () => {
  it('splits a key at its first colon: a path may hold one', () => {
    expect(splitKey('a1:Projets/2027:x')).toEqual({ accountId: 'a1', path: 'Projets/2027:x' });
    expect(splitKey('nocolon')).toBeNull();
  });

  it('puts a key before another, last, or adds it, and leaves a no-op alone', () => {
    expect(placeKey(['a', 'b', 'c'], 'a', null)).toEqual(['b', 'c', 'a']);
    expect(placeKey(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(placeKey(['a', 'b'], 'x', 'b')).toEqual(['a', 'x', 'b']);
    const same = ['a', 'b'];
    expect(placeKey(same, 'a', 'b')).toBe(same);
    expect(placeKey(same, 'b', null)).toBe(same);
    expect(placeKey(same, 'a', 'a')).toBe(same);
  });
});
