// The motion of reaction chips: only for what changes while the list is on screen, never for what was there, and
// never with reduced motion.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReactionChips } from '../screens/chat/Reactions.tsx';
import { diffChips } from './motion.ts';

type R = { emoji: string; count: number; me: boolean; users?: never };
const chips = (...r: [string, number][]): R[] => r.map(([emoji, count]) => ({ emoji, count, me: false }));

const motionOn = (on: boolean) => {
  window.matchMedia = ((q: string) => ({
    matches: on ? false : q.includes('reduce'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
};
// The copies that fly off carry the emoji too: the chip is the one of the first.
const chipOf = (emoji: string) => screen.getAllByText(emoji)[0]?.closest('button') as HTMLElement;

describe('diffChips', () => {
  it('tells what is new, what has more, what has fewer and what is gone', () => {
    const { motion, gone } = diffChips(
      chips(['👍', 2], ['❤️', 1], ['😂', 3]),
      chips(['👍', 3], ['😂', 2], ['🎉', 1]),
    );
    expect([...motion]).toEqual([
      ['👍', 'more'],
      ['😂', 'less'],
      ['🎉', 'new'],
    ]);
    expect(gone.map((c) => c.emoji)).toEqual(['❤️']);
  });
});

describe('the chips of a message', () => {
  const view = (r: R[]) => <ReactionChips reactions={r} selfId="me" onToggle={() => undefined} />;
  const original = window.matchMedia;
  beforeEach(() => motionOn(true));
  afterEach(() => {
    cleanup();
    window.matchMedia = original;
  });

  it('do not move for the reactions that are there when the message is drawn', () => {
    render(view(chips(['👍', 2], ['❤️', 1])));
    expect(chipOf('👍').getAttribute('data-motion')).toBeNull();
    expect(chipOf('❤️').getAttribute('data-motion')).toBeNull();
    expect(document.querySelector('[aria-hidden="true"] > [style*="--x"]')).toBeNull();
  });

  it('pop and send a few copies when someone reacts afterwards, on a new emoji and on one more person', async () => {
    const { rerender } = render(view(chips(['👍', 2])));
    rerender(view(chips(['👍', 3], ['🎉', 1])));
    await waitFor(() => expect(chipOf('🎉').getAttribute('data-motion')).toBe('new'));
    expect(chipOf('👍').getAttribute('data-motion')).toBe('more');
    await waitFor(() => expect(chipOf('🎉').querySelectorAll('[style*="--x"]').length).toBeGreaterThan(2));
  });

  it('start from the first reaction of a message that had none', async () => {
    const { rerender } = render(view([]));
    rerender(view(chips(['🔥', 1])));
    await waitFor(() => expect(chipOf('🔥').getAttribute('data-motion')).toBe('new'));
  });

  it('fade out when the reaction is taken off', async () => {
    const { rerender } = render(view(chips(['👍', 1], ['🎉', 1])));
    rerender(view(chips(['👍', 1])));
    await waitFor(() => expect(chipOf('🎉').getAttribute('data-motion')).toBe('leaving'));
    await waitFor(() => expect(screen.queryByText('🎉')).toBeNull());
  });

  it('stay still with reduced motion', async () => {
    motionOn(false);
    const { rerender } = render(view(chips(['👍', 2])));
    rerender(view(chips(['👍', 3], ['🎉', 1])));
    await waitFor(() => expect(screen.getByText('🎉')).toBeTruthy());
    expect(chipOf('🎉').getAttribute('data-motion')).toBeNull();
    expect(chipOf('👍').getAttribute('data-motion')).toBeNull();
    expect(document.querySelector('[style*="--x"]')).toBeNull();
  });
});
