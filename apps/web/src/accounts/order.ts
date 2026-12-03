// The order of the accounts in the left column: the server's `sort_order`, the name when it ties or is unset.
import type { Account } from '../app/api.ts';

export function sortAccounts<A extends Pick<Account, 'sort_order' | 'name'>>(list: readonly A[]): A[] {
  return [...list].sort(
    (a, b) =>
      (a.sort_order ?? Number.MAX_SAFE_INTEGER) - (b.sort_order ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name),
  );
}

/** `ids` with the one at `from` moved to `to`. Out-of-range indexes give the same list back. */
export function moveId(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids];
  const item = next[from];
  if (item === undefined || to < 0 || to >= next.length || from === to) return next;
  next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** Applies the new order to cached accounts: each gets its position as `sort_order`. */
export function withOrder<A extends { id: string; sort_order: number | null }>(
  list: readonly A[],
  ids: readonly string[],
): A[] {
  return list.map((a) => ({ ...a, sort_order: ids.indexOf(a.id) }));
}
