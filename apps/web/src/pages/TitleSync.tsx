import { useQuery } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useUnreadCounts } from '../app/api.ts';
import { foldersQuery } from '../screens/mail/queries.ts';
import { folderLabel } from '../shell/folders.ts';
import { t } from '../strings.ts';
import { p } from './strings.ts';
import { pageOf, titleOf } from './titles.ts';

const KNOWN = new Set(['', 'mail', 'calendar', 'contacts', 'tasks', 'settings', 'help', 'about']);

/** Keeps `document.title` in step with the screen and, in the mail, with the unread count of the list. */
export function TitleSync() {
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const [, first, account, ...rest] = pathname.split('/');
  const folderPath = rest.length ? decodeURIComponent(rest.join('/')) : undefined;
  const counts = useUnreadCounts().data;
  const scoped = first === 'mail' && account !== undefined && folderPath !== undefined;
  const folders = useQuery({ ...foldersQuery(account ?? ''), enabled: scoped });
  let title: string;
  if (!KNOWN.has(first ?? '')) title = titleOf(p.titles.notFound);
  else if (first === 'mail' || first === '' || first === undefined) {
    if (scoped) {
      const f = folders.data?.find((x) => x.path === folderPath);
      // a count the server has not confirmed lately is not put in the title as a fact
      title = titleOf(f ? folderLabel(f) : t.mail, f && !f.counts_stale ? (f.unread_count ?? 0) : 0);
    } else {
      title = titleOf(t.folders.inbox, counts?.complete ? counts.total : 0);
    }
  } else title = titleOf(pageOf(pathname) ?? t.mail);
  useEffect(() => {
    document.title = title;
  }, [title]);
  return null;
}
