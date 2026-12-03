import { describe, expect, it } from 'vitest';
import { emptySelection, extend, prune, toggle } from './selection.ts';

const order = ['a', 'b', 'c', 'd', 'e'];

describe('selection', () => {
  it('toggles one message and remembers it as the anchor', () => {
    const one = toggle(emptySelection, 'b');
    expect([...one.ids]).toEqual(['b']);
    expect(one.anchor).toBe('b');
    expect([...toggle(one, 'b').ids]).toEqual([]);
  });

  it('adds the range from the anchor, in either direction', () => {
    const from = toggle(emptySelection, 'b');
    expect([...extend(from, order, 'd').ids].sort()).toEqual(['b', 'c', 'd']);
    const back = toggle(emptySelection, 'd');
    expect([...extend(back, order, 'a').ids].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps what was picked before the range', () => {
    const picked = toggle(toggle(emptySelection, 'a'), 'c');
    expect([...extend(picked, order, 'e').ids].sort()).toEqual(['a', 'c', 'd', 'e']);
  });

  it('toggles when there is no anchor to extend from', () => {
    expect([...extend(emptySelection, order, 'c').ids]).toEqual(['c']);
  });

  it('drops messages that left the list', () => {
    const sel = extend(toggle(emptySelection, 'a'), order, 'c');
    const pruned = prune(sel, ['a', 'd']);
    expect([...pruned.ids]).toEqual(['a']);
    expect(pruned.anchor).toBeUndefined();
    expect(prune(sel, order)).toBe(sel);
  });
});
