import { Button, cx, IconChevronLeft, IconChevronRight, IconPlus, NavItem } from '@plimail/ui';
import { Outlet, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  Suspense,
  useEffect,
  useState,
} from 'react';
import { Announcer } from '../a11y/Announcer.tsx';
import {
  AdminNav,
  CalendarNav,
  ContactsNav,
  OAuthResultNotice,
  ReminderToasts,
  SettingsNav,
  TasksNav,
} from '../app/lazy.ts';
import { SLOW_MS } from '../motion/reduced.ts';
import { TitleSync } from '../pages/TitleSync.tsx';
import { Overlays } from '../palette/Overlays.tsx';
import { UpdateBanner } from '../pwa/UpdateBanner.tsx';
import { usePwa } from '../pwa/usePwa.ts';
import { ComposeLayer } from '../screens/compose/ComposeLayer.tsx';
import { hasOAuthParams } from '../settings/accounts/oauthParams.ts';
import { useAppearance } from '../settings/appearance.ts';
import { useCalendarView } from '../settings/calendar/calendarPrefs.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { shortcutLabel } from '../shortcuts/platform.ts';
import { AccountIssues } from '../status/AccountIssues.tsx';
import { OfflineBanner } from '../status/OfflineBanner.tsx';
import { t } from '../strings.ts';
import { NotificationBell } from '../syncstatus/NotificationBell.tsx';
import { applyTheme, toTheme } from '../theme.ts';
import { type AppId, BottomBar } from './BottomBar.tsx';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { MailNav } from './MailNav.tsx';
import s from './Shell.module.css';
import { clampWidth, SIDEBAR_COMPACT, SIDEBAR_MAX, SIDEBAR_MIN, useSidebar } from './sidebar.ts';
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
  const sidebar = useSidebar();
  // The column's width glides when it folds or unfolds, and only then: dragging its edge must follow the pointer.
  // The sign-in outcome the provider put in the address, read before anything else can take it out.
  const [oauthBack] = useState(hasOAuthParams);
  const [wasCompact, setWasCompact] = useState(sidebar.compact);
  const [gliding, setGliding] = useState(false);
  if (wasCompact !== sidebar.compact) {
    setWasCompact(sidebar.compact);
    setGliding(true);
  }
  useEffect(() => {
    if (!gliding) return;
    const timer = setTimeout(() => setGliding(false), SLOW_MS + 40);
    return () => clearTimeout(timer);
  }, [gliding]);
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
  useAppearance(prefs);
  return (
    <div className={s.app}>
      <a className="skip" href="#main">
        {t.skipToContent}
      </a>
      <aside
        className={s.sidebar}
        data-compact={sidebar.compact ? '' : undefined}
        data-gliding={gliding ? '' : undefined}
        style={{ width: sidebar.compact ? SIDEBAR_COMPACT : sidebar.width } as CSSProperties}
      >
        <div className={s.top}>
          {mailNav && <MailNav compact={sidebar.compact} />}
          {pathname.split('/')[1] === 'help' && (
            // Same back button as the settings: the help is a full page with no navigation of its own.
            <NavItem
              href="/mail"
              icon={<IconChevronLeft />}
              className={s.back}
              aria-label={`${t.back} : ${t.help.page}`}
            >
              {t.help.page}
            </NavItem>
          )}
          {app === 'tasks' && (
            <Suspense fallback={null}>
              <TasksNav />
            </Suspense>
          )}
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
          {app === 'calendar' && (
            <Suspense fallback={null}>
              <CalendarNav {...calendarView} />
            </Suspense>
          )}
          {app === 'contacts' && (
            <Suspense fallback={null}>
              <ContactsNav />
            </Suspense>
          )}
          {app === 'settings' && (
            <Suspense fallback={null}>
              <SettingsNav />
            </Suspense>
          )}
          {app === 'admin' && (
            <Suspense fallback={null}>
              <AdminNav />
            </Suspense>
          )}
        </div>
        <div className={s.hideCompact}>
          {mailNav && <Upcoming />}
          <NotificationBell />
        </div>
        <BottomBar app={app} />
        {!sidebar.compact && (
          // biome-ignore lint/a11y/useSemanticElements: a draggable splitter, not a horizontal rule
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t.sidebar.resize}
            aria-valuemin={SIDEBAR_MIN}
            aria-valuemax={SIDEBAR_MAX}
            aria-valuenow={sidebar.width}
            tabIndex={0}
            className={s.handle}
            onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
              e.preventDefault();
              const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
              const move = (ev: globalThis.PointerEvent) => sidebar.setWidth(clampWidth(ev.clientX - left));
              const up = () => {
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', up);
                document.body.style.removeProperty('cursor');
              };
              document.body.style.cursor = 'col-resize';
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', up);
            }}
            onDoubleClick={() => sidebar.setWidth(260)}
            onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
              if (e.key === 'ArrowLeft') sidebar.setWidth(sidebar.width - 16);
              else if (e.key === 'ArrowRight') sidebar.setWidth(sidebar.width + 16);
              else return;
              e.preventDefault();
            }}
          />
        )}
        {/* On the column's edge, over the resize handle: out of the flow, so it moves nothing. It shows when the
            pointer is over the column or the button has the focus; Ctrl or ⌘ B does the same. */}
        <button
          type="button"
          className={s.edge}
          aria-label={`${sidebar.compact ? t.sidebar.expand : t.sidebar.collapse} (${shortcutLabel('B')})`}
          aria-expanded={!sidebar.compact}
          onClick={sidebar.toggle}
        >
          {sidebar.compact ? <IconChevronRight /> : <IconChevronLeft />}
        </button>
      </aside>
      <main id="main" className={s.main} tabIndex={-1}>
        <UpdateBanner />
        <OfflineBanner />
        <ConnectionBanner />
        {oauthBack && (
          <Suspense fallback={null}>
            <OAuthResultNotice />
          </Suspense>
        )}
        <AccountIssues />
        <Outlet />
      </main>
      <ComposeLayer />
      <Overlays />
      <TitleSync />
      {/* The agenda's reminders, from a chunk of their own: they may show a few seconds after the start. */}
      <Suspense fallback={null}>
        <ReminderToasts />
      </Suspense>
      <Announcer />
    </div>
  );
}
