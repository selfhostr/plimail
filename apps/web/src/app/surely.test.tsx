import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlainLeaveDialog } from './SignOutPlain.tsx';
import { PATIENCE_MS, surely } from './surely.tsx';

const Full = ({ to }: { to: string }) => <p>full {to}</p>;
const Plain = ({ to }: { to: string }) => <p>plain {to}</p>;
type Load = () => Promise<typeof Full>;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it('shows the file at once when it is there', async () => {
  const Sure = surely<{ to: string }>(async () => Full, Plain);
  await Sure.preload();
  render(<Sure to="you" />);
  expect(screen.getByText('full you')).toBeTruthy();
});

it('shows the stand-in when the file is held back, and leaves it there when the file comes', async () => {
  let come = (_: typeof Full) => {};
  const Sure = surely<{ to: string }>(() => new Promise((resolve) => (come = resolve)), Plain);
  const { unmount } = render(<Sure to="you" />);
  expect(screen.queryByText(/you/)).toBeNull();
  await wait(PATIENCE_MS);
  expect(screen.getByText('plain you')).toBeTruthy();
  come(Full);
  await wait(PATIENCE_MS);
  expect(screen.getByText('plain you')).toBeTruthy();
  unmount();
  render(<Sure to="you" />);
  expect(screen.getByText('full you')).toBeTruthy();
});

it('shows the stand-in at once when the file fails, and asks for it again the next time', async () => {
  const load = vi
    .fn<Load>()
    .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'));
  load.mockResolvedValue(Full);
  const Sure = surely<{ to: string }>(load, Plain);
  const { unmount } = render(<Sure to="you" />);
  await wait(0);
  expect(screen.getByText('plain you')).toBeTruthy();
  unmount();
  render(<Sure to="you" />);
  await wait(0);
  expect(screen.getByText('full you')).toBeTruthy();
});

// Under the lock only a box of <body> that *has* `data-over-lock` inside is drawn (Gate.module.css): a stand-in that
// carried it on the box itself was modal and invisible there.
it('marks the box of the stand-in question so that it shows over the lock screen', () => {
  const { unmount } = render(<PlainLeaveDialog onAnswer={() => {}} />);
  const box = [...document.body.children].find((el) => el.querySelector('dialog'));
  expect(box?.querySelector('[data-over-lock]')).toBeTruthy();
  unmount();
});
