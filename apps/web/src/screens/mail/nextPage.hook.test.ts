import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useNextPage } from './nextPage.ts';

/** A request that ends when told to. */
function pages() {
  const ends: { done: () => void; fail: () => void }[] = [];
  const fetchNextPage = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => ends.push({ done: resolve, fail: () => reject(new Error()) })),
  );
  return { ends, fetchNextPage };
}

it('asks once however often the end of the list is seen, then again once that request has ended', async () => {
  const { ends, fetchNextPage } = pages();
  const { result, rerender } = renderHook(() => useNextPage(fetchNextPage, 'inbox'));
  const first = result.current;
  act(() => first());
  rerender();
  act(() => result.current());
  expect(fetchNextPage).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(first);
  await act(async () => ends[0]?.done());
  // A new function: the list looks at its end again, even when nothing else changed.
  expect(result.current).not.toBe(first);
  act(() => result.current());
  expect(fetchNextPage).toHaveBeenCalledTimes(2);
  await act(async () => ends[1]?.fail());
  act(() => result.current());
  expect(fetchNextPage).toHaveBeenCalledTimes(3);
});

it('does not hold the next page of another list back', async () => {
  const { ends, fetchNextPage } = pages();
  const { result, rerender } = renderHook(({ id }) => useNextPage(fetchNextPage, id), {
    initialProps: { id: 'inbox' },
  });
  act(() => result.current());
  rerender({ id: 'sent' });
  act(() => result.current());
  expect(fetchNextPage).toHaveBeenCalledTimes(2);
  // The end of the first one does not let the second be asked twice.
  await act(async () => ends[0]?.done());
  act(() => result.current());
  expect(fetchNextPage).toHaveBeenCalledTimes(2);
});
