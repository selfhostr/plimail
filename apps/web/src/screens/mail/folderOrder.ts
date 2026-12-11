// The order the user gave the folders of each account, by dragging a folder above or below another one or with
// "Monter" / "Descendre": kept in the `folderOrder` preference as `{ [accountId]: path[] }`, the shape MailFlow
// stored. It only changes what the left column shows: no folder is renamed or moved on the server.
import { usePatchPreferences, usePreferencesQuery } from '../../settings/prefs.ts';

export type FolderOrders = Record<string, string[]>;

/** The stored preference, with anything that is not a list of paths left out. */
export function folderOrders(value: unknown): FolderOrders {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: FolderOrders = {};
  for (const [accountId, paths] of Object.entries(value)) {
    if (!Array.isArray(paths)) continue;
    out[accountId] = [...new Set(paths.filter((p): p is string => typeof p === 'string' && p !== ''))];
  }
  return out;
}

/**
 * The account's order once `path` is at index `to` among `siblings` (the rows sharing its parent, in the order
 * shown). The whole group is written, so it keeps that order whatever the default would be; null when nothing
 * changes.
 */
export function placeFolder(
  order: readonly string[],
  siblings: readonly string[],
  path: string,
  to: number,
): string[] | null {
  const from = siblings.indexOf(path);
  if (from < 0 || to < 0 || to >= siblings.length || to === from) return null;
  const next = siblings.filter((p) => p !== path);
  next.splice(to, 0, path);
  const group = new Set(siblings);
  return [...order.filter((p) => !group.has(p)), ...next];
}

/** The index a folder dropped into the gap `slot` (0 before the first sibling) ends up at. */
export function slotIndex(siblings: readonly string[], path: string, slot: number): number {
  const from = siblings.indexOf(path);
  return from >= 0 && from < slot ? slot - 1 : slot;
}

export function useFolderOrder() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const all = folderOrders(query.data?.folderOrder);
  return {
    of: (accountId: string): string[] => all[accountId] ?? [],
    /**
     * Puts `path` at index `to` among `siblings`. `known` are the account's folders: paths that no longer exist
     * (renamed, deleted elsewhere) are dropped on the way. False when nothing changed.
     */
    place: (accountId: string, siblings: string[], path: string, to: number, known: string[]): boolean => {
      const next = placeFolder(all[accountId] ?? [], siblings, path, to);
      if (!next) return false;
      const exists = new Set(known);
      patch.mutate({ folderOrder: { ...all, [accountId]: next.filter((p) => exists.has(p)) } });
      return true;
    },
  };
}
