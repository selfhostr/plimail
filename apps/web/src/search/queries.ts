// Mail search on `search.messages` (specs/api/mail-read.md#searchmessages). Results are cached under the
// `mail.listMessages` key so that the mail actions' optimistic changes and refetch reach them as they reach
// any other list.
import { ApiError, type CallResult, NetworkError, type RouteById, route } from '@plimail/client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from '../app/api.ts';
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

/** One account's folder when the list shows one, every inbox's account otherwise. */
export function searchParams(q: string, scope: Scope, acc = '') {
  // An account chosen in the filters replaces the screen's scope: all of its folders, not the open one.
  if (acc) return { q, accountId: acc };
  return { q, ...(scope.accountId ? { accountId: scope.accountId, folder: scope.folder } : {}) };
}

export function useSearchResults(q: string, scope: Scope, acc = '') {
  const params = searchParams(q, scope, acc);
  return useInfiniteQuery({
    queryKey: ['mail.listMessages', { search: params }],
    queryFn: async ({ pageParam, signal }): Promise<ListPage> => {
      const res = await api.call(
        route('search.messages'),
        { query: { ...params, limit: String(SEARCH_PAGE), offset: String(pageParam) } },
        { signal },
      );
      return { messages: res.messages.map(asRow), total: pageParam + res.messages.length } as ListPage;
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.messages.length >= SEARCH_PAGE ? pages.reduce((n, p) => n + p.messages.length, 0) : undefined,
    enabled: q.length > 0,
    // A 4xx is an answer; a timeout (503) is retried by hand with the button, not in a loop.
    retry: (count, err) => !(err instanceof ApiError && err.status < 600) && count < 2,
  });
}

/** What to tell the user when a search fails. The 503 is the server giving up on a slow query. */
export function searchErrorText(err: unknown): string {
  const e = t.search.errors;
  if (err instanceof NetworkError) return e.network;
  if (err instanceof ApiError) {
    if (err.status === 503) return e.timeout;
    if (err.status === 429) return e.tooMany;
    if (err.status === 400) return e.tooLong;
  }
  return e.generic;
}
