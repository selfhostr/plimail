import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { preferences } from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { useAutoRead } from './autoRead.ts';

function prefs(patch: Record<string, unknown>) {
  server.use(http.get('*/api/auth/preferences', () => HttpResponse.json({ ...preferences, ...patch })));
}

function setup(message: { id: string; is_read: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const setRead = vi.fn();
  const view = renderHook(({ m }) => useAutoRead(m, setRead), { wrapper, initialProps: { m: message } });
  return { setRead, view };
}

const unread = { id: 'm1', is_read: false };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('marking an opened message read', () => {
  it('does it at once by default', async () => {
    const { setRead } = setup(unread);
    await waitFor(() => expect(setRead).toHaveBeenCalledWith('m1', true));
    expect(setRead).toHaveBeenCalledTimes(1);
  });

  it('leaves the message alone when the setting is manual', async () => {
    prefs({ markReadBehavior: 'manual' });
    const { setRead } = setup(unread);
    await wait(250);
    expect(setRead).not.toHaveBeenCalled();
  });

  it('waits markReadDelay seconds, and not at all if another message is opened first', async () => {
    prefs({ markReadBehavior: 'delay', markReadDelay: '1' });
    const { setRead, view } = setup(unread);
    await wait(300);
    expect(setRead).not.toHaveBeenCalled();
    view.rerender({ m: { id: 'm2', is_read: true } });
    await wait(1100);
    expect(setRead).not.toHaveBeenCalled();
    view.rerender({ m: { id: 'm3', is_read: false } });
    await waitFor(() => expect(setRead).toHaveBeenCalledWith('m3', true), { timeout: 2000 });
    expect(setRead).toHaveBeenCalledTimes(1);
  });

  it('does not touch a message that is already read', async () => {
    const { setRead } = setup({ id: 'm1', is_read: true });
    await wait(250);
    expect(setRead).not.toHaveBeenCalled();
  });
});
