import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  type RouterHistory,
  redirect,
  useParams,
  useRouter,
  useRouterState,
} from '@tanstack/react-router';
import { type ReactNode, Suspense, useLayoutEffect } from 'react';
import { RouterProvider as AriaRouterProvider } from 'react-aria-components';
import { adminSection, firstAdminSection } from '../admin/sections.ts';
import { FirstRun } from '../onboarding/FirstRun.tsx';
import { ErrorView } from '../pages/ErrorView.tsx';
import { NotFound } from '../pages/NotFound.tsx';
import { AuthWatcher } from '../screens/auth/AuthWatcher.tsx';
import { isAuthPath, validateLoginSearch } from '../screens/auth/session.ts';
import { parseAgendaSearch } from '../screens/calendar/week.ts';
import { CATEGORY_IDS } from '../screens/mail/actions/categories.ts';
import { useOpenByMessageId } from '../screens/mail/byMessageId.ts';
import { MailScreen } from '../screens/mail/MailScreen.tsx';
import { useCalendarView } from '../settings/calendar/calendarPrefs.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { legacySections, type PartId, resolveSection } from '../settings/sections.tsx';
import { Shell } from '../shell/Shell.tsx';
import { showSignedOutTheme } from '../theme.ts';
import { Gate } from './Gate.tsx';
import {
  AdminPage,
  AttachmentsScreen,
  CalendarNav,
  CalendarScreen,
  ChatNav,
  ChatPage,
  ComposePopup,
  ContactsNav,
  ContactsPage,
  ForgotPage,
  HelpPage,
  LoginPage,
  load,
  NewslettersScreen,
  preloadLazy,
  RegisterPage,
  ResetPage,
  ScheduledScreen,
  SettingsPage,
  StatusPage,
} from './lazy.ts';
import { RestoreGuard } from './RestoreGuard.tsx';
import { SignOutGuard } from './SignOutGuard.tsx';

/** Fetches the code of every screen but mail, for a first visit without a wait. */
export function preloadScreens(): Promise<unknown> {
  return preloadLazy();
}

/** Lets React Aria links (`href`) navigate through the router instead of reloading the page. */
function AriaRouter({ children }: { children: ReactNode }) {
  const router = useRouter();
  return (
    <AriaRouterProvider
      navigate={(href) => router.history.push(href)}
      useHref={(href) => router.history.createHref(href)}
    >
      {children}
    </AriaRouterProvider>
  );
}

/** The signed-out pages follow the computer; the Gate gives the chosen theme back with the app. */
function SignedOutTheme() {
  // The page on screen (`matches`), not the address: a sign-in page keeps its look until the next one replaces it.
  const signedOut = useRouterState({ select: (s) => isAuthPath(s.matches.at(-1)?.pathname ?? '') });
  useLayoutEffect(() => {
    if (signedOut) showSignedOutTheme();
  }, [signedOut]);
  return null;
}

const top = createRootRoute({
  component: () => (
    <AriaRouter>
      <RestoreGuard>
        <AuthWatcher />
        <SignedOutTheme />
        <SignOutGuard>
          <Outlet />
        </SignOutGuard>
      </RestoreGuard>
    </AriaRouter>
  ),
});

/** Every page of a signed-in user: behind the Gate, in the Shell. */
const root = createRoute({
  getParentRoute: () => top,
  id: 'app',
  component: () => (
    <Gate>
      <FirstRun>
        <Shell />
      </FirstRun>
    </Gate>
  ),
});

const index = createRoute({
  getParentRoute: () => root,
  path: '/',
  // The password reset link is `/?reset_token=`: the token goes into the history entry, out of the address bar.
  validateSearch: (search: Record<string, unknown>): { reset_token?: string } =>
    typeof search.reset_token === 'string' ? { reset_token: search.reset_token } : {},
  beforeLoad: ({ search }) => {
    if (search.reset_token) {
      throw redirect({ to: '/reset', state: { resetToken: search.reset_token } as never, replace: true });
    }
    throw redirect({ to: '/mail' });
  },
});

/** Écrire in a window of its own (the floating window's menu): behind the Gate, outside the Shell. */
const composeWindow = createRoute({
  getParentRoute: () => top,
  path: '/compose',
  component: () => (
    <Gate>
      <Suspense fallback={null}>
        <ComposePopup />
      </Suspense>
    </Gate>
  ),
});

