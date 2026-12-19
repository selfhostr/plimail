import { describe, expect, it } from 'vitest';
import { emptySelection, extend, extendTo, only, prune, toggle, toggleMany } from './selection.ts';

const order = ['a', 'b', 'c', 'd', 'e'];
const ids = (s: { ids: ReadonlySet<string> }) => [...s.ids].sort();

describe('selection', () => {
  it('toggles one message and remembers it as the anchor', () => {
    const one = toggle(emptySelection, 'b');
    expect(ids(one)).toEqual(['b']);
    expect(one.anchor).toBe('b');
    expect(ids(toggle(one, 'b'))).toEqual([]);
  });

  it('a plain click selects nothing but is the anchor, and Ctrl click then keeps the opened message', () => {
    const clicked = only('b');
    expect(clicked.ids.size).toBe(0);
    expect(ids(toggle(clicked, 'd'))).toEqual(['b', 'd']);
    expect(ids(toggle(clicked, 'b'))).toEqual(['b']);
  });

  it('Shift click replaces the selection with the range from the anchor, in either direction', () => {
    expect(ids(extend(only('b'), order, 'd'))).toEqual(['b', 'c', 'd']);
    expect(ids(extend(only('d'), order, 'a'))).toEqual(['a', 'b', 'c', 'd']);
    const pivot = extend(only('c'), order, 'e');
    expect(ids(extend(pivot, order, 'a'))).toEqual(['a', 'b', 'c']);
    expect(pivot.anchor).toBe('c');
  });

  it('Ctrl+Shift click keeps what was picked before the range', () => {
    const picked = toggle(toggle(emptySelection, 'a'), 'c');
    expect(ids(extend(picked, order, 'e', true))).toEqual(['a', 'c', 'd', 'e']);
    expect(ids(extend(picked, order, 'e'))).toEqual(['c', 'd', 'e']);
  });

  it('toggles when there is no anchor to extend from', () => {
    expect(ids(extend(emptySelection, order, 'c'))).toEqual(['c']);
    expect(ids(extend(only('zz'), order, 'c'))).toEqual(['c']);
  });

  it('Shift+arrow grows and shrinks the range around the anchor', () => {
    const one = extendTo(only('b'), order, 'b', 'c');
    expect(ids(one)).toEqual(['b', 'c']);
    expect(ids(extendTo(one, order, 'c', 'd'))).toEqual(['b', 'c', 'd']);
    expect(ids(extendTo(one, order, 'c', 'b'))).toEqual(['b']);
    expect(ids(extendTo(one, order, 'c', 'a'))).toEqual(['a', 'b']);
    expect(ids(extendTo(emptySelection, order, 'c', 'd'))).toEqual(['c', 'd']);
  });

  it('drops messages that left the list', () => {
    const sel = extend(toggle(emptySelection, 'a'), order, 'c');
    const pruned = prune(sel, ['a', 'd']);
    expect([...pruned.ids]).toEqual(['a']);
    expect(pruned.anchor).toBe('a');
    expect(prune(sel, order)).toBe(sel);
    expect(prune(toggle(emptySelection, 'a'), ['b']).anchor).toBeUndefined();
  });
});

describe('toggleMany', () => {
  it('picks a conversation\'s mails together, and puts them all back when every one is picked', () => {
    const picked = toggleMany(emptySelection, ['a', 'b', 'c']);
    expect([...picked.ids]).toEqual(['a', 'b', 'c']);
    expect(picked.anchor).toBe('a');
    expect(toggleMany(picked, ['a', 'b', 'c']).ids.size).toBe(0);
  });

  it('completes a partly picked conversation instead of clearing it, and keeps the others', () => {
    const sel = toggle(toggle(emptySelection, 'x'), 'a');
    expect([...toggleMany(sel, ['a', 'b']).ids].sort()).toEqual(['a', 'b', 'x']);
  });

  it('counts the open mail as picked once a conversation joins it, as a second click would', () => {
    expect([...toggleMany(only('open'), ['a', 'b']).ids].sort()).toEqual(['a', 'b', 'open']);
  });

  it('does nothing for a conversation with no mail', () => {
    expect(toggleMany(emptySelection, [])).toBe(emptySelection);
  });
});
