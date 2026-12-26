import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