const login = createRoute({
  getParentRoute: () => top,
  path: '/login',
  validateSearch: validateLoginSearch,
  loader: () => load(LoginPage),
  wrapInSuspense: true,
  component: function Login() {
    return <LoginPage search={login.useSearch()} />;
  },
});

const register = createRoute({
  getParentRoute: () => top,
  path: '/register',
  // The invitation link is `/register?invite=`: same as the reset token, kept out of the address bar.
  validateSearch: (search: Record<string, unknown>): { invite?: string } =>
    typeof search.invite === 'string' ? { invite: search.invite } : {},
  beforeLoad: ({ search }) => {
    if (search.invite) {
      throw redirect({ to: '/register', state: { invite: search.invite } as never, replace: true });
    }
  },
  loader: () => load(RegisterPage),
  wrapInSuspense: true,
  component: () => <RegisterPage />,
});

const forgot = createRoute({
  getParentRoute: () => top,
  path: '/forgot',
  loader: () => load(ForgotPage),
  wrapInSuspense: true,
  component: () => <ForgotPage />,
});

const reset = createRoute({
  getParentRoute: () => top,
  path: '/reset',
  loader: () => load(ResetPage),
  wrapInSuspense: true,
  component: () => <ResetPage />,
});

/** `?m=<id>`: the open message. `?q=<text>`: the search shown in the list. Anything else is dropped. */
function mailSearch(search: Record<string, unknown>): { m?: string; q?: string; acc?: string; cat?: string } {
  const q = typeof search.q === 'string' ? search.q.trim() : '';
  return {
    ...(typeof search.m === 'string' && search.m ? { m: search.m } : {}),
    ...(q ? { q } : {}),
    // `?acc=` is the account a search is limited to; it means nothing without a search.
    ...(q && typeof search.acc === 'string' && search.acc ? { acc: search.acc } : {}),
    // `?cat=`: one of the five categories, whatever the server stored.
    ...(typeof search.cat === 'string' && CATEGORY_IDS.includes(search.cat as never)
      ? { cat: search.cat }
      : {}),
  };
}

/** Every inbox also takes `?messageId=`, the mail chip of a task before its mail is looked up. */
function unifiedSearch(
  search: Record<string, unknown>,
): ReturnType<typeof mailSearch> & { messageId?: string } {
  const messageId = typeof search.messageId === 'string' ? search.messageId : '';
  return { ...mailSearch(search), ...(messageId ? { messageId } : {}) };
}

/** "Toutes les boîtes": the INBOX of every account in the unified view. */
const mail = createRoute({
  getParentRoute: () => root,
  path: '/mail',
  validateSearch: unifiedSearch,
  component: function UnifiedMail() {
    const { m, q, acc, cat, messageId } = mail.useSearch();
    useOpenByMessageId(messageId);
    return <MailScreen key="unified" scope={{ folder: 'INBOX' }} openId={m} q={q} acc={acc} cat={cat} />;
  },
});

/** "Plus tard": snoozed mail of every account. */
const mailSnoozed = createRoute({
  getParentRoute: () => root,
  path: '/mail/snoozed',
  validateSearch: mailSearch,
  component: function SnoozedMail() {
    const { m } = mailSnoozed.useSearch();
    return <MailScreen key="snoozed" scope={{ folder: 'Snoozed', snoozed: true }} openId={m} />;
  },
});

/** One label's mail, in every folder of every account but Trash and Junk (the left column's « Étiquettes »). */
const mailLabel = createRoute({
  getParentRoute: () => root,
  path: '/mail/label/$label',
  validateSearch: mailSearch,
  component: function LabelMail() {
    const { label } = mailLabel.useParams();
    const { m, q, acc } = mailLabel.useSearch();
    return (
      <MailScreen key={`label/${label}`} scope={{ folder: 'INBOX', label }} openId={m} q={q} acc={acc} />
    );
  },
});

/** "Promotions": the Promotions folders of every account, as one list. */
const mailPromotions = createRoute({
  getParentRoute: () => root,
  path: '/mail/promotions',
  validateSearch: mailSearch,
  component: function PromotionsMail() {
    const { m, q, acc } = mailPromotions.useSearch();
    return <MailScreen key="promotions" scope={{ folder: 'Promotions' }} openId={m} q={q} acc={acc} />;
  },
});

const mailScheduled = createRoute({
  getParentRoute: () => root,
  path: '/mail/scheduled',
  loader: () => load(ScheduledScreen),
  wrapInSuspense: true,
  component: ScheduledScreen,
});

