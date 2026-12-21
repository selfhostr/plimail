// The notification preferences the service worker reads. A worker cannot read localStorage, so they live in
// Cache Storage under a name the shell cleanup never touches.
import { useCallback, useEffect, useState } from 'react';

// Copies of the names in `swCore.ts`: the worker is built on its own and must share no module with the page.
// `prefs.test.ts` fails when they differ.
export const PREFS_CACHE = 'plimail-prefs';
export const PREFS_KEY = '/__prefs.json';
/** `noBadge`: the app icon shows no unread count (the account preference `showAppBadge: false`, mirrored here). */
export type NotifyPrefs = { hideContent: boolean; noBadge?: boolean };
export const defaultPrefs: NotifyPrefs = { hideContent: false };

function parsePrefs(text: string | null): NotifyPrefs {
  try {
    const data = (text === null ? {} : JSON.parse(text)) as { hideContent?: unknown; noBadge?: unknown };
    return { hideContent: data.hideContent === true, ...(data.noBadge === true ? { noBadge: true } : {}) };
  } catch {
    return defaultPrefs;
  }
}

export async function readPrefs(): Promise<NotifyPrefs> {
  if (typeof caches === 'undefined') return defaultPrefs;
  try {
    const hit = await (await caches.open(PREFS_CACHE)).match(PREFS_KEY);
    return parsePrefs(hit ? await hit.text() : null);
  } catch {
    return defaultPrefs;
  }
}

export async function writePrefs(prefs: NotifyPrefs): Promise<void> {
  const cache = await caches.open(PREFS_CACHE);
  await cache.put(
    PREFS_KEY,
    new Response(JSON.stringify(prefs), { headers: { 'content-type': 'application/json' } }),
  );
}

export function useNotifyPrefs() {
  const [prefs, setPrefs] = useState<NotifyPrefs>(defaultPrefs);
  const [error, setError] = useState(false);
  useEffect(() => {
    void readPrefs().then(setPrefs);
  }, []);
  const update = useCallback(async (patch: Partial<NotifyPrefs>) => {
    const next = { ...(await readPrefs()), ...patch };
    setPrefs(next);
    try {
      await writePrefs(next);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);
  return { prefs, update, error };
}
