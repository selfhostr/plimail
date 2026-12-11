// Folders the user starred, kept in the `favoriteFolders` preference as `accountId:path` strings, in the order
// they are shown under "Toutes les boîtes". MailFlow's `{ [accountId]: path[] }` shape reads as the same keys.
import { usePatchPreferences, usePreferencesQuery } from '../../settings/prefs.ts';
import { hiddenKey, hiddenKeys } from './hiddenFolders.ts';

export function splitKey(key: string): { accountId: string; path: string } | null {
  const i = key.indexOf(':');
  return i > 0 ? { accountId: key.slice(0, i), path: key.slice(i + 1) } : null;
}

/**
 * `list` with `key` taken out and put back just before `before` (at the end when `before` is null or not in the
 * list). `key` need not be in the list yet: that is how a folder dropped on a place in "Favoris" is added there.
 * The same array when nothing changes.
 */
export function placeKey(list: string[], key: string, before: string | null): string[] {
  if (key === before) return list;
  const next = list.filter((k) => k !== key);
  const at = before === null ? -1 : next.indexOf(before);
  next.splice(at < 0 ? next.length : at, 0, key);
  return next.join('\n') === list.join('\n') ? list : next;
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
    /** Puts `key` before `before` (null: last), adding it when it is not a favorite yet. */
    place: (key: string, before: string | null) => {
      const next = placeKey(list, key, before);
      if (next !== list) save(next);
    },
  };
}
