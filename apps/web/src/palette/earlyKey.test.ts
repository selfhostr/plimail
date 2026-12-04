import { describe, expect, it } from 'vitest';
import { frameGone, frameReady, listenEarlyPaletteKey } from './openState.ts';

const press = (init: KeyboardEventInit = { key: 'k', ctrlKey: true }) => {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  document.dispatchEvent(e);
  return e;
};

describe('Ctrl K pressed before the app frame has mounted', () => {
  listenEarlyPaletteKey();

  it('is kept, and the frame opens the palette when it mounts', () => {
    expect(press().defaultPrevented).toBe(true);
    expect(frameReady()).toBe(true);
    frameGone();
  });

  it('is forgotten after a few seconds, and by another key', () => {
    press();
    expect(frameReady(Date.now() + 6_000)).toBe(false);
    frameGone();
    press({ key: 'j', ctrlKey: true });
    press({ key: 'k' });
    expect(frameReady()).toBe(false);
    frameGone();
  });

  it('is left to the frame once mounted: no second listener, no stale press', () => {
    expect(frameReady()).toBe(false);
    expect(press().defaultPrevented).toBe(false);
    frameGone();
    expect(frameReady()).toBe(false);
    frameGone();
  });
});
