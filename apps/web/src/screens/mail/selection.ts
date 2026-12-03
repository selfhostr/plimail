// Multi-select in the message list: Ctrl or Cmd click (and x) toggles a message, Shift click adds the
// range from the last toggled one. Pure functions over ids in list order.

export type Selection = { ids: ReadonlySet<string>; anchor: string | undefined };

export const emptySelection: Selection = { ids: new Set(), anchor: undefined };

export function toggle(sel: Selection, id: string): Selection {
  const ids = new Set(sel.ids);
  if (!ids.delete(id)) ids.add(id);
  return { ids, anchor: id };
}

/** Adds every message from the anchor to `id`, both included. Without an anchor, toggles `id`. */
export function extend(sel: Selection, order: readonly string[], id: string): Selection {
  const from = sel.anchor ? order.indexOf(sel.anchor) : -1;
  const to = order.indexOf(id);
  if (from < 0 || to < 0) return toggle(sel, id);
  const [lo, hi] = from < to ? [from, to] : [to, from];
  const ids = new Set(sel.ids);
  for (const x of order.slice(lo, hi + 1)) ids.add(x);
  return { ids, anchor: id };
}

/** Keeps only the ids still listed: archived or moved messages leave the selection with the list. */
export function prune(sel: Selection, order: readonly string[]): Selection {
  if (sel.ids.size === 0) return sel;
  const listed = new Set(order);
  const ids = new Set([...sel.ids].filter((id) => listed.has(id)));
  if (ids.size === sel.ids.size) return sel;
  return { ids, anchor: sel.anchor && listed.has(sel.anchor) ? sel.anchor : undefined };
}
