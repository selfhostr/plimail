import { Button, cx, IconChevronLeft, IconMenu, IconPlus, NavItem } from '@plimail/ui';
import { Outlet, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  Suspense,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Announcer } from '../a11y/Announcer.tsx';
import { useFirstScreenDrawn } from '../app/firstScreen.ts';
import {
  AssistantDock,
  CalendarNav,
  CallDock,
  ChatNav,
  ContactsNav,
  OAuthResultNotice,
  ReminderToasts,
} from '../app/lazy.ts';
import { SLOW_MS } from '../motion/reduced.ts';
import { TitleSync } from '../pages/TitleSync.tsx';
import { Overlays } from '../palette/Overlays.tsx';
import { UpdateBanner } from '../pwa/UpdateBanner.tsx';
import { usePwa } from '../pwa/usePwa.ts';
import { leaveCall, useActiveCall } from '../rooms/callStore.ts';
import { useAssistantDock, useDockKeys } from '../screens/ai/dock.ts';
import { ComposeLayer } from '../screens/compose/ComposeLayer.tsx';
import { hasOAuthParams } from '../settings/accounts/oauthParams.ts';
import { useAppearance } from '../settings/appearance.ts';
import { backgroundView, followFocus, isSettingsPath, rememberView } from '../settings/background.ts';
import { useCalendarView } from '../settings/calendar/calendarPrefs.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { AccountIssues } from '../status/AccountIssues.tsx';
import { OfflineBanner } from '../status/OfflineBanner.tsx';
import { RecoveryReminder } from '../status/RecoveryReminder.tsx';
import { t } from '../strings.ts';
import { ts } from '../syncstatus/strings.ts';
import { applyTheme, toTheme } from '../theme.ts';
import { ToastRegion } from '../toast/ToastRegion.tsx';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { MailNav } from './MailNav.tsx';
import { useNarrowWindow } from './narrow.ts';
import { type AppId, Rail } from './Rail.tsx';
import s from './Shell.module.css';
import {
  clampWidth,
  SIDEBAR_COMPACT,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SIDEBAR_OVERLAY,
  SIDEBAR_SNAP,
  useSidebar,
} from './sidebar.ts';
import { Upcoming } from './Upcoming.tsx';

export function appOf(pathname: string): AppId {
  const first = pathname.split('/')[1];
  return first === 'calendar' || first === 'contacts' || first === 'chat' || first === 'settings'
    ? first
    : 'mail';
}

// Read when drawn: this module loads before the texts of the chosen language.
const primaryAction = (app: AppId): string | undefined =>
  app === 'calendar' ? t.newEvent : app === 'contacts' ? t.newContact : undefined;