const mailNewsletters = createRoute({
  getParentRoute: () => root,
  path: '/mail/newsletters',
  loader: () => load(NewslettersScreen),
  wrapInSuspense: true,
  component: NewslettersScreen,
});

const mailAttachments = createRoute({
  getParentRoute: () => root,
  path: '/mail/attachments',
  loader: () => load(AttachmentsScreen),
  wrapInSuspense: true,
  component: AttachmentsScreen,
});

const mailFolder = createRoute({
  getParentRoute: () => root,
  path: '/mail/$account/$folder',
  validateSearch: mailSearch,
  component: function MailFolder() {
    const { account, folder } = mailFolder.useParams();
    const { m, q, acc, cat } = mailFolder.useSearch();
    // A new folder starts afresh: no open thread, no cursor from the previous one.
    return (
      <MailScreen
        key={`${account}/${folder}`}
        scope={{ accountId: account, folder }}
        openId={m}
        q={q}
        acc={acc}
        cat={cat}
      />
    );
  },
});

const calendar = createRoute({
  getParentRoute: () => root,
  path: '/calendar',
  // `week` is any day of the period to show, as YYYY-MM-DD (today when absent); `view` is `day` or `month`
  // (the week when absent); `new` asks for the new event form. The zone and the first day of the week come
  // from Réglages > Agenda.
  validateSearch: parseAgendaSearch,
  loader: () => load(CalendarScreen, CalendarNav),
  wrapInSuspense: true,
  component: function Calendar() {
    const view = useCalendarView();
    return <CalendarScreen zone={view.zone} firstDay={view.firstDay} />;
  },
});

const contacts = createRoute({
  getParentRoute: () => root,
  path: '/contacts',
  validateSearch: (
    raw: Record<string, unknown>,
  ): { group?: string; book?: string; c?: string; new?: true; import?: true } => ({
    ...(typeof raw.group === 'string' && raw.group ? { group: raw.group } : {}),
    ...(typeof raw.book === 'string' && raw.book ? { book: raw.book } : {}),
    ...(typeof raw.c === 'string' && raw.c ? { c: raw.c } : {}),
    // `?new=1` opens the new-contact form, `?import=1` the import dialog: the targets of the sidebar button and the palette.
    ...(raw.new === '1' || raw.new === 1 || raw.new === true ? { new: true as const } : {}),
    ...(raw.import === '1' || raw.import === 1 || raw.import === true ? { import: true as const } : {}),
  }),
  loader: () => load(ContactsPage, ContactsNav),
  wrapInSuspense: true,
  component: function Contacts() {
    return <ContactsPage search={contacts.useSearch()} />;
  },
});

/** Messagerie, for a user in an organisation (the page sends anyone else to the mail). `?c=`: the open conversation. */
const chat = createRoute({
  getParentRoute: () => root,
  path: '/chat',
  validateSearch: (search: Record<string, unknown>): { c?: string; m?: string; room?: string } => ({
    ...(typeof search.c === 'string' && search.c !== '' ? { c: search.c } : {}),
    // `room`: the open voice room (specs/api/chat-rooms.md), in place of a conversation.
    ...(typeof search.room === 'string' && search.room !== '' ? { room: search.room } : {}),
    // `m`: the `seq` of a message to bring into view (a search result).
    ...(typeof search.m === 'string' && /^\d{1,18}$/.test(search.m) ? { m: search.m } : {}),
  }),
  loader: () => load(ChatPage, ChatNav),
  wrapInSuspense: true,
  component: ChatPage,
});

const settings = createRoute({
  getParentRoute: () => root,
  path: '/settings',
  beforeLoad: () => {
    throw redirect({ to: '/settings/$section', params: { section: 'general' } });
  },
});

/**
 * The settings, one layout for every page under /settings (tabs and administration alike). It stays mounted from a
 * tab to an administration page, so the left menu keeps its scroll and what is typed in the search; the child routes
 * only guard, redirect and preload, and the page reads their params.
 */
