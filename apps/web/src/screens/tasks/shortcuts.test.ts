import { describe, expect, it } from 'vitest';
import { shortcutOf } from './shortcuts.ts';

const key = (k: string, extra: Partial<Parameters<typeof shortcutOf>[0]> = {}) =>
  shortcutOf({
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    target: document.body,
    ...extra,
  });

describe('task shortcuts', () => {
  it('uses the keys of Courrier, and x to finish', () => {
    expect([key('j'), key('k'), key('o'), key('x'), key('s'), key('#')]).toEqual([
      'next',
      'previous',
      'open',
      'toggle',
      'star',
      'delete',
    ]);
    expect(key('a')).toBeNull();
  });

  it('stays out of the way of typing and of chords', () => {
    const input = document.createElement('input');
    expect(key('x', { target: input })).toBeNull();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inner = document.createElement('button');
    dialog.append(inner);
    expect(key('x', { target: inner })).toBeNull();
    expect(key('x', { ctrlKey: true })).toBeNull();
    expect(key('x', { metaKey: true })).toBeNull();
    expect(key('x', { altKey: true })).toBeNull();
    expect(key('x', { isComposing: true })).toBeNull();
    expect(key('x', { defaultPrevented: true })).toBeNull();
  });
});
