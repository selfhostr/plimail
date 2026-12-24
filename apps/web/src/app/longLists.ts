// A list read page by page is read again whole after an event: every page loaded, one request after the other. A
// reader who scrolled far and came back to the top (to the end, in the chat) only needs what is there: the screen that
// holds such a list says so here, and what is far from the view is let go just before the list is asked for again.
// Scrolling loads it back, as the first time.
import type { InfiniteData, Query, QueryClient, QueryKey } from '@tanstack/react-query';

export type LongList = {
  queryKey: QueryKey;
  /** The pages that stay: those around the view, the first ones of the list. */
  pages: number;
  /** Nothing the reader sees, picked or opened is in the pages that go. Asked just before. */
  atStart: (pages: number) => boolean;
};

const lists = new Set<LongList>();

/** Until the returned function is called. */
export function registerLongList(list: LongList): () => void {
  lists.add(list);
  return () => {
    lists.delete(list);
  };
}

/** Called when the queries `asked` accepts are about to be read again. */
export function shortenLists(qc: QueryClient, asked: (query: Query) => boolean): void {
  // Without a network nothing comes back.
  if (navigator.onLine === false) return;
  for (const { queryKey, pages, atStart } of lists) {
    const query = qc.getQueryCache().find({ queryKey, exact: true });
    const data = query?.state.data as InfiniteData<unknown> | undefined;
    if (!query || !Array.isArray(data?.pages) || data.pages.length <= pages) continue;
    if (!asked(query) || !atStart(pages)) continue;
    qc.setQueryData(
      queryKey,
      { pages: data.pages.slice(0, pages), pageParams: data.pageParams.slice(0, pages) },
      { updatedAt: query.state.dataUpdatedAt },
    );
  }
}
