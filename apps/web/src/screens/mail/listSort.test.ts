import { describe, expect, it } from 'vitest';
import {
  defaultOrder,
  isDefaultOrder,
  orderOf,
  orderQuery,
  pickField,
  sortable,
  sortKey,
  withOrder,
} from './listSort.ts';

describe('list sort', () => {
  it('keys the unified inbox and each folder apart', () => {
    expect(sortKey({ folder: 'INBOX' })).toBe('all:INBOX');
    expect(sortKey({ accountId: 'a1', folder: 'Sent' })).toBe('a1:Sent');
  });

  it('reads a folder order, the default when nothing is stored or the entry is odd', () => {
    const map = { 'a1:Sent': { sort: 'from' as const, dir: 'asc' as const, starredFirst: true } };
    expect(orderOf(map, { accountId: 'a1', folder: 'Sent' })).toEqual(map['a1:Sent']);
    expect(orderOf(map, { accountId: 'a1', folder: 'INBOX' })).toEqual(defaultOrder);
    expect(orderOf({ 'all:INBOX': { sort: 'size' } as never }, { folder: 'INBOX' })).toEqual(defaultOrder);
  });

  it('asks the server for nothing in the default order, and for each choice otherwise', () => {
    expect(orderQuery(defaultOrder)).toEqual({});
    expect(orderQuery({ sort: 'date', dir: 'asc', starredFirst: false })).toEqual({
      sort: 'date',
      dir: 'asc',
    });
    expect(orderQuery({ sort: 'subject', dir: 'asc', starredFirst: true })).toEqual({
      sort: 'subject',
      dir: 'asc',
      starredFirst: 'true',
    });
  });

  it('starts a new field at its natural direction and keeps the one already chosen', () => {
    expect(pickField(defaultOrder, 'from')).toEqual({ sort: 'from', dir: 'asc', starredFirst: false });
    const asc = { sort: 'from' as const, dir: 'desc' as const, starredFirst: false };
    expect(pickField(asc, 'from')).toBe(asc);
    expect(pickField(asc, 'date').dir).toBe('desc');
  });

  it('forgets the folder when its order goes back to the default', () => {
    const chosen = { sort: 'from' as const, dir: 'asc' as const, starredFirst: false };
    const map = withOrder({ 'x:INBOX': defaultOrder, 'b:INBOX': chosen }, 'a:INBOX', chosen);
    expect(Object.keys(map).sort()).toEqual(['a:INBOX', 'b:INBOX', 'x:INBOX']);
    expect(withOrder(map, 'a:INBOX', defaultOrder)['a:INBOX']).toBeUndefined();
    expect(isDefaultOrder(defaultOrder)).toBe(true);
  });

  it('does not sort a search or the snoozed view', () => {
    expect(sortable({}, false)).toBe(true);
    expect(sortable({}, true)).toBe(false);
    expect(sortable({ snoozed: true }, false)).toBe(false);
  });
});
