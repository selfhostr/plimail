// The list asked by the early start is the very one the mail screen reads: otherwise it is asked twice, for nothing.
import { QueryClient } from '@tanstack/react-query';
import { waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { server } from '../mocks/server.ts';
import { lastListChoice } from '../screens/mail/queries.ts';
import { renderApp } from '../test/renderApp.tsx';
import { startEarlyQueries } from './earlyStart.ts';

afterEach(() => localStorage.clear());

const listKeys = (qc: QueryClient) =>
  qc
    .getQueryCache()
    .findAll({ queryKey: ['mail.listMessages'] })
    .map((q) => JSON.stringify(q.queryKey));

describe('the early list and the mail screen', () => {
  for (const prefs of [
    { keepConversationsTogether: false },
    { keepConversationsTogether: true },
    {
      keepConversationsTogether: false,
      listSort: { 'all:INBOX': { sort: 'from', dir: 'asc', starredFirst: true } },
    },
  ]) {
    it(`ask the same list with ${JSON.stringify(prefs)}`, async () => {
      server.use(http.get('*/api/auth/preferences', () => HttpResponse.json(prefs)));
      const { queryClient } = await renderApp('/mail');
      await waitFor(() => expect(lastListChoice()?.together).toBe(prefs.keepConversationsTogether));
      await waitFor(() => expect(listKeys(queryClient)).not.toEqual([]));
      const shown = listKeys(queryClient);

      localStorage.setItem('plimail-offline-user', 'u1');
      const early = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      startEarlyQueries(early, { pathname: '/mail', search: '' });
      expect(listKeys(early)).toHaveLength(1);
      expect(shown).toContain(listKeys(early)[0]);
    });
  }
});
