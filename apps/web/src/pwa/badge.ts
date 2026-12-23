// The number on the app icon (Badging API): unread INBOX mail plus unread chat messages. The tab title, with its own count, is `pages/TitleSync.tsx`'s.
// `showAppBadge: false` (Réglages › Notifications) leaves the icon bare; the worker, which sets the count on a
// push, reads that choice from its own copy (`prefs.ts`).

import { ApiError } from '@plimail/client';
import { useEffect } from 'react';
import { useUnreadCounts } from '../app/api.ts';
import { useChatMe } from '../screens/chat/me.ts';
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

/** One part of the sum: a count, `none` when it is known to be nothing (no organisation: no chat), or still unknown. */
export type Part = number | 'none' | 'unknown';

/**
 * The number for the icon. A part that is unknown (loading, or failed) does not blank the other, but while one
 * is still loading the icon is left as the last push set it: the number is set once every part has answered.
 * `undefined`: leave the icon alone.
 */
export function badgeTotal(
  mail: Part,
  chat: Part,
  settled: { mail: boolean; chat: boolean },
): number | undefined {
  const known = (p: Part) => (typeof p === 'number' ? p : p === 'none' ? 0 : undefined);
  const m = known(mail);
  const c = known(chat);
  if (m !== undefined && c !== undefined) return m + c;
  // A part that failed for good is left out; one still on its way is waited for.
  if (m !== undefined && settled.chat) return m;
  if (c !== undefined && settled.mail) return c;
  return undefined;
}

/** What the open app puts on the icon: nothing at all when the user turned the badge off. */
export const iconTotal = (off: boolean, total: number): number => (off ? 0 : total);

export function useUnreadBadge(): void {
  const mailQuery = useUnreadCounts();
  const chatQuery = useChatMe();
  const mail: Part = mailQuery.data ? mailQuery.data.total : 'unknown';
  // chat.me answers 404 to a server without the chat, and says no organisation with `org: null`: no chat messages.
  const chat: Part = chatQuery.data
    ? chatQuery.data.org
      ? chatQuery.data.unreadTotal
      : 'none'
    : chatQuery.error instanceof ApiError && chatQuery.error.status === 404
      ? 'none'
      : 'unknown';
  const total = badgeTotal(mail, chat, { mail: mailQuery.isError, chat: chatQuery.isError });
  const shown = usePreferencesQuery().data?.showAppBadge;
  useEffect(() => {
    if (shown === undefined && total === undefined) return;
    const off = shown === false;
    if (off || total !== undefined)
      applyBadge(iconTotal(off, total ?? 0), navigator as unknown as BadgeNavigator);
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
