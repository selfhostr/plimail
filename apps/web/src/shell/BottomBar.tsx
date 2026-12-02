import { cx, IconCalendar, IconContacts, IconMail, IconTasks, NavItem } from '@plimail/ui';
import { Link } from 'react-aria-components';
import { useMe } from '../app/api.ts';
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
  const user = me.data?.user;
  const name = user ? (user.displayName ?? user.username) : '';
  return (
    <div className={s.bar}>
      <Link
        href="/settings"
        aria-current={app === 'settings' ? 'page' : undefined}
        className={cx(s.profile, (app === 'settings' || app === 'admin') && s.active)}
      >
        <span aria-hidden="true" className={s.avatar}>
          {name.charAt(0).toUpperCase()}
        </span>
        <span className={s.name}>{name}</span>
        <span className="sr-only">{t.profile}</span>
      </Link>
      <nav aria-label={t.apps} className={s.apps}>
        {apps.map((a) => (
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
