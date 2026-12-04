import { afterEach, describe, expect, it } from 'vitest';
import { installInputModality } from './inputModality.ts';

let off: (() => void) | undefined;
afterEach(() => {
  off?.();
  delete document.documentElement.dataset.input;
});

describe('input modality', () => {
  it('reads pointer on hover and click, keyboard on a navigation key', () => {
    off = installInputModality();
    document.dispatchEvent(new Event('pointermove'));
    expect(document.documentElement.dataset.input).toBe('pointer');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    expect(document.documentElement.dataset.input).toBe('keyboard');
    document.dispatchEvent(new Event('pointerdown'));
    expect(document.documentElement.dataset.input).toBe('pointer');
  });

  it('ignores a shortcut with Ctrl, which is no navigation', () => {
    off = installInputModality();
    document.dispatchEvent(new Event('pointermove'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
    expect(document.documentElement.dataset.input).toBe('pointer');
  });
});
