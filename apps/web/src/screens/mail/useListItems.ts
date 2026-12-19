import { useEffect, useMemo, useState } from 'react';
import type { Row } from './cache.ts';
import { buildItems, type Item } from './items.ts';

/**
 * The items of the list (`buildItems`), which remembers the mails it has drawn: in a long conversation, one marked read
 * or pushed down by newer mail keeps its row instead of folding away under the cursor or the selection.
 */
export function useListItems(
  rows: Row[],
  now: Date,
  expanded: ReadonlySet<string>,
  openId: string | undefined,
): Item[] {
  // `drawn` is filled once the rows are on screen, without a render of its own: the compiler must not reason on it.
  'use no memo';
  const [drawn] = useState(() => new Set<string>());
  const items = useMemo(
    () => buildItems(rows, { now, expanded, openId, drawn }),
    [rows, now, expanded, openId, drawn],
  );
  useEffect(() => {
    for (const it of items) if (it.kind === 'row' && it.group) drawn.add(it.entry.id);
  }, [items, drawn]);
  return items;
}
