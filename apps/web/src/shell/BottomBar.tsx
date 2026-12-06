import { cx, IconCalendar, IconContacts, IconMail, IconTasks, NavItem } from '@plimail/ui';
import { useMe } from '../app/api.ts';
import { ProfileMenu } from '../pages/ProfileMenu.tsx';
import { useTasksEnabled } from '../settings/prefs.ts';
import { t } from '../strings.ts';
import s from './BottomBar.module.css';

export type AppId = 'mail' | 'calendar' | 'contacts' | 'tasks' | 'settings' | 'admin';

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
      <ProfileMenu
        name={name}
        label={t.profile}
        className={cx(s.profile, (app === 'settings' || app === 'admin') && s.active)}
        avatarClass={s.avatar}
        nameClass={s.name}
      />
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
  );
}
