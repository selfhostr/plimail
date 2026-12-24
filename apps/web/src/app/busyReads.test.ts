import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bodyQuery, messageQuery } from '../screens/mail/queries.ts';
import { searchErrorText } from '../search/queries.ts';
import { t } from '../strings.ts';
import { createQueryClient } from './api.ts';

// A busy server is asked three times by the client itself. A screen whose `retry` forgets it asks nine times.
const ID = '7f1c1d0e-2b7a-4c4e-9d55-0b6f3c1a2e01';
const busy = () =>
  new Response(JSON.stringify({ error: 'busy', code: 'server_busy' }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'retry-after': '5' },
  });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('opening a mail asks a busy server three times for each thing, not nine', async () => {
  const fetch = vi.fn(async () => busy());
  vi.stubGlobal('fetch', fetch);
  const qc = createQueryClient();
  const failed = Promise.all(
    [messageQuery(ID), bodyQuery(ID)].map((q) => qc.fetchQuery(q as never).catch((e: unknown) => e)),
  );
  await vi.advanceTimersByTimeAsync(120_000);
  const [err] = await failed;
  expect(fetch).toHaveBeenCalledTimes(6);
  expect(searchErrorText(err)).toBe(t.search.errors.busy);
});
