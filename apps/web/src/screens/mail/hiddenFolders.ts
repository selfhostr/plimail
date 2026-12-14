// Folders the user hid from the left column, kept by the server in the `hiddenFolders` preference as
// `accountId:path` strings. Hiding changes only what the column shows: the folder and its mail stay on the
// server, and a hidden folder is still reachable from "Dossiers masqués" under its account.
// Accounts imported from an older app carry the old shape, `{ [accountId]: path[] }`; it is read as the same keys
// and rewritten in the new shape on the next change.
import { usePatchPreferences, usePreferencesQuery } from '../../settings/prefs.ts';

export function hiddenKey(accountId: string, path: string): string {
  return `${accountId}:${path}`;
}

export function hiddenKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((k): k is string => typeof k === 'string');
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([accountId, paths]) =>
    Array.isArray(paths)
      ? paths.filter((p): p is string => typeof p === 'string').map((p) => hiddenKey(accountId, p))
      : [],
  );
}

export function useHiddenFolders() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const list = hiddenKeys(query.data?.hiddenFolders);
  const hidden = new Set(list);
  return {
    hidden,
    isHidden: (accountId: string, path: string) => hidden.has(hiddenKey(accountId, path)),
    setHidden: (accountId: string, path: string, value: boolean) => {
      const key = hiddenKey(accountId, path);
      const next = value ? [...list.filter((k) => k !== key), key] : list.filter((k) => k !== key);
      patch.mutate({ hiddenFolders: next });
    },
  };
}
