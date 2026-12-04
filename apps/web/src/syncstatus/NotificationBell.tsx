// The bell beside the profile and its list: account errors, scheduled sends that failed, rules and AI
// quota from the server, a new version. Marking read and clearing apply to every item shown.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button as AriaButton, Dialog, DialogTrigger, Heading, Link, Popover } from 'react-aria-components';
import { api, useAccounts, useMe, useUnreadCounts } from '../app/api.ts';
import { pushedStale, usePushUp } from '../app/push.ts';
import { agoLabel } from './health.ts';
import { useLocalNotices } from './noticeState.ts';
import { buildNotices, type Notice, unreadCount } from './notices.ts';
import { isMissing } from './queries.ts';
import { clearNoticesRoute, markNoticesReadRoute, noticesRoute } from './routes.ts';
import { SyncDot } from './SyncDot.tsx';
import s from './SyncStatus.module.css';
import { ts } from './strings.ts';
import { useNow } from './useHealth.ts';

const levelDot = { error: 'error', warn: 'warn', info: 'off' } as const;

/** A phone: a new sign-in by QR code. Sits where the level dot sits for the other items. */
function IconSignIn() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={s.noticeIcon}
    >
      <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
      <path d="M11 18.5h2" />
    </svg>
  );
}

function IconBell() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0" />
    </svg>
  );
}

/** Every source of the list, read once here so that the badge and the list agree. */
export function useNotices() {
  const queryClient = useQueryClient();
  const me = useMe().data?.user;
  const accounts = useAccounts().data ?? [];
  const attention = useUnreadCounts().data?.scheduled.attention ?? 0;
  const pushUp = usePushUp();
  const scheduled = useQuery({
    queryKey: ['mailSend.listScheduled'],
    queryFn: ({ signal }) => api.call(route('mailSend.listScheduled'), {}, { signal }),
    enabled: attention > 0,
  });
  const update = useQuery({
    queryKey: ['system.update'],
    queryFn: ({ signal }) => api.call(route('system.update'), {}, { signal }),
    staleTime: 3_600_000,
  });
  const server = useQuery({
    queryKey: [noticesRoute.id],
    queryFn: ({ signal }) => api.call(noticesRoute, { query: { limit: '50' } }, { signal }),
    // `notification` events refetch it; without the push it is read every 5 minutes.
    staleTime: pushedStale,
    refetchInterval: (q) => (isMissing(q.state.error) || pushUp ? false : 300_000),
    retry: (count, err) => !isMissing(err) && count < 2,
  });
  const [local, setLocal] = useLocalNotices(me?.id);
  const notices = buildNotices({
    accounts,
    scheduled: attention > 0 ? (scheduled.data?.messages ?? []) : [],
    update: update.data && !update.data.disabled ? update.data : null,
    server: server.data?.notifications ?? [],
    local,
  });
  const serverUnread = server.data?.unread ?? 0;
  const afterServer = () => queryClient.invalidateQueries({ queryKey: [noticesRoute.id] });
  const markServerRead = useMutation({
    mutationFn: (ids: string[] | 'all') =>
      api.call(markNoticesReadRoute, { body: ids === 'all' ? { all: true } : { ids } }),
    onSettled: afterServer,
  });
  const clearServer = useMutation({
    mutationFn: () => api.call(clearNoticesRoute, {}),
    onSettled: afterServer,
  });
  const localIds = notices.filter((n) => n.origin === 'local').map((n) => n.id);
  return {
    notices,
    unread: unreadCount(notices),
    markAllRead() {
      setLocal({ read: localIds });
      if (serverUnread > 0) markServerRead.mutate('all');
    },
    clear() {
      setLocal({ cleared: localIds });
      if (server.data && server.data.notifications.length > 0) clearServer.mutate();
    },
    markRead(n: Notice) {
      if (n.read) return;
      if (n.origin === 'local') setLocal({ read: [n.id] });
      else markServerRead.mutate([n.id.slice('server:'.length)]);
    },
  };
}

/**
 * A row at the foot of the left column, above the profile, shown only while something is listed: a bell, the
 * word, and the unread count. Nothing to report takes no room.
 */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const { notices, unread, markAllRead, clear, markRead } = useNotices();
  const now = useNow();
  const titleId = useId();
  // Kept while open, so that clearing the list shows "Rien à signaler." instead of closing under the pointer.
  if (notices.length === 0 && !open) return null;
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <AriaButton className={s.bell}>
        <IconBell />
        <span className={s.bellLabel}>{ts.notices.button}</span>
        {unread > 0 && (
          <>
            <span aria-hidden="true" className={s.bellCount}>
              {unread}
            </span>
            <span className="sr-only">{ts.notices.unreadSuffix(unread)}</span>
          </>
        )}
      </AriaButton>
      {/* Inside `main`, as everything on the page must be (axe `region`). */}
      <Popover
        placement="top start"
        offset={8}
        className={s.popover}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <Dialog aria-labelledby={titleId} className={s.noticesDialog}>
          <div className={s.noticesHead}>
            <Heading slot="title" level={2} id={titleId} className={s.noticesTitle}>
              {ts.notices.title}
            </Heading>
            <AriaButton className={s.textButton} isDisabled={unread === 0} onPress={markAllRead}>
              {ts.notices.markAllRead}
            </AriaButton>
            <AriaButton className={s.textButton} isDisabled={notices.length === 0} onPress={clear}>
              {ts.notices.clear}
            </AriaButton>
          </div>
          {notices.length === 0 ? (
            <p className={s.noticesEmpty}>{ts.notices.empty}</p>
          ) : (
            <ul className={s.notices}>
              {notices.map((n) => (
                <li key={n.id} className={[s.notice, !n.read && s.unread].filter(Boolean).join(' ')}>
                  {n.kind === 'new_sign_in' ? <IconSignIn /> : <SyncDot level={levelDot[n.level]} />}
                  <div className={s.noticeBody}>
                    <span className={s.noticeTitle}>
                      {n.title}
                      {!n.read && <span className="sr-only">, {ts.notices.unread}</span>}
                    </span>
                    {n.detail && <span className={s.noticeDetail}>{n.detail}</span>}
                    {(n.at || n.href) && (
                      <span className={s.noticeFoot}>
                        {n.at && <span>{agoLabel(new Date(n.at), now)}</span>}
                        {n.href && (
                          <Link
                            className={s.noticeLink}
                            href={n.href}
                            aria-label={`${n.external ? ts.notices.releaseNotes : ts.notices.open} : ${n.title}`}
                            target={n.external ? '_blank' : undefined}
                            rel={n.external ? 'noreferrer' : undefined}
                            onPress={() => {
                              markRead(n);
                              if (!n.external) setOpen(false);
                            }}
                          >
                            {n.external ? ts.notices.releaseNotes : ts.notices.open}
                          </Link>
                        )}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
