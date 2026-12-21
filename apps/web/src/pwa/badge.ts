// The unread count on the app icon (Badging API). The tab title, with its own count, is `pages/TitleSync.tsx`'s.
// `showAppBadge: false` (Réglages › Notifications) leaves the icon bare; the worker, which sets the count on a
// push, reads that choice from its own copy (`prefs.ts`).
import { useEffect } from 'react';
import { useUnreadCounts } from '../app/api.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { readPrefs, writePrefs } from './prefs.ts';

type BadgeNavigator = {
  setAppBadge?: (n: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

export function applyBadge(total: number, nav: BadgeNavigator): void {
  const set = total > 0 ? nav.setAppBadge?.(total) : nav.clearAppBadge?.();
  // A browser may refuse the badge (not installed, no permission); the tab title still shows the count.
  void set?.catch(() => undefined);
}

export function useUnreadBadge(): void {
  const total = useUnreadCounts().data?.total;
  const shown = usePreferencesQuery().data?.showAppBadge;
  useEffect(() => {
    if (shown === undefined && total === undefined) return;
    const off = shown === false;
    if (off || total !== undefined)
      applyBadge(off ? 0 : (total ?? 0), navigator as unknown as BadgeNavigator);
    if (typeof caches === 'undefined') return;
    void readPrefs()
      .then((p) =>
        !!p.noBadge === off
          ? undefined
          : writePrefs({ hideContent: p.hideContent, ...(off ? { noBadge: true } : {}) }),
      )
      .catch(() => undefined);
  }, [total, shown]);
}
