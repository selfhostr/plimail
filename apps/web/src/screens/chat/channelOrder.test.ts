import { describe, expect, it } from 'vitest';
import { chatOrder, placeId, sortByOrder } from './channelOrder.ts';

const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
const ids = (l: { id: string }[]) => l.map((x) => x.id);

describe('the personal order of the channels', () => {
  it('keeps the default order when nothing was ever arranged', () => {
    expect(ids(sortByOrder(items, []))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('puts the listed ones first, as listed, and a new one at the end', () => {
    expect(ids(sortByOrder(items, ['c', 'a']))).toEqual(['c', 'a', 'b', 'd']);
  });

  it('forgets a channel that is deleted or left, without a trace', () => {
    expect(ids(sortByOrder(items, ['gone', 'd', 'b']))).toEqual(['d', 'b', 'a', 'c']);
  });

  it('reads only lists of ids from the stored preference', () => {
    expect(chatOrder({ teams: ['a', 'a', 3, ''], rooms: 'x' })).toEqual({ teams: ['a'], rooms: [] });
    expect(chatOrder(undefined)).toEqual({ teams: [], rooms: [] });
  });

  it('writes the whole shown group once one of its rows moves', () => {
    const known = new Set(['a', 'b', 'c', 'd']);
    expect(placeId([], ['a', 'b', 'c'], known, 'c', 0)).toEqual(['c', 'a', 'b']);
    expect(placeId(['a', 'b', 'c'], ['a', 'b', 'c'], known, 'a', 1)).toEqual(['b', 'a', 'c']);
  });

  it('keeps a hidden channel listed, drops one that no longer exists, and refuses a move that changes nothing', () => {
    const known = new Set(['a', 'b', 'h']);
    expect(placeId(['gone', 'h', 'a'], ['a', 'b'], known, 'b', 0)).toEqual(['b', 'a', 'h']);
    expect(placeId([], ['a', 'b'], known, 'a', 0)).toBeNull();
    expect(placeId([], ['a', 'b'], known, 'a', 2)).toBeNull();
    expect(placeId([], ['a', 'b'], known, 'zz', 0)).toBeNull();
  });
});
