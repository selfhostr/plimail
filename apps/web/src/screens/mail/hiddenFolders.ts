// Folders the user hid from the left column, kept by the server in the `hiddenFolders` preference as
// `accountId:path` strings. Hiding changes only what the column shows: the folder and its mail stay on the
// server, and a hidden folder is still reachable from "Dossiers masqués" under its account.
import { usePatchPreferences, usePreferencesQuery } from '../../settings/prefs.ts';

export function hiddenKey(accountId: string, path: string): string {
  return `${accountId}:${path}`;
}

export function useHiddenFolders() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const list = (query.data?.hiddenFolders ?? []).filter((k): k is string => typeof k === 'string');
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
