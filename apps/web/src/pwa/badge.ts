// The unread count on the app icon (Badging API). The tab title, with its own count, is `pages/TitleSync.tsx`'s.
import { useEffect } from 'react';
import { useUnreadCounts } from '../app/api.ts';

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
  useEffect(() => {
    if (total === undefined) return;
    applyBadge(total, navigator as unknown as BadgeNavigator);
  }, [total]);
}
