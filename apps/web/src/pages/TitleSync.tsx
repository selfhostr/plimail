import { useQuery } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useUnreadCounts } from '../app/api.ts';
import { useChatUnread } from '../screens/chat/me.ts';
import { tcs } from '../screens/chat/shellStrings.ts';
import { foldersQuery } from '../screens/mail/queries.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { folderLabel } from '../shell/folders.ts';
import { t } from '../strings.ts';
import { p } from './strings.ts';
import { pageOf, titleOf } from './titles.ts';

// Every screen the router has; a path outside it is the 404 page.
const KNOWN = new Set([
  '',
  'mail',
  'calendar',
  'contacts',
  'settings',
  'help',
  'about',
  'chat',
  'admin',
  'compose',
  'status',
]);

/** Keeps `document.title` in step with the screen and, in the mail, with the unread count of the list. */
export function TitleSync() {
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const [, first, account, ...rest] = pathname.split('/');
  const folderPath = rest.length ? decodeURIComponent(rest.join('/')) : undefined;
  const counts = useUnreadCounts().data;
  const chatUnread = useChatUnread();
  /** « Pastille de l'onglet » (Réglages › Notifications). */
  const shown = usePreferencesQuery().data?.showFaviconBadge !== false;
  const scoped = first === 'mail' && account !== undefined && folderPath !== undefined;
  const folders = useQuery({ ...foldersQuery(account ?? ''), enabled: scoped });
  let title: string;
  if (!KNOWN.has(first ?? '')) title = titleOf(p.titles.notFound);
  else if (pathname === '/mail/promotions') title = titleOf(t.promotions.nav);
  else if (pathname === '/mail/newsletters') title = titleOf(t.newsletters.nav);
  else if (first === 'mail' || first === '' || first === undefined) {
    if (scoped) {
      const f = folders.data?.find((x) => x.path === folderPath);
      // a count the server has not confirmed lately is not put in the title as a fact
      title = titleOf(f ? folderLabel(f) : t.mail, shown && f && !f.counts_stale ? (f.unread_count ?? 0) : 0);
    } else {
      title = titleOf(t.folders.inbox, shown && counts?.complete ? counts.total : 0);
    }
  } else if (first === 'chat') title = titleOf(tcs.app, shown ? chatUnread : 0);
  else if (first === 'admin') title = titleOf(t.admin.title);
  else title = titleOf(pageOf(pathname) ?? t.mail);
  useEffect(() => {
    document.title = title;
  }, [title]);
  return null;
}
