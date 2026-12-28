// The read mark that did not arrive: sent again, and never in a tight loop.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPushUp } from '../../app/push.ts';
import { server } from '../../mocks/server.ts';
import { retryWait, useReadMark } from './useReadMark.ts';

let answer: () => Response;
let sent: string[];

beforeEach(() => {
  sent = [];
  answer = () => HttpResponse.error();
  server.use(
    http.post('*/api/chat/conversations/:id/read', async ({ request }) => {
      sent.push(((await request.json()) as { seq: string }).seq);
      return answer();
    }),
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: false });
});
afterEach(() => {
  vi.useRealTimers();
  setPushUp(false);
});

const ok = () => HttpResponse.json({ ok: true });
/** Lets `ms` go by, and the requests of that time be answered. */
const pass = async (ms: number) => {
  for (let i = 0; i < 20; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(i === 0 ? ms : 0);
      await new Promise((r) => setImmediate(r));
    });
  }
};
const mount = (seq: string | undefined = '7') => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(({ seq }: { seq: string | undefined }) => useReadMark('c1', seq), {
    wrapper,
    initialProps: { seq } as { seq: string | undefined },
  });
};

describe('a read mark that failed', () => {
  it('is sent again after a while, then no more once it arrived', async () => {
    mount();
    await pass(0);
    expect(sent).toEqual(['7']);
    answer = ok;
    await pass(5_000);
    expect(sent).toEqual(['7', '7']);
    await pass(600_000);
    expect(sent).toHaveLength(2);
  });

  it('waits longer each time while the server is down', async () => {
    expect([1, 2, 3, 4, 5, 9].map(retryWait)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    mount();
    await pass(0);
    await pass(4_900);
    expect(sent).toHaveLength(1);
    await pass(100);
    expect(sent).toHaveLength(2);
    await pass(9_900);
    expect(sent).toHaveLength(2);
    await pass(100);
    expect(sent).toHaveLength(3);
  });

  it('is sent again at once when the page is looked at again, or when the push is back', async () => {
    const { rerender } = mount();
    await pass(0);
    rerender({ seq: undefined });
    await pass(0);
    expect(sent).toHaveLength(1);
    rerender({ seq: '7' });
    await pass(0);
    expect(sent).toHaveLength(2);
    answer = ok;
    act(() => setPushUp(true));
    await pass(0);
    expect(sent).toHaveLength(3);
    await pass(600_000);
    expect(sent).toHaveLength(3);
  });

  it('stops at a final answer, and when the conversation is left', async () => {
    answer = () => HttpResponse.json({ error: 'Not found' }, { status: 404 });
    const gone = mount();
    await pass(0);
    await pass(600_000);
    expect(sent).toHaveLength(1);
    gone.unmount();

    answer = () => HttpResponse.error();
    const left = mount('8');
    await pass(0);
    left.unmount();
    await pass(600_000);
    expect(sent).toEqual(['7', '8']);
  });
});
