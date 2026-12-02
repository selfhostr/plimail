import { Button, cx, IconPlus } from '@plimail/ui';
import { Outlet, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { CalendarNav } from '../screens/calendar/CalendarNav.tsx';
import { ContactsNav } from '../screens/contacts/ContactsNav.tsx';
import { TasksNav } from '../screens/tasks/TasksNav.tsx';
import { applyTheme, type Theme, usePreferencesQuery } from '../settings/prefs.ts';
import { SettingsNav } from '../settings/SettingsNav.tsx';
import { SettingsPanel } from '../settings/SettingsPanel.tsx';
import { t } from '../strings.ts';
import { type AppId, BottomBar } from './BottomBar.tsx';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { MailNav } from './MailNav.tsx';
import s from './Shell.module.css';
import { Upcoming } from './Upcoming.tsx';

export function appOf(pathname: string): AppId {
  const first = pathname.split('/')[1];
  return first === 'calendar' || first === 'contacts' || first === 'tasks' || first === 'settings'
    ? first
    : 'mail';
}

const primaryAction: Partial<Record<AppId, string>> = {
  calendar: t.newEvent,
  contacts: t.newContact,
};

/** The app frame: the left column (per-app top, then the profile and app switcher) and the page. */
export function Shell() {
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const app = appOf(pathname);
  const action = primaryAction[app];
  const [panelOpen, setPanelOpen] = useState(false);
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const profileRef = useRef<HTMLButtonElement>(null);
  const theme = usePreferencesQuery().data?.theme;
  useEffect(() => applyTheme((theme as Theme | undefined) ?? 'dark'), [theme]);
  const closePanel = () => {
    setPanelOpen(false);
    profileRef.current?.focus();
  };
  return (
    <div className={s.app} ref={setFrame}>
      <a className="skip" href="#main">
        {t.skipToContent}
      </a>
      <aside className={s.sidebar}>
        <div className={s.top}>
          {app === 'mail' && <MailNav />}
          {app === 'tasks' && <TasksNav />}
          {action && (
            <Button
              variant="primary"
              icon={<IconPlus />}
              className={cx(s.primary, app === 'calendar' && s.primaryAgenda)}
            >
              {action}
            </Button>
          )}
          {app === 'calendar' && <CalendarNav />}
          {app === 'contacts' && <ContactsNav />}
          {app === 'settings' && <SettingsNav />}
        </div>
        {app === 'mail' && <Upcoming />}
        <BottomBar
          app={app}
          panelOpen={panelOpen}
          onProfile={() => (panelOpen ? closePanel() : setPanelOpen(true))}
          profileRef={profileRef}
        />
      </aside>
      <main id="main" className={cx(s.main, panelOpen && s.dimmed)} tabIndex={-1}>
        <ConnectionBanner />
        <Outlet />
      </main>
      <SettingsPanel isOpen={panelOpen} onClose={closePanel} container={frame} />
    </div>
  );
}
