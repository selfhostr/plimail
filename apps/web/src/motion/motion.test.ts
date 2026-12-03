import { describe, expect, it } from 'vitest';
import { withLeaving } from './leaving.ts';

const row = (key: string) => ({ key, kind: 'row' });
const day = (key: string) => ({ key, kind: 'day' });
const keys = (l: { key: string }[]) => l.map((i) => i.key);

describe('withLeaving', () => {
  const prev = [day('d'), row('a'), row('b'), row('c')];

  it('keeps a removed row in place and says it is folding', () => {
    const r = withLeaving(prev, [day('d'), row('a'), row('c')], new Set());
    expect(keys(r.items)).toEqual(['d', 'a', 'b', 'c']);
    expect([...r.folding]).toEqual(['b']);
  });

  it('puts a removed first row back at the top of the group', () => {
    const r = withLeaving(prev, [day('d'), row('b'), row('c')], new Set());
    expect(keys(r.items)).toEqual(['d', 'a', 'b', 'c']);
    expect([...r.folding]).toEqual(['a']);
  });

  it('does not fold a whole new list (another folder)', () => {
    const many = Array.from({ length: 10 }, (_, i) => row(`o${i}`));
    const r = withLeaving(many, [row('n1'), row('n2')], new Set());
    expect(keys(r.items)).toEqual(['n1', 'n2']);
    expect(r.folding.size).toBe(0);
  });

  it('does not keep a heading that left', () => {
    const r = withLeaving([day('d1'), row('a'), day('d2'), row('b')], [day('d2'), row('b')], new Set());
    expect(keys(r.items)).toEqual(['a', 'd2', 'b']);
  });

  it('drops a ghost whose row came back (an undo)', () => {
    const first = withLeaving(prev, [day('d'), row('a'), row('c')], new Set());
    const back = withLeaving(first.items, prev, first.folding);
    expect(keys(back.items)).toEqual(['d', 'a', 'b', 'c']);
    expect(back.folding.size).toBe(0);
  });
});
