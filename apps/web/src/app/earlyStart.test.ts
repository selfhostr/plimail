import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { opensOnInbox, startEarlyQueries } from './earlyStart.ts';

const urls: string[] = [];

beforeEach(() => {
  urls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      urls.push(input);
      const body = input.includes('/auth/preferences')
        ? { keepConversationsTogether: true }
        : input.includes('/mail/messages')
          ? { messages: [], total: 0 }
          : {};
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

test('the inbox is what the app opens on; a search, a category or another screen is not', () => {
  expect(opensOnInbox('/mail', '')).toBe(true);
  expect(opensOnInbox('/mail/', '?m=abc')).toBe(true);
  expect(opensOnInbox('/', '')).toBe(true);
  expect(opensOnInbox('/mail', '?q=facture')).toBe(false);
  expect(opensOnInbox('/mail', '?cat=news')).toBe(false);
  expect(opensOnInbox('/mail/snoozed', '')).toBe(false);
  expect(opensOnInbox('/calendar', '')).toBe(false);
});

test('a browser never signed in asks for nothing: the visitor of the sign-in page costs the server nothing', async () => {
  startEarlyQueries(new QueryClient(), { pathname: '/mail', search: '' });
  await new Promise((r) => setTimeout(r, 20));
  expect(urls).toEqual([]);
});

test('a signed-in browser asks for the session, the preferences, the rest and the list at once', () => {
  localStorage.setItem('plimail-offline-user', 'u1');
  startEarlyQueries(new QueryClient(), { pathname: '/mail', search: '' });
  // Before any answer: the list does not wait for the preferences.
  for (const path of ['/auth/me', '/auth/preferences', '/accounts', '/mail/unread-counts', '/labels'])
    expect(urls.some((u) => u.includes(path))).toBe(true);
  expect(urls.filter((u) => u.includes('/mail/messages?')).length).toBe(1);
  expect(urls.find((u) => u.includes('/mail/messages?'))).toContain('conversations=true');
});

test('a search or another screen does not ask for the inbox list', () => {
  localStorage.setItem('plimail-offline-user', 'u1');
  startEarlyQueries(new QueryClient(), { pathname: '/mail', search: '?q=facture' });
  startEarlyQueries(new QueryClient(), { pathname: '/calendar', search: '' });
  expect(urls.some((u) => u.includes('/mail/messages?'))).toBe(false);
  expect(urls.some((u) => u.includes('/auth/me'))).toBe(true);
});
