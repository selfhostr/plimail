import { cx, IconCalendar, IconMail, IconTasks, NavItem } from '@plimail/ui';
import { Fragment } from 'react';
import { useMe } from '../app/api.ts';
import { ProfileMenu } from '../pages/ProfileMenu.tsx';
import { useChatEnabled } from '../screens/chat/api.ts';
import { IconChat } from '../screens/chat/icons.tsx';
import { tc } from '../screens/chat/strings.ts';
import { useTasksEnabled } from '../settings/prefs.ts';
import { t } from '../strings.ts';
import { NotificationBell } from '../syncstatus/NotificationBell.tsx';
import { AssistantButton } from './AssistantButton.tsx';
import s from './BottomBar.module.css';

/** Contacts is not in this row: it opens from the profile menu (pages/ProfileMenu.tsx), the address book being a place to look something up rather than one to live in. */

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
  const user = me.data?.user;
  const name = user ? (user.displayName ?? user.username) : '';
  return (
    <div className={s.bar}>
      <div className={s.who}>
        <ProfileMenu
          name={name}
          label={t.profile}
          className={cx(s.profile, (app === 'settings' || app === 'contacts') && s.active)}
          avatarClass={s.avatar}
          nameClass={s.name}
        />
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
                <NavItem
                  variant="app"
                  href="/chat"
                  aria-label={tc.app}
                  icon={<IconChat />}
                  isActive={app === 'chat'}
                />
              ) : null}
            </Fragment>
          ))}
      </nav>
    </div>
  );
}
