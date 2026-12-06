// Folders the user starred, kept in the `favoriteFolders` preference as `accountId:path` strings, in the order
// they are shown under "Toutes les boîtes". MailFlow's `{ [accountId]: path[] }` shape reads as the same keys.
import { usePatchPreferences, usePreferencesQuery } from '../../settings/prefs.ts';
import { hiddenKey, hiddenKeys } from './hiddenFolders.ts';

export function splitKey(key: string): { accountId: string; path: string } | null {
  const i = key.indexOf(':');
  return i > 0 ? { accountId: key.slice(0, i), path: key.slice(i + 1) } : null;
}

/** `list` with the item at `from` moved to index `to`. */
export function moveKey(list: string[], from: number, to: number): string[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  const [k] = next.splice(from, 1);
  if (k !== undefined) next.splice(to, 0, k);
  return next;
}

export function useFavoriteFolders() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const list = hiddenKeys(query.data?.favoriteFolders);
  const save = (next: string[]) => patch.mutate({ favoriteFolders: next });
  return {
    list,
    isFavorite: (accountId: string, path: string) => list.includes(hiddenKey(accountId, path)),
    setFavorite: (accountId: string, path: string, value: boolean) => {
      const key = hiddenKey(accountId, path);
      save(value ? [...list.filter((k) => k !== key), key] : list.filter((k) => k !== key));
    },
    move: (key: string, to: number) => save(moveKey(list, list.indexOf(key), to)),
  };
}
