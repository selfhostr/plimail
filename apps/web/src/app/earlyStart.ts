// What the first screen of the mail list waits for, asked as the page starts instead of once the app is drawn.
// Without this the calls go one after the other: `auth.me` (the app is not mounted before it answers), then the
// preferences and the rest, then the list (which waits for the preferences). Here they all leave together. The
// queries are the screens' own (same keys), so nothing is asked twice.
// Only for a browser that has been signed in: a visitor on the sign-in page costs the server nothing.
import type { QueryClient } from '@tanstack/react-query';
import { isOffline, knownUser } from '../offline/offline.ts';
import { labelsQuery } from '../screens/mail/labels/labels.ts';
import { listOptions } from '../screens/mail/queries.ts';
import { accountsQuery, meQuery, preferencesQuery, unreadCountsQuery } from './api.ts';

/** The unified inbox with nothing searched or filtered: the list the app opens on. */
export function opensOnInbox(pathname: string, search: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path !== '/' && path !== '/mail') return false;
  const params = new URLSearchParams(search);
  return !params.has('q') && !params.has('cat') && !params.has('messageId');
}

export function startEarlyQueries(
  qc: QueryClient,
  where: Pick<Location, 'pathname' | 'search'> = location,
): void {
  // Offline the calls would only fail, after their retries: the stored copy (`prepareOffline`) is what the app shows.
  if (!knownUser() || isOffline()) return;
  void qc.prefetchQuery(meQuery());
  void qc.prefetchQuery(accountsQuery());
  void qc.prefetchQuery(unreadCountsQuery());
  void qc.prefetchQuery(labelsQuery());
  const prefs = qc.fetchQuery(preferencesQuery());
  if (!opensOnInbox(where.pathname, where.search)) {
    void prefs.catch(() => undefined);
    return;
  }
  // The list of the default preferences leaves with the rest: nearly everyone has them, and asking only once they
  // are in puts one more round trip in front of the first rows. Whoever sorts differently, or has turned the
  // conversations off, gets the right list a moment later, as the screen asks for it (one request wasted).
  void qc.prefetchInfiniteQuery(listOptions({ folder: 'INBOX' }, undefined, true));
  void prefs.catch(() => undefined);
}
