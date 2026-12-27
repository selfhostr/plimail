// The order of a folder's list (`sort`, `dir`, `starredFirst` of `mail.listMessages`), chosen per folder and
// kept with the preferences (`listSort`), so that it follows the user from one browser to the other. The
// server sorts: the key is `<accountId or all>:<folder>`, as the old app wrote it.
export type SortField = 'date' | 'from' | 'subject';
export type ListOrder = { sort: SortField; dir: 'asc' | 'desc'; starredFirst: boolean };
export type ListSortMap = Record<string, ListOrder>;

export const defaultOrder: ListOrder = { sort: 'date', dir: 'desc', starredFirst: false };

export const sortFields: readonly SortField[] = ['date', 'from', 'subject'];

export function isDefaultOrder(order: ListOrder): boolean {
  return order.sort === 'date' && order.dir === 'desc' && !order.starredFirst;
}

/** `all:INBOX` for the unified inbox, `<accountId>:<path>` for a folder. */
export function sortKey(scope: { accountId?: string; folder: string }): string {
  const unified = scope.folder === 'Promotions' ? 'Promotions' : 'INBOX';
  return `${scope.accountId || 'all'}:${scope.accountId ? scope.folder : unified}`;
}

/** Whether the list can be sorted: the Snoozed view keeps its own order, and so does a search. */
export function sortable(scope: { snoozed?: boolean; label?: string }, searching: boolean): boolean {
  // A label's list spans every folder: « Tout marquer comme lu » there would name the inboxes instead.
  return !scope.snoozed && !scope.label && !searching;
}

export function orderOf(
  map: Partial<ListSortMap> | undefined,
  scope: { accountId?: string; folder: string },
): ListOrder {
  const entry = map?.[sortKey(scope)];
  if (!entry || !sortFields.includes(entry.sort)) return defaultOrder;
  return {
    sort: entry.sort,
    dir: entry.dir === 'asc' ? 'asc' : 'desc',
    starredFirst: entry.starredFirst === true,
  };
}

/** A new field starts at its natural direction (newest first, A to Z); the one already on keeps its own. */
export function pickField(order: ListOrder, sort: SortField): ListOrder {
  return order.sort === sort ? order : { ...order, sort, dir: sort === 'date' ? 'desc' : 'asc' };
}

/** The query parameters of the order: the default sends nothing, which is the order the list always had. */
export function orderQuery(order: ListOrder): {
  sort?: SortField;
  dir?: 'asc' | 'desc';
  starredFirst?: string;
} {
  return {
    ...(order.sort !== 'date' || order.dir !== 'desc' ? { sort: order.sort, dir: order.dir } : {}),
    ...(order.starredFirst ? { starredFirst: 'true' } : {}),
  };
}

/** The map to save once `order` is chosen for `key`: the default order is not kept, the entry goes. */
export function withOrder(map: Partial<ListSortMap> | undefined, key: string, order: ListOrder): ListSortMap {
  const next: ListSortMap = {};
  for (const [k, v] of Object.entries(map ?? {})) if (v && k !== key) next[k] = v;
  if (!isDefaultOrder(order)) next[key] = order;
  return next;
}
