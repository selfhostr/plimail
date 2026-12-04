// The API client of the app and the queries of the shell. Query keys start with the contract route id.
import {
  type CallResult,
  type Client,
  createClient,
  LockedError,
  type RouteById,
  route,
  SessionExpiredError,
} from '@plimail/client';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { reportCallError } from '../screens/auth/session.ts';
import { withActiveUser } from './activeUser.ts';
import { pushedStale } from './push.ts';

const client = createClient({
  // Says which user this page shows (multi-session, activeUser.ts).
  fetch: withActiveUser((...a: Parameters<typeof fetch>) => fetch(...a)),
  onResponseMismatch: import.meta.env.PROD ? 'report' : 'throw',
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

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // A dead or locked session does not come back by retrying.
        retry: (count, err) =>
          !(err instanceof SessionExpiredError || err instanceof LockedError) && count < 2,
      },
    },
  });
}

export type Me = CallResult<RouteById<'auth.me'>>['user'];
export type Account = CallResult<RouteById<'accounts.list'>>[number];
export type Folder = CallResult<RouteById<'mail.listFolders'>>[number];
export type Calendar = CallResult<RouteById<'calendar.listCalendars'>>[number];
export type Occurrence = CallResult<RouteById<'calendar.listEvents'>>['events'][number];

export function useMe() {
  return useQuery({
    queryKey: ['auth.me'],
    queryFn: ({ signal }) => api.call(route('auth.me'), {}, { signal }),
    // The lock and second factor settings that change it invalidate it.
    staleTime: 5 * 60_000,
  });
}

export function useAccounts() {
  return useQuery({
    queryKey: ['accounts.list'],
    queryFn: ({ signal }) => api.call(route('accounts.list'), {}, { signal }),
    staleTime: pushedStale,
  });
}

export function useUnreadCounts() {
  return useQuery({
    queryKey: ['mail.unreadCounts'],
    queryFn: ({ signal }) => api.call(route('mail.unreadCounts'), {}, { signal }),
    staleTime: pushedStale,
  });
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
