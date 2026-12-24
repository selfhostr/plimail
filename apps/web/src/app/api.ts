// The API client of the app and the queries of the shell. Query keys start with the contract route id.
import {
  ApiError,
  type CallResult,
  type Client,
  createClient,
  isServerBusy,
  LockedError,
  type RouteById,
  route,
  SessionExpiredError,
} from '@plimail/client';
import { type Query, QueryCache, QueryClient, useQuery } from '@tanstack/react-query';
import { reportCallError } from '../screens/auth/session.ts';
import { pushedStale } from './push.ts';

const client = createClient({
  // Read at each call: laterServer.test.tsx runs the screens as the shipped app does.
  get onResponseMismatch() {
    return import.meta.env.PROD ? ('report' as const) : ('throw' as const);
  },
  onMismatch: (err) => console.error(err.message, err.issues),
});

/** Every call of the app: a 401 or a 423 from any of them moves the app to sign-in or to the lock screen. */
export const api: Client = {
  call: ((r, ...args) =>
    client.call(r, ...args).catch((err: unknown) => {
      reportCallError(r, err);
      throw err;
    })) as Client['call'],
};

/**
 * A conversation, or the chat itself, that answers « not found » is no longer the user's: what was kept of it goes
 * (a refetch that fails keeps its data). For a tab that missed the event saying so.
 */
function forgetLostChat(err: unknown, query: Query<unknown, unknown>) {
  if (query.state.data === undefined || !String(query.queryKey[0]).startsWith('chat.')) return;
  if (err instanceof ApiError && err.status === 404) query.setState({ ...query.state, data: undefined });
}

/**
 * The `retry` of a query: `times` more, except when the answer is final: the screen's own rule (`isAnswer`), or a busy
 * server, which the client already asked three times (packages/client). Every screen with a rule of its own takes it
 * from here: one that forgets the busy server asks nine times.
 */
export const retryReads =
  (isAnswer: (err: unknown) => boolean = () => false, times = 2) =>
  (count: number, err: unknown): boolean =>
    count < times && !isServerBusy(err) && !isAnswer(err);

export function createQueryClient() {
  return new QueryClient({
    queryCache: new QueryCache({ onError: forgetLostChat }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // A dead or locked session does not come back by retrying.
        retry: retryReads((err) => err instanceof SessionExpiredError || err instanceof LockedError),
      },
    },
  });
}

export type Me = CallResult<RouteById<'auth.me'>>['user'];
export type Account = CallResult<RouteById<'accounts.list'>>[number];
export type Folder = CallResult<RouteById<'mail.listFolders'>>[number];
export type Calendar = CallResult<RouteById<'calendar.listCalendars'>>[number];
export type Occurrence = CallResult<RouteById<'calendar.listEvents'>>['events'][number];

// The options of the queries the first screen waits for are functions, so that `earlyStart.ts` can ask for them
// before the app is drawn, under the very keys the screens read.
export const meQuery = () => ({
  queryKey: ['auth.me'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.call(route('auth.me'), {}, { signal }),
  // The lock and second factor settings that change it invalidate it.
  staleTime: 5 * 60_000,
});

export const accountsQuery = () => ({
  queryKey: ['accounts.list'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.call(route('accounts.list'), {}, { signal }),
  staleTime: pushedStale,
});

export const unreadCountsQuery = () => ({
  queryKey: ['mail.unreadCounts'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.call(route('mail.unreadCounts'), {}, { signal }),
  staleTime: pushedStale,
});

export const preferencesQuery = () => ({
  queryKey: ['auth.getPreferences'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.call(route('auth.getPreferences'), {}, { signal }),
  // Every write of a preference refetches it: the same key is read from three places, with one stale time.
  staleTime: 5 * 60_000,
});

export function useMe() {
  return useQuery(meQuery());
}

export function useAccounts() {
  return useQuery(accountsQuery());
}

export function useUnreadCounts() {
  return useQuery(unreadCountsQuery());
}

export function useFolders(accountId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['mail.listFolders', { id: accountId }],
    queryFn: ({ signal }) => api.call(route('mail.listFolders'), { params: { id: accountId } }, { signal }),
    staleTime: pushedStale,
    enabled,
  });
}

export function useCalendars() {
  return useQuery({
    queryKey: ['calendar.listCalendars'],
    queryFn: ({ signal }) => api.call(route('calendar.listCalendars'), {}, { signal }),
  });
}

/** Events from `from` for `days` days. The range is rounded to the hour so the key stays stable. */
export function useUpcomingEvents(from: Date, days: number) {
  const start = new Date(from);
  start.setMinutes(0, 0, 0);
  const end = new Date(start.getTime() + days * 86_400_000);
  const query = {
    from: start.toISOString(),
    to: end.toISOString(),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  return useQuery({
    queryKey: ['calendar.listEvents', query],
    queryFn: ({ signal }) => api.call(route('calendar.listEvents'), { query }, { signal }),
  });
}