/** The app frame: the rail of the apps, the left column (per-app top, then « À venir ») and the page. */
export function Shell() {
  const drawn = useFirstScreenDrawn();
  usePwa();
  // The call, if any, ends with the session: signing out unmounts the shell.
  useEffect(() => leaveCall, []);
  const calling = useActiveCall() !== null;
  // A narrow window keeps the column folded; the menu button lays it out in full over the page until a click
  // elsewhere, Escape or a move to another page puts it away.
  const narrow = useNarrowWindow();
  const [overlayWanted, setOverlay] = useState(false);
  const overlay = narrow && overlayWanted;
  const menuRef = useRef<HTMLButtonElement>(null);
  // Closing hands the keyboard back to the menu button: what had it inside the column may be gone.
  const closeOverlay = () => {
    setOverlay(false);
    menuRef.current?.focus();
  };
  const sidebar = useSidebar(narrow ? () => setOverlay((on) => !on) : undefined);
  const compact = narrow ? !overlay : sidebar.compact;
  // The column's width glides when it folds or unfolds, and only then: dragging its edge must follow the pointer.
  // The sign-in outcome the provider put in the address, read before anything else can take it out.
  const [oauthBack] = useState(hasOAuthParams);
  const [wasCompact, setWasCompact] = useState(compact);
  const [gliding, setGliding] = useState(false);
  const [dragging, setDragging] = useState(false);
  if (wasCompact !== compact) {
    setWasCompact(compact);
    // Folding by dragging follows the pointer; only the keyboard shortcut and the arrow keys glide.
    if (!dragging) setGliding(true);
  }
  useEffect(() => {
    if (!gliding) return;
    const timer = setTimeout(() => setGliding(false), SLOW_MS + 40);
    return () => clearTimeout(timer);
  }, [gliding]);
  const location = useRouterState({ select: (st) => st.location });
  // The settings take the place of the column and of the page. The column of the view they opened from is only put out
  // of sight, so that it is as it was on the way back.
  const settingsOpen = isSettingsPath(location.pathname);
  const href = location.href;
  useEffect(followFocus, []);
  useEffect(() => {
    if (!isSettingsPath(new URL(href, 'http://plimail.invalid').pathname)) rememberView(href);
  }, [href]);
  // Picking a folder, a calendar or an app is done with the column: it goes back to its icons.
  const [overlayHref, setOverlayHref] = useState(href);
  if (overlayHref !== href) {
    setOverlayHref(href);
    if (overlayWanted) setOverlay(false);
  }
  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      // A menu or a dialog open inside the column takes its own Escape first (react-aria prevents the default).
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setOverlay(false);
      menuRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay]);
  const behind = settingsOpen ? backgroundView() : href;
  const pathname = settingsOpen ? new URL(behind, 'http://plimail.invalid').pathname : location.pathname;
  const app = appOf(pathname);
  const action = primaryAction(app);
  const router = useRouter();
  // The mail column belongs to the mail screens only, not to /help, /about or a page that does not exist.
  const mailNav = app === 'mail' && ['', 'mail'].includes(pathname.split('/')[1] ?? '');
  const navigate = useNavigate();
  const calendarView = useCalendarView();
  const prefs = usePreferencesQuery().data;
  const upcomingOn = prefs?.upcomingEnabled !== false;
  // Until the preferences load, the theme theme-init.js took from the cache stays.
  const theme = prefs ? toTheme(prefs.theme) : undefined;
  useEffect(() => {
    if (theme) applyTheme(theme);
  }, [theme]);
  useAppearance(prefs);
  useDockKeys();
  const dockOpen = useAssistantDock((x) => x.open);
  return (
    <div className={s.app} data-settings={settingsOpen ? '' : undefined}>
      <a className="skip" href="#main">
        {t.skipToContent}
      </a>
      <Rail app={settingsOpen ? 'settings' : app} />
      {overlay && (
        <>
          {/* Holds the folded column's place, so the page does not move under the open one. */}
          <div className={s.railSpace} style={{ width: SIDEBAR_COMPACT }} />
          <div
            className={s.scrim}
            aria-hidden="true"
            onPointerDown={(e) => {
              // Not the mousedown that would take the focus away from the button again.
              e.preventDefault();
              closeOverlay();
            }}
          />
        </>
      )}
      <aside
        id="app-nav"
        hidden={settingsOpen}
        className={s.sidebar}
        data-compact={compact ? '' : undefined}
        data-narrow={narrow ? '' : undefined}
        data-overlay={overlay ? '' : undefined}
        data-gliding={gliding ? '' : undefined}
        style={
          {
            width: compact ? SIDEBAR_COMPACT : overlay ? SIDEBAR_OVERLAY : sidebar.width,
          } as CSSProperties
        }
      >
        {narrow && (
          <button
            ref={menuRef}
            type="button"
            className={s.menu}
            aria-label={t.sidebar.menu}
            aria-expanded={overlay}
            aria-controls="app-nav"
            onClick={() => setOverlay(!overlay)}
          >
            <IconMenu />
          </button>
        )}
        <div className={s.top}>
          {mailNav && <MailNav compact={compact} />}
          {['help', 'status'].includes(pathname.split('/')[1] ?? '') && (
            // The help and the sync status are full pages with no navigation of their own: a way back.
            <NavItem
              href="/mail"
              icon={<IconChevronLeft />}
              className={s.back}
              aria-label={`${t.back} : ${pathname.split('/')[1] === 'help' ? t.help.page : ts.title}`}
            >
              {pathname.split('/')[1] === 'help' ? t.help.page : ts.title}
            </NavItem>
          )}
          {app === 'chat' && (
            <Suspense fallback={null}>
              <ChatNav />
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
        </div>
        <div className={s.hideCompact}>{mailNav && upcomingOn && <Upcoming />}</div>
        {calling && !settingsOpen && (
          <Suspense fallback={null}>
            <CallDock compact={compact} />
          </Suspense>
        )}
        {!narrow && (
          <>
            {/* The only way to fold or unfold with the mouse: drag this edge under SIDEBAR_SNAP to fold, back past it
            to unfold. It stays on a folded column so it can be dragged out again. */}
            {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter, not a horizontal rule */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t.sidebar.resize}
              aria-valuemin={SIDEBAR_COMPACT}
              aria-valuemax={SIDEBAR_MAX}
              aria-valuenow={sidebar.compact ? SIDEBAR_COMPACT : sidebar.width}
              aria-keyshortcuts="Control+B Meta+B"
              tabIndex={0}
              className={s.handle}
              onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
                e.preventDefault();
                const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
                setDragging(true);
                const move = (ev: globalThis.PointerEvent) => {
                  const x = ev.clientX - left;
                  if (x < SIDEBAR_SNAP) sidebar.setCompact(true);
                  else {
                    sidebar.setCompact(false);
                    sidebar.setWidth(clampWidth(x));
                  }
                };
                const up = () => {
                  window.removeEventListener('pointermove', move);
                  window.removeEventListener('pointerup', up);
                  document.body.style.removeProperty('cursor');
                  document.body.style.removeProperty('user-select');
                  setDragging(false);
                };
                document.body.style.cursor = 'col-resize';
                document.body.style.userSelect = 'none';
                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', up);
              }}
              onDoubleClick={() => {
                sidebar.setCompact(false);
                sidebar.setWidth(SIDEBAR_DEFAULT);
              }}
              onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
                if (e.key === 'ArrowLeft') {
                  if (sidebar.compact) return;
                  if (sidebar.width <= SIDEBAR_MIN) sidebar.setCompact(true);
                  else sidebar.setWidth(sidebar.width - 16);
                } else if (e.key === 'ArrowRight') {
                  if (sidebar.compact) sidebar.setCompact(false);
                  else sidebar.setWidth(sidebar.width + 16);
                } else return;
                e.preventDefault();
              }}
            />
          </>
        )}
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
        <RecoveryReminder />
        <Outlet />
        <ToastRegion />
      </main>
      {dockOpen && (
        <Suspense fallback={null}>
          <AssistantDock />
        </Suspense>
      )}
      <ComposeLayer />
      <Overlays />
      <TitleSync />
      {/* The agenda's reminders, from a chunk of their own: they may show a few seconds after the start. */}
      {drawn || !location.pathname.startsWith('/mail') ? (
        <Suspense fallback={null}>
          <ReminderToasts />
        </Suspense>
      ) : null}
      <Announcer />
    </div>
  );
}
