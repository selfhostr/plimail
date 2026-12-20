import { cx, IconCalendar, IconMail, IconTasks, NavItem } from '@plimail/ui';
import { Fragment, lazy, Suspense, useState } from 'react';
import { useMe } from '../app/api.ts';
import { ProfileMenu } from '../pages/ProfileMenu.tsx';
import { useChatEnabled, useChatUnread } from '../screens/chat/me.ts';
import { IconChat } from '../screens/chat/navIcon.tsx';
import { tc } from '../screens/chat/strings.ts';
import { useTasksEnabled } from '../settings/prefs.ts';
import { t } from '../strings.ts';
import { NotificationBell } from '../syncstatus/NotificationBell.tsx';
import { AssistantButton } from './AssistantButton.tsx';
import s from './BottomBar.module.css';

/** Contacts is not in this row: it opens from the profile menu (pages/ProfileMenu.tsx), the address book being a place to look something up rather than one to live in. */

const ChatProfileMenu = lazy(() => import('../screens/chat/ChatProfileMenu.tsx'));

export type AppId = 'mail' | 'calendar' | 'contacts' | 'tasks' | 'chat' | 'settings';

const apps = [
  { id: 'mail', href: '/mail', label: t.mail, icon: <IconMail /> },
  { id: 'calendar', href: '/calendar', label: t.calendar, icon: <IconCalendar /> },
  { id: 'tasks', href: '/tasks', label: t.tasks, icon: <IconTasks /> },
] as const;

export function BottomBar({ app }: { app: AppId }) {
  const me = useMe();
  const tasksOn = useTasksEnabled();
  // Discussions exist only for a user in an organisation (chat.me): anyone else sees nothing new.
  const chatOn = useChatEnabled();
  const unread = useChatUnread();
  const user = me.data?.user;
  // Kept here, above the swaps between the plain menu and the chat's: a click on the profile before the chat's
  // menu has loaded opens the menu that stands in, and the one that follows must come up open too.
  const [menuOpen, setMenuOpen] = useState(false);
  const name = user ? (user.displayName ?? user.username) : '';
  const profile = {
    name,
    label: t.profile,
    className: cx(s.profile, (app === 'settings' || app === 'contacts') && s.active),
    avatarClass: s.avatar,
    nameClass: s.name,
    open: menuOpen,
    onOpenChange: setMenuOpen,
  };
  return (
    <div className={s.bar}>
      <div className={s.who}>
        {/* A user in an organisation sets their chat photo and status here, on every page: the menu with them
            is loaded apart from the shell, the plain menu stands in until it is. */}
        {chatOn ? (
          <Suspense fallback={<ProfileMenu {...profile} />}>
            <ChatProfileMenu {...profile} inChat={app === 'chat'} />
          </Suspense>
        ) : (
          <ProfileMenu {...profile} />
        )}
      </div>
      <NotificationBell />
      <nav aria-label={t.apps} className={s.apps} data-crowded={chatOn ? '' : undefined}>
        {apps
          .filter((a) => a.id !== 'tasks' || tasksOn || app === 'tasks')
          .map((a) => (
            <Fragment key={a.id}>
              <NavItem
                variant="app"
                href={a.href}
                aria-label={a.label}
                icon={a.icon}
                isActive={app === a.id}
              />
              {/* Right of the calendar: the assistant is one click away in every app. */}
              {a.id === 'calendar' ? <AssistantButton /> : null}
              {a.id === 'mail' && chatOn ? (
                <span className={s.appWithBadge}>
                  <NavItem
                    variant="app"
                    href="/chat"
                    aria-label={unread > 0 ? `${tc.app}, ${tc.unreadTotal(unread)}` : tc.app}
                    icon={<IconChat />}
                    isActive={app === 'chat'}
                  />
                  {unread > 0 && (
                    <span className={s.appBadge} aria-hidden="true" data-chat-badge>
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                </span>
              ) : null}
            </Fragment>
          ))}
      </nav>
    </div>
  );
}
