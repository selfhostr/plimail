import { cx, IconCalendar, IconContacts, IconMail, IconTasks, NavItem } from '@plimail/ui';
import { useMe } from '../app/api.ts';
import { ProfileMenu } from '../pages/ProfileMenu.tsx';
import { useTasksEnabled } from '../settings/prefs.ts';
import { t } from '../strings.ts';
import { NotificationBell } from '../syncstatus/NotificationBell.tsx';
import s from './BottomBar.module.css';

/** The project's site, from the line under the name. */
const BY_URL = 'https://plimail.example.com';

export type AppId = 'mail' | 'calendar' | 'contacts' | 'tasks' | 'settings';

const apps = [
  { id: 'mail', href: '/mail', label: t.mail, icon: <IconMail /> },
  { id: 'calendar', href: '/calendar', label: t.calendar, icon: <IconCalendar /> },
  { id: 'contacts', href: '/contacts', label: t.contacts, icon: <IconContacts /> },
  { id: 'tasks', href: '/tasks', label: t.tasks, icon: <IconTasks /> },
] as const;

export function BottomBar({ app }: { app: AppId }) {
  const me = useMe();
  const tasksOn = useTasksEnabled();
  const user = me.data?.user;
  const name = user ? (user.displayName ?? user.username) : '';
  return (
    <div className={s.bar}>
      <div className={s.row}>
        <div className={s.who}>
          <ProfileMenu
            name={name}
            label={t.profile}
            className={cx(s.profile, app === 'settings' && s.active)}
            avatarClass={s.avatar}
            nameClass={s.profileName}
          />
        </div>
      <NotificationBell />
      <nav aria-label={t.apps} className={s.apps}>
        {apps
          .filter((a) => a.id !== 'tasks' || tasksOn || app === 'tasks')
          .map((a) => (
            <NavItem
              key={a.id}
              variant="app"
              href={a.href}
              aria-label={a.label}
              icon={a.icon}
              isActive={app === a.id}
            />
          ))}
      </nav>
      </div>
      {name ? (
        <div className={s.sub}>
          <span className={s.name} title={name}>
            {name}
          </span>
          <span aria-hidden="true">·</span>
          <a className={s.by} href={BY_URL} target="_blank" rel="noreferrer">
            {t.profileBy}
          </a>
        </div>
      ) : null}
    </div>
  );
}
