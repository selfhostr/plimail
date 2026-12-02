import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncStoreFor } from '../app/sync.ts';
import * as fx from '../mocks/fixtures.ts';
import { live } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';
import { ConnectionBanner, lastSyncLabel } from './ConnectionBanner.tsx';

const NOW = new Date(2026, 10, 30, 9, 0); // Monday 30 November 2026, 09:00 local

function renderBanner() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
  });
  queryClient.setQueryData(
    ['accounts.list'],
    [
      { ...fx.accounts[0], last_sync: new Date(2026, 10, 30, 8, 42).toISOString() },
      { ...fx.accounts[1], last_sync: new Date(2026, 10, 30, 8, 15).toISOString() },
    ],
  );
  render(
    <QueryClientProvider client={queryClient}>
      <ConnectionBanner />
    </QueryClientProvider>,
  );
  return syncStoreFor(queryClient);
}

afterEach(() => vi.useRealTimers());

describe('ConnectionBanner', () => {
  it('shows "Reconnexion…" once the socket has been down for 5 s, with the last sync, and goes when back', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    const sync = renderBanner();
    const connected = { type: 'connected' } as const;
    act(() => {
      sync.setStatus('open');
      sync.dispatch(connected);
      sync.setStatus('reconnecting');
    });
    act(() => {
      vi.advanceTimersByTime(4_999);
    });
    expect(screen.queryByRole('status')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('status').textContent).toBe('Reconnexion…Dernière synchro à 08:42');

    // A socket that opens without the server's `connected` (refused, closed at once) is still down.
    act(() => sync.setStatus('open'));
    act(() => sync.setStatus('reconnecting'));
    expect(screen.getByRole('status')).toBeTruthy();
    act(() => {
      sync.setStatus('open');
      sync.dispatch(connected);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('stays hidden while connected or after logout', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    const sync = renderBanner();
    act(() => {
      sync.setStatus('open');
      sync.dispatch({ type: 'connected' });
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.queryByRole('status')).toBeNull();
    act(() => sync.setStatus('stopped'));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('names the day of a sync that was not today', () => {
    expect(lastSyncLabel(new Date(2026, 10, 28, 17, 5), NOW)).toBe('Dernière synchro le 28 nov. à 17:05');
  });
});

describe('live updates in the app', () => {
  it('applies pushed events to the cache: account errors, then a sync that refetches the counts', async () => {
    const sockets: Array<{ send(data: string): void }> = [];
    server.use(live.addEventListener('connection', ({ client }) => sockets.push(client)));
    const { queryClient } = await renderApp('/mail');
    const perso = fx.accounts[0]?.id as string;
    await waitFor(() => expect(queryClient.getQueryData(['accounts.list'])).toBeTruthy());
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    const push = (e: object) => {
      for (const s of sockets) s.send(JSON.stringify(e));
    };
    const account = () =>
      queryClient.getQueryData<typeof fx.accounts>(['accounts.list'])?.find((a) => a.id === perso);

    push({ type: 'account_error', accountId: perso, error: 'Authentication failed', code: 'auth_failed' });
    await waitFor(() => expect(account()?.sync_error_code).toBe('auth_failed'));
    push({ type: 'account_connected', accountId: perso });
    await waitFor(() => expect(account()?.sync_error).toBeNull());

    const before = queryClient.getQueryState(['mail.unreadCounts'])?.dataUpdateCount ?? 0;
    push({ type: 'sync_complete', accountId: perso });
    await waitFor(() =>
      expect(queryClient.getQueryState(['mail.unreadCounts'])?.dataUpdateCount).toBeGreaterThan(before),
    );
    expect(account()?.last_sync).not.toBe(fx.accounts[0]?.last_sync);

    // An unknown frame is logged and changes nothing.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    push({ type: 'account_error', accountId: perso, error: 'x', code: 'nope' });
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(account()?.sync_error).toBeNull();
    warn.mockRestore();
  });
});
