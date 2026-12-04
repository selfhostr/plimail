import { route } from '@plimail/client';
import type { RequestHandler } from 'msw';
import * as fx from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

/** What the mock server holds and received, for tests to change and look at. */
export const advancedMock = {
  update: { current: '0.1.0', latest: '0.1.0' as string | null, updateAvailable: false, disabled: false } as {
    current: string;
    latest: string | null;
    url?: string;
    updateAvailable: boolean;
    disabled: boolean;
  },
  updateChecks: 0,
  syncNow: [] as unknown[],
  /** Bodies of `sync.now` (the list-header button). */
  syncNowButton: [] as unknown[],
  syncFolders: [] as unknown[],
  reindexes: [] as string[],
  /** Ids of accounts whose reindex is already running. */
  reindexRunning: new Set<string>(),
  reindexFails: false,
};

const seedUpdate = () => ({
  ...advancedMock.update,
  current: '0.1.0',
  latest: '0.1.0',
  updateAvailable: false,
  disabled: false,
});

export const advancedHandlers: RequestHandler[] = [
  mockRoute(route('system.version'), () => ({ version: '0.1.0', sha: '3f9c2ab' })),
  mockRoute(route('system.update'), () => {
    advancedMock.updateChecks++;
    return advancedMock.update;
  }),
  mockRoute(route('mail.syncNow'), async ({ request }) => {
    advancedMock.syncNow.push(await body(request));
    return { ok: true };
  }),
  mockRoute(route('sync.now'), async ({ request }) => {
    advancedMock.syncNowButton.push(await body(request));
    return new Response(JSON.stringify({ ok: true }), {
      status: 202,
      headers: { 'content-type': 'application/json' },
    });
  }),
  mockRoute(route('mail.syncFolders'), async ({ request }) => {
    advancedMock.syncFolders.push(await body(request));
    return { ok: true };
  }),
  mockRoute(route('accounts.list'), () => fx.accounts),
  mockRoute(route('accounts.reindex'), ({ params }) => {
    const id = String(params.id);
    if (advancedMock.reindexFails) return fail(500, 'Failed to start reindex');
    if (!fx.accounts.some((a) => a.id === id)) return fail(404, 'Account not found');
    const alreadyRunning = advancedMock.reindexRunning.has(id);
    if (!alreadyRunning) advancedMock.reindexes.push(id);
    return { ok: true, alreadyRunning };
  }),
];

/** Puts the mock state back as it was (between tests). */
export function resetAdvancedMocks() {
  advancedMock.update = seedUpdate();
  delete advancedMock.update.url;
  advancedMock.updateChecks = 0;
  advancedMock.syncNow.length = 0;
  advancedMock.syncNowButton.length = 0;
  advancedMock.syncFolders.length = 0;
  advancedMock.reindexes.length = 0;
  advancedMock.reindexRunning.clear();
  advancedMock.reindexFails = false;
}
