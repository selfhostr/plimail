import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { prepareOffline } from '../offline/offline.ts';
import { hydrate } from '../offline/persist.ts';
import type { KV } from '../offline/store.ts';
import { authHandler } from '../screens/auth/AuthWatcher.tsx';
import { onAuthEvent } from '../screens/auth/session.ts';
import { rememberListChoice } from '../screens/mail/queries.ts';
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
  rememberListChoice({ sort: undefined, together: true });
  startEarlyQueries(new QueryClient(), { pathname: '/mail', search: '' });
  // Before any answer: the list does not wait for the preferences.
  for (const path of ['/auth/me', '/auth/preferences', '/accounts', '/mail/unread-counts', '/labels'])
    expect(urls.some((u) => u.includes(path))).toBe(true);
  expect(urls.filter((u) => u.includes('/mail/messages?')).length).toBe(1);
  expect(urls.find((u) => u.includes('/mail/messages?'))).toContain('conversations=true');
});

test('the list is asked the way it was last shown here, and not at all before it was shown once', () => {
  localStorage.setItem('plimail-offline-user', 'u1');
  const list = () => urls.filter((u) => u.includes('/mail/messages?'));
  startEarlyQueries(new QueryClient(), { pathname: '/mail', search: '' });
  expect(list()).toEqual([]);
  rememberListChoice({ sort: undefined, together: false });
  startEarlyQueries(new QueryClient(), { pathname: '/mail', search: '' });
  expect(list()).toHaveLength(1);
  expect(list()[0]).not.toContain('conversations');
});

test('a search or another screen does not ask for the inbox list', () => {
  localStorage.setItem('plimail-offline-user', 'u1');
  startEarlyQueries(new QueryClient(), { pathname: '/mail', search: '?q=facture' });
  startEarlyQueries(new QueryClient(), { pathname: '/calendar', search: '' });
  expect(urls.some((u) => u.includes('/mail/messages?'))).toBe(false);
  expect(urls.some((u) => u.includes('/auth/me'))).toBe(true);
});

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A store holding the copy of user A's session: a user, an account list. */
function storeOf(userId: string, accounts: unknown, updatedAt = Date.now()): KV {
  const rows = [
    { queryKey: ['accounts.list'], data: accounts, updatedAt, userId },
    { queryKey: ['auth.me'], data: { user: { id: userId } }, updatedAt, userId },
  ];
  return {
    get: async () => undefined,
    getAll: async () => rows as never,
    keys: async () => [],
    put: async () => undefined,
    delete: async () => undefined,
    clear: async () => undefined,
  };
}

const setOnline = (online: boolean) =>
  Object.defineProperty(navigator, 'onLine', { value: online, configurable: true });

test('a stored copy never replaces an answer already in, and one still on its way replaces the copy', async () => {
  const qc = new QueryClient();
  // The answer is in: the stored copy is skipped.
  qc.setQueryData(['accounts.list'], [{ id: 'fresh' }]);
  await hydrate(qc, storeOf('u1', [{ id: 'stale' }]), 'u1');
  expect(qc.getQueryData(['accounts.list'])).toEqual([{ id: 'fresh' }]);
  // The call is out, nothing in yet: the copy fills in, the call is not cancelled, its answer wins.
  const other = new QueryClient();
  const answers = new Map<string, (r: Response) => void>();
  vi.stubGlobal('fetch', (u: string) => new Promise<Response>((r) => answers.set(u, r)));
  localStorage.setItem('plimail-offline-user', 'u1');
  startEarlyQueries(other, { pathname: '/calendar', search: '' });
  await hydrate(other, storeOf('u1', [{ id: 'stale' }]), 'u1');
  expect(other.getQueryData(['accounts.list'])).toEqual([{ id: 'stale' }]);
  expect(other.getQueryState(['accounts.list'])?.fetchStatus).toBe('fetching');
  const accountsUrl = [...answers.keys()].find((u) => u.includes('/accounts')) ?? '';
  answers.get(accountsUrl)?.(json(200, []));
  await vi.waitFor(() => expect(other.getQueryData(['accounts.list'])).toEqual([]));
});

test('the stored user is A and the session is B: nothing of A is shown, B is answered under B', async () => {
  localStorage.setItem('plimail-offline-user', 'A');
  setOnline(true);
  vi.stubGlobal('fetch', async () => json(200, []));
  const qc = new QueryClient();
  startEarlyQueries(qc, { pathname: '/calendar', search: '' });
  // Online the stored copy is not read at all.
  await prepareOffline(qc, storeOf('A', [{ id: 'of-A' }]));
  await vi.waitFor(() => expect(qc.getQueryData(['accounts.list'])).toEqual([]));
  expect(qc.getQueryData(['auth.me'])).not.toEqual({ user: { id: 'A' } });
});

test('an expired session leads to the sign-in page once, however many early calls come back 401', async () => {
  localStorage.setItem('plimail-offline-user', 'u1');
  setOnline(true);
  vi.stubGlobal('fetch', async () => json(401, { error: 'Not authenticated' }));
  const navigate = vi.fn(async () => undefined);
  const router = { state: { location: { pathname: '/mail', href: '/mail' } }, navigate };
  const qc = new QueryClient();
  const off = onAuthEvent(authHandler(router, qc));
  startEarlyQueries(qc, { pathname: '/mail', search: '' });
  await new Promise((r) => setTimeout(r, 100));
  off();
  expect(navigate).toHaveBeenCalledTimes(1);
});

test('a locked session is marked locked once, however many early calls come back 423', async () => {
  localStorage.setItem('plimail-offline-user', 'u1');
  setOnline(true);
  vi.stubGlobal('fetch', async () => json(423, { error: 'locked' }));
  const qc = new QueryClient();
  qc.setQueryData(['auth.me'], { user: { id: 'u1', locked: false } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  const router = { state: { location: { pathname: '/mail', href: '/mail' } }, navigate: vi.fn() };
  const off = onAuthEvent(authHandler(router, qc));
  startEarlyQueries(qc, { pathname: '/mail', search: '' });
  await new Promise((r) => setTimeout(r, 100));
  off();
  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(router.navigate).not.toHaveBeenCalled();
});

test('offline, nothing is asked: the stored copy is what starts the app', async () => {
  localStorage.setItem('plimail-offline-user', 'u1');
  setOnline(false);
  const qc = new QueryClient();
  startEarlyQueries(qc, { pathname: '/mail', search: '' });
  expect(urls).toEqual([]);
  await prepareOffline(qc, storeOf('u1', [{ id: 'stored' }]));
  expect(qc.getQueryData(['accounts.list'])).toEqual([{ id: 'stored' }]);
  setOnline(true);
});

test('offline, a copy older than any session is not opened, and not erased either', async () => {
  localStorage.setItem('plimail-offline-user', 'u1');
  setOnline(false);
  const qc = new QueryClient();
  const kv = storeOf('u1', [{ id: 'stored' }], Date.now() - 8 * 86_400_000);
  const cleared = vi.spyOn(kv, 'clear');
  await prepareOffline(qc, kv);
  expect(qc.getQueryData(['accounts.list'])).toBeUndefined();
  expect(cleared).not.toHaveBeenCalled();
  expect(localStorage.getItem('plimail-offline-user')).toBe('u1');
  setOnline(true);
});
