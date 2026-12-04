import { useEffect, useState } from 'react';
import { FAST_MS, prefersReducedMotion } from './reduced.ts';

/** More removals than this at once are a new list (another folder, a new search), not a mail leaving. */
const MAX_FOLDING = 4;

type Keyed = { key: string; kind: string };

/**
 * `next` with the rows that just left still in place, in `folding`: the caller draws those folding away
 * and they drop out for good once `FAST_MS` has passed. `prev` is the list as last drawn, ghosts included.
 * Pure, so that it can be tested.
 */
export function withLeaving<T extends Keyed>(
  prev: readonly T[],
  next: readonly T[],
  folding: ReadonlySet<string>,
): { items: T[]; folding: Set<string> } {
  const now = new Set<string>();
  for (const it of next) now.add(it.key);
  const left: T[] = [];
  for (const it of prev) {
    if (now.has(it.key)) continue;
    if (it.kind === 'row' || it.kind === 'child') left.push(it);
  }
  const fresh = left.filter((it) => !folding.has(it.key));
  if (fresh.length > MAX_FOLDING || (left.length === 0 && folding.size === 0)) {
    return { items: next as T[], folding: new Set() };
  }
  const ghosts = new Set(left.map((it) => it.key));
  // Each ghost goes back right after the item that preceded it, which is still there (or was a ghost put back).
  const out: T[] = [...next];
  const at = new Map<string, number>();
  out.forEach((it, i) => {
    at.set(it.key, i);
  });
  let before: string | null = null;
  for (const it of prev) {
    if (ghosts.has(it.key)) {
      const index = before === null ? 0 : (at.get(before) ?? -1) + 1;
      out.splice(index, 0, it);
      out.forEach((o, i) => {
        at.set(o.key, i);
      });
    }
    before = it.key;
  }
  return { items: out, folding: ghosts };
}

/** The list the virtualizer draws, with the rows that just left folding away for a moment. */
export function useLeaving<T extends Keyed>(items: T[]): { items: T[]; folding: ReadonlySet<string> } {
  const [state, setState] = useState<{ source: T[]; items: T[]; folding: ReadonlySet<string> }>({
    source: items,
    items,
    folding: new Set(),
  });
  if (state.source !== items) {
    if (prefersReducedMotion()) setState({ source: items, items, folding: new Set() });
    else {
      const next = withLeaving(state.items, items, state.folding);
      setState({ source: items, items: next.items, folding: next.folding });
    }
  }
  const { folding } = state;
  useEffect(() => {
    if (folding.size === 0) return;
    const timer = setTimeout(
      () =>
        setState((s) => ({
          source: s.source,
          items: s.items.filter((it) => !s.folding.has(it.key)),
          folding: new Set(),
        })),
      FAST_MS + 20,
    );
    return () => clearTimeout(timer);
  }, [folding]);
  return { items: state.items, folding };
}
