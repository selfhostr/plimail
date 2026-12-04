import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFollowAccounts } from './queries.ts';
import { syncStatusRoute } from './routes.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const qc = new QueryClient();
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { invalidate, wrapper };
}

describe('useFollowAccounts', () => {
  it('does not ask the engine again for the first list, nor for a poll that brought nothing new', () => {
    const { invalidate, wrapper } = setup();
    const list = [{ id: 'a' }];
    const { rerender } = renderHook(({ accounts }) => useFollowAccounts(accounts), {
      wrapper,
      initialProps: { accounts: undefined as unknown },
    });
    rerender({ accounts: list });
    vi.advanceTimersByTime(10_000);
    // Same list again: TanStack keeps the reference when a refetch changes nothing.
    rerender({ accounts: list });
    vi.advanceTimersByTime(10_000);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('asks again soon after the accounts really change', () => {
    const { invalidate, wrapper } = setup();
    const { rerender } = renderHook(({ accounts }) => useFollowAccounts(accounts), {
      wrapper,
      initialProps: { accounts: [{ id: 'a', error: null }] as unknown },
    });
    rerender({ accounts: [{ id: 'a', error: 'auth' }] });
    vi.advanceTimersByTime(5_000);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [syncStatusRoute.id] });
  });
});
