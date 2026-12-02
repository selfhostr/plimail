// The unread count on the app icon (Badging API) and in the tab title.
import { useEffect } from 'react';
import { useUnreadCounts } from '../app/api.ts';
import { p } from './strings.ts';

type BadgeNavigator = {
  setAppBadge?: (n: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

export function applyBadge(total: number, nav: BadgeNavigator, doc: { title: string }): void {
  doc.title = p.title(total);
  const set = total > 0 ? nav.setAppBadge?.(total) : nav.clearAppBadge?.();
  // A browser may refuse the badge (not installed, no permission); the title still shows the count.
  void set?.catch(() => undefined);
}

export function useUnreadBadge(): void {
  const total = useUnreadCounts().data?.total;
  useEffect(() => {
    if (total === undefined) return;
    applyBadge(total, navigator as unknown as BadgeNavigator, document);
  }, [total]);
}
