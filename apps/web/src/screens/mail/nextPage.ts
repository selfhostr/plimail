// The next page of a list, asked once. The list asks for it as soon as its end comes near, at every draw that changes
// something: before the first request shows in the state, a second draw asked again, and the second request cancelled
// the first, which the server had answered for nothing.
import { useCallback, useRef, useState } from 'react';

/**
 * Asks for the next page of the list `id` unless that is already asked and has not ended. However it ends (come, failed,
 * given up for a refetch of the list), the function changes: whoever watches the end of the list looks again.
 */
export function useNextPage(fetchNextPage: () => Promise<unknown>, id: string): () => void {
  const asking = useRef<string | null>(null);
  const [ended, setEnded] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new function each time a request ends, see above
  return useCallback(() => {
    if (asking.current === id) return;
    asking.current = id;
    void fetchNextPage()
      .catch(() => undefined)
      .then(() => {
        if (asking.current === id) asking.current = null;
        setEnded((n) => n + 1);
      });
  }, [fetchNextPage, id, ended]);
}
