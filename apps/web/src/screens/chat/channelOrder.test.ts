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

  it('writes the whole group once one of its rows moves', () => {
    expect(placeId(['a', 'b', 'c'], ['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b']);
    expect(placeId(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c']);
  });

  it('keeps a hidden channel in its place, and refuses a move that changes nothing', () => {
    expect(placeId(['a', 'h', 'b', 'c'], ['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'h', 'a', 'b']);
    expect(placeId(['h', 'a', 'b'], ['a', 'b'], 'a', 1)).toEqual(['h', 'b', 'a']);
    expect(placeId(['a', 'b'], ['a', 'b'], 'a', 0)).toBeNull();
    expect(placeId(['a', 'b'], ['a', 'b'], 'a', 2)).toBeNull();
    expect(placeId(['a', 'b'], ['a', 'b'], 'zz', 0)).toBeNull();
  });
});
