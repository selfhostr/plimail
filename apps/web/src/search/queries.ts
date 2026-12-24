// Mail search on `search.messages` (specs/api/mail-read.md#searchmessages). Results are cached under the
// `mail.listMessages` key so that the mail actions' optimistic changes and refetch reach them as they reach
// any other list.
import {
  ApiError,
  type CallResult,
  isServerBusy,
  NetworkError,
  type RouteById,
  route,
} from '@plimail/client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, retryReads } from '../app/api.ts';
import type { ListPage, Row } from '../screens/mail/cache.ts';
import type { Scope } from '../screens/mail/queries.ts';
import { t } from '../strings.ts';

export const SEARCH_PAGE = 50;

/** The server refuses a query over this many characters (400). */
export const MAX_QUERY = 500;

type SearchResult = CallResult<RouteById<'search.messages'>>['messages'][number];

/** A search hit shown as a plain list row: the list-only fields a search does not carry are empty. */
export function asRow(r: SearchResult): Row {
  const { thread_id: _thread, ...rest } = r;
  return {
    ...rest,
    category: null,
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    is_bulk: null,
    reaction_emoji: null,
    has_contact_photo: false,
  };
}

// not randomUUID: a server reached over plain HTTP has none
const TAB = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
  b.toString(16).padStart(2, '0'),
).join('');

/** This tab and the place in it: a new search from there ends the one before on the server, never another tab's. */
export const searchWindow = (place: 'list' | 'palette') => `${TAB}:${place}`;

/** `?acc=` value for "all the mailboxes": no account is sent, the server searches every one of the user's. */
export const ALL_ACCOUNTS = 'all';

/**
 * A search is not limited to the open folder: it covers every folder of the open account (`accountId` alone), or
 * every account from the unified view. The filters narrow it (`in:<folder>` in the text, or an account in `acc`).
 * The server leaves Trash out unless a folder is named, so a search started in Trash keeps its folder.
 */
export function searchParams(q: string, scope: Scope, acc = '', inTrash = false) {
  if (acc === ALL_ACCOUNTS) return { q };
  if (acc) return { q, accountId: acc };
  if (!scope.accountId) return { q };
  return { q, accountId: scope.accountId, ...(inTrash ? { folder: scope.folder } : {}) };
}

export function useSearchResults(q: string, scope: Scope, acc = '', inTrash = false) {
  const params = searchParams(q, scope, acc, inTrash);
  return useInfiniteQuery({
    queryKey: ['mail.listMessages', { search: params }],
    queryFn: async ({ pageParam, signal }): Promise<ListPage> => {
      const res = await api.call(
        route('search.messages'),
        {
          query: {
            ...params,
            limit: String(SEARCH_PAGE),
            offset: String(pageParam),
            window: searchWindow('list'),
          },
        },
        { signal },
      );
      return { messages: res.messages.map(asRow), total: pageParam + res.messages.length } as ListPage;
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.messages.length >= SEARCH_PAGE ? pages.reduce((n, p) => n + p.messages.length, 0) : undefined,
    enabled: q.length > 0,
    // A 4xx is an answer; a timeout (503) is retried by hand with the button, not in a loop.
    retry: retryReads((err) => err instanceof ApiError),
  });
}

/**
 * Whether any mail has a category other than the default `primary`. The source is the server's per-category totals
 * of the INBOX (`mail.categoryCounts`, categories are only given to inbox mail), for the account the screen shows or
 * every account in the unified view: the exact answer, whatever page of the list is loaded, and still right when a
 * folder is open where no category shows. `primary` alone (or an empty answer) means there is nothing to filter by.
 */
export function useCategoriesInUse(accountId: string): boolean {
  const res = useQuery({
    queryKey: ['mail.categoryCounts', { accountId }],
    queryFn: ({ signal }) =>
      api.call(route('mail.categoryCounts'), { query: accountId ? { accountId } : {} }, { signal }),
    staleTime: 30_000,
    retry: false,
  });
  const totals = res.data?.totals ?? res.data?.counts ?? {};
  return Object.entries(totals).some(([category, n]) => category !== 'primary' && n > 0);
}

/** What to tell the user when a search fails. A 503 is the server giving up on a slow query, or too busy to try. */
export function searchErrorText(err: unknown): string {
  const e = t.search.errors;
  if (err instanceof NetworkError) return e.network;
  if (err instanceof ApiError) {
    if (isServerBusy(err)) return e.busy;
    if (err.status === 503) return e.timeout;
    if (err.status === 429) return e.tooMany;
    if (err.status === 400) return e.tooLong;
  }
  return e.generic;
}