const settingsLayout = createRoute({
  getParentRoute: () => root,
  id: 'settings-layout',
  wrapInSuspense: true,
  component: function SettingsLayout() {
    const params = useParams({ strict: false }) as { section?: string; page?: string };
    const hash = useRouterState({ select: (state) => state.location.hash });
    const pathname = useRouterState({ select: (state) => state.location.pathname });
    if (pathname.replace(/\/$/, '') === '/settings/security/journal')
      return <SettingsPage section="security" sub="journal" />;
    if (params.page !== undefined) return <SettingsPage section="system" admin={adminSection(params.page)} />;
    const found = params.section ? resolveSection(params.section) : null;
    return found ? <SettingsPage section={found.tab} part={found.part ?? (hash as PartId)} /> : null;
  },
});

const settingsSection = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/$section',
  beforeLoad: ({ params, location }) => {
    if (params.section === 'admin') {
      throw redirect({ to: '/settings/admin/$page', params: { page: firstAdminSection } });
    }
    const found = resolveSection(params.section);
    if (!found) throw redirect({ to: '/settings/$section', params: { section: 'general' } });
    // The notifications were a page of « Courrier » until they got their own tab.
    if (params.section === 'mail' && location.hash === 'notifications') {
      throw redirect({ to: '/settings/$section', params: { section: 'notifications' } });
    }
    // So was « Mes données », of « Comptes ».
    if (params.section === 'accounts' && location.hash === 'data') {
      throw redirect({ to: '/settings/$section', params: { section: 'security' }, hash: 'data' });
    }
    const legacy = legacySections[params.section];
    // `/settings/rules` and the like: the page is now stacked in a tab, whose address carries it as a hash.
    if (legacy?.redirect) {
      throw redirect({ to: '/settings/$section', params: { section: legacy.tab }, hash: legacy.part });
    }
  },
  loader: () => load(SettingsPage),
  wrapInSuspense: true,
  component: () => null,
});

const help = createRoute({
  getParentRoute: () => root,
  path: '/help',
  loader: () => load(HelpPage),
  wrapInSuspense: true,
  component: HelpPage,
});
const about = createRoute({
  getParentRoute: () => root,
  path: '/about',
  beforeLoad: () => {
    throw redirect({ to: '/settings/$section', params: { section: 'about' } });
  },
});
/** The security log, a page of the Security tab with its own address and a way back. */
const settingsJournal = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/security/journal',
  loader: () => load(SettingsPage),
  component: () => null,
});

/** A page of the administration, in the settings: the server refuses its routes to anyone but an admin. */
const settingsAdmin = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/admin/$page',
  beforeLoad: ({ params }) => {
    const page = adminSection(params.page);
    if (page !== params.page) throw redirect({ to: '/settings/admin/$page', params: { page } });
  },
  loader: () => load(SettingsPage, AdminPage),
  wrapInSuspense: true,
  component: () => null,
});

// The administration was a page of its own: its addresses open the same page in the settings.
const admin = createRoute({
  getParentRoute: () => root,
  path: '/admin',
  beforeLoad: () => {
    throw redirect({ to: '/settings/admin/$page', params: { page: firstAdminSection } });
  },
});

const adminPage = createRoute({
  getParentRoute: () => root,
  path: '/admin/$section',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/settings/admin/$page', params: { page: adminSection(params.section) } });
  },
});

/** État de la synchronisation. `?account=<id>`: the account to bring into view (from a dot or a notice). */
const status = createRoute({
  getParentRoute: () => root,
  path: '/status',
  validateSearch: (raw: Record<string, unknown>): { account?: string } =>
    typeof raw.account === 'string' && raw.account ? { account: raw.account } : {},
  loader: () => load(StatusPage),
  wrapInSuspense: true,
  component: function Status() {
    const { account } = status.useSearch();
    return <StatusPage key={account ?? ''} focus={account} />;
  },
});

/** Any other path: the 404 page, in the Shell like every page of the app (the sign-in pages sit outside it). */
const notFound = createRoute({ getParentRoute: () => root, path: '$', component: NotFound });

export const routeTree = top.addChildren([
  root.addChildren([
    index,
    mail,
    mailSnoozed,
    mailLabel,
    mailPromotions,
    mailScheduled,
    mailNewsletters,
    mailAttachments,
    mailFolder,
    calendar,
    contacts,
    chat,
    settings,
    settingsLayout.addChildren([settingsSection, settingsJournal, settingsAdmin]),
    help,
    about,
    admin,
    adminPage,
    status,
    notFound,
  ]),
  composeWindow,
  login,
  register,
  forgot,
  reset,
]);

export function makeRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    defaultPreload: false,
    defaultNotFoundComponent: NotFound,
    defaultErrorComponent: ({ error }) => <ErrorView error={error} />,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
