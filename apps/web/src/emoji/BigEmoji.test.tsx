// Emoji alone in a message: sizes by count, the animation on arrival and on a click, nothing with reduced motion.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetAnimations } from './animated.ts';
import { BigEmoji, isFresh, moveOf } from './BigEmoji.tsx';
import { emojiOnly } from './emojiOnly.ts';

const motion = (reduced: boolean) => {
  window.matchMedia = ((q: string) => ({
    matches: reduced && q.includes('reduce'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
};
const original = window.matchMedia;
const view = (text: string, fresh = false) =>
  render(<BigEmoji emoji={emojiOnly(text) as never} fresh={fresh} />);

beforeEach(() => {
  forgetAnimations();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('index.json') ? Response.json({ '1f44d': 1500 }) : new Response('', { status: 404 }),
    ),
  );
  // jsdom does not decode pictures.
  vi.stubGlobal(
    'Image',
    class {
      src = '';
      decode = () => Promise.resolve();
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.matchMedia = original;
});

describe('an emoji alone', () => {
  it('is very large up to three and large up to ten', () => {
    motion(false);
    view('😀🎉👍');
    expect(document.querySelector('[data-size="huge"]')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(3);
    cleanup();
    view('😀😀😀😀😀');
    expect(document.querySelector('[data-size="big"]')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(5);
  });

  it('plays its file when it arrives, then goes back to the still emoji', async () => {
    motion(false);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    view('👍', true);
    const img = await waitFor(() => {
      const el = document.querySelector('img');
      expect(el).toBeTruthy();
      return el as HTMLImageElement;
    });
    expect(img.getAttribute('src')).toBe('/emoji-anim/1f44d.webp');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500 * 2 + 200);
    });
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('👍')).toBeTruthy();
    vi.useRealTimers();
  });

  it('plays again on a click, with the CSS movement when there is no file', async () => {
    motion(false);
    view('🎉');
    expect(document.querySelector('[data-move]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '🎉' }));
    await waitFor(() => expect(document.querySelector('[data-move="bounce"]')).toBeTruthy());
  });

  it('does not play an old message, and does nothing at all with reduced motion', async () => {
    motion(false);
    view('👍', false);
    await new Promise((r) => setTimeout(r, 30));
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('[data-move]')).toBeNull();
    cleanup();
    motion(true);
    view('👍', true);
    fireEvent.click(screen.getByRole('button', { name: '👍' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('[data-move]')).toBeNull();
    expect(document.querySelector('[data-size="huge"]')).toBeTruthy();
  });
});

describe('helpers', () => {
  it('chooses the movement of an emoji without a file', () => {
    expect(moveOf('❤️')).toBe('beat');
    expect(moveOf('😂')).toBe('shake');
    expect(moveOf('🎉')).toBe('bounce');
  });

  it('calls a message fresh for ten seconds', () => {
    const now = Date.parse('2026-12-23T10:00:30Z');
    expect(isFresh('2026-12-23T10:00:25Z', now)).toBe(true);
    expect(isFresh('2026-12-23T10:00:00Z', now)).toBe(false);
  });
});
