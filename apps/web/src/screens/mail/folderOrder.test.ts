import { describe, expect, it } from 'vitest';
import { folderOrders, placeFolder, slotIndex } from './folderOrder.ts';

describe('folder order', () => {
  it('reads MailFlow’s { accountId: paths[] } and leaves out what is not a path', () => {
    expect(folderOrders({ a: ['INBOX', 3, '', 'INBOX', 'Sent'], b: 'oops' })).toEqual({
      a: ['INBOX', 'Sent'],
    });
    expect(folderOrders(['INBOX'])).toEqual({});
    expect(folderOrders(undefined)).toEqual({});
  });

  it('writes the whole group of siblings in its new order, after the other groups', () => {
    const siblings = ['INBOX', 'Sent', 'Archive', 'Projets'];
    expect(placeFolder(['Projets/b', 'Projets/a'], siblings, 'Archive', 0)).toEqual([
      'Projets/b',
      'Projets/a',
      'Archive',
      'INBOX',
      'Sent',
      'Projets',
    ]);
    // A path of the group already stored is not kept twice.
    expect(placeFolder(['Sent', 'INBOX'], ['Sent', 'INBOX'], 'INBOX', 0)).toEqual(['INBOX', 'Sent']);
  });

  it('returns null when nothing changes or the place does not exist', () => {
    expect(placeFolder([], ['a', 'b'], 'a', 0)).toBeNull();
    expect(placeFolder([], ['a', 'b'], 'a', 2)).toBeNull();
    expect(placeFolder([], ['a', 'b'], 'c', 0)).toBeNull();
  });

  it('turns the gap a folder is dropped into into its new index', () => {
    const siblings = ['a', 'b', 'c'];
    expect(slotIndex(siblings, 'a', 3)).toBe(2);
    expect(slotIndex(siblings, 'c', 0)).toBe(0);
    expect(slotIndex(siblings, 'a', 1)).toBe(0);
  });
});
