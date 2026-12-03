import { Button, cx, IconPlus } from '@plimail/ui';
import { Outlet, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect } from 'react';
import { Announcer } from '../a11y/Announcer.tsx';
import { AdminNav } from '../admin/AdminNav.tsx';
import { TitleSync } from '../pages/TitleSync.tsx';
import { Overlays } from '../palette/Overlays.tsx';
import { UpdateBanner } from '../pwa/UpdateBanner.tsx';
import { usePwa } from '../pwa/usePwa.ts';
import { CalendarNav } from '../screens/calendar/CalendarNav.tsx';
import { ReminderToasts } from '../screens/calendar/ReminderToasts.tsx';
import { ComposeLayer } from '../screens/compose/ComposeLayer.tsx';
import { ContactsNav } from '../screens/contacts/ContactsNav.tsx';
import { TasksNav } from '../screens/tasks/TasksNav.tsx';
import { useCalendarView } from '../settings/calendar/calendarPrefs.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { SettingsNav } from '../settings/SettingsNav.tsx';
import { AccountIssues } from '../status/AccountIssues.tsx';
import { OfflineBanner } from '../status/OfflineBanner.tsx';
import { t } from '../strings.ts';
import { NotificationBell } from '../syncstatus/NotificationBell.tsx';
import { applyTheme, toTheme } from '../theme.ts';
import { type AppId, BottomBar } from './BottomBar.tsx';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { MailNav } from './MailNav.tsx';
import s from './Shell.module.css';
import { Upcoming } from './Upcoming.tsx';

export function appOf(pathname: string): AppId {
  const first = pathname.split('/')[1];
  // État de la synchronisation sits with the settings: the left column lists their sections.
  if (first === 'status') return 'settings';
  return first === 'calendar' ||
    first === 'contacts' ||
    first === 'tasks' ||
    first === 'settings' ||
    first === 'admin'
    ? first
    : 'mail';
}

const primaryAction: Partial<Record<AppId, string>> = {
  calendar: t.newEvent,
  contacts: t.newContact,
};

/** The app frame: the left column (per-app top, then the profile and app switcher) and the page. */
export function Shell() {
  usePwa();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const app = appOf(pathname);
  const action = primaryAction[app];
  const router = useRouter();
  // The mail column belongs to the mail screens only, not to /help, /about or a page that does not exist.
  const mailNav = app === 'mail' && ['', 'mail'].includes(pathname.split('/')[1] ?? '');
  const navigate = useNavigate();
  const calendarView = useCalendarView();
  const prefs = usePreferencesQuery().data;
  // Until the preferences load, the theme theme-init.js took from the cache stays.
  const theme = prefs ? toTheme(prefs.theme) : undefined;
  useEffect(() => {
    if (theme) applyTheme(theme);
  }, [theme]);
  return (
    <div className={s.app}>
      <a className="skip" href="#main">
        {t.skipToContent}
      </a>
      <aside className={s.sidebar}>
        <div className={s.top}>
          {mailNav && <MailNav />}
          {app === 'tasks' && <TasksNav />}
          {action && (
            <Button
              variant="primary"
              icon={<IconPlus />}
              className={cx(s.primary, app === 'calendar' && s.primaryAgenda)}
              data-create
              onPress={() => {
                // The agenda opens its form when it sees `new` in its search, the contacts screen too.
                if (app === 'calendar')
                  void navigate({ to: '/calendar', search: (prev) => ({ ...prev, new: '1' as const }) });
                if (app === 'contacts') router.history.push('/contacts?new=1');
              }}
            >
              {action}
            </Button>
          )}
          {app === 'calendar' && <CalendarNav {...calendarView} />}
          {app === 'contacts' && <ContactsNav />}
          {app === 'settings' && <SettingsNav />}
          {app === 'admin' && <AdminNav />}
        </div>
        {mailNav && <Upcoming />}
        <NotificationBell />
        <BottomBar app={app} />
      </aside>
      <main id="main" className={s.main} tabIndex={-1}>
        <UpdateBanner />
        <OfflineBanner />
        <ConnectionBanner />
        <AccountIssues />
        <Outlet />
      </main>
      <ComposeLayer />
      <Overlays />
      <TitleSync />
      <ReminderToasts />
      <Announcer />
    </div>
  );
}
