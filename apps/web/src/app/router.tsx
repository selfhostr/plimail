import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  redirect,
  useRouter,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { RouterProvider as AriaRouterProvider } from 'react-aria-components';
import { AdminPage } from '../admin/AdminPage.tsx';
import { isAdminSectionId } from '../admin/strings.ts';
import { FirstRun } from '../onboarding/FirstRun.tsx';
import { AboutPage } from '../pages/AboutPage.tsx';
import { ErrorView } from '../pages/ErrorView.tsx';
import { HelpPage } from '../pages/HelpPage.tsx';
import { NotFound } from '../pages/NotFound.tsx';
import { AuthWatcher } from '../screens/auth/AuthWatcher.tsx';
import { LoginPage } from '../screens/auth/LoginPage.tsx';
import { ForgotPage, ResetPage } from '../screens/auth/RecoveryPages.tsx';
import { RegisterPage } from '../screens/auth/RegisterPage.tsx';
import { validateLoginSearch } from '../screens/auth/session.ts';
import { CalendarScreen } from '../screens/calendar/Calendar.tsx';
import { parseAgendaSearch } from '../screens/calendar/week.ts';
import { ContactsPage } from '../screens/contacts/ContactsPage.tsx';
import { MailScreen } from '../screens/mail/MailScreen.tsx';
import { TasksPage } from '../screens/tasks/TasksPage.tsx';
import { useCalendarView } from '../settings/calendar/calendarPrefs.ts';
import { SettingsPage } from '../settings/SettingsPage.tsx';
import { isSectionId } from '../settings/sections.tsx';
import { Shell } from '../shell/Shell.tsx';
import { Gate } from './Gate.tsx';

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

const top = createRootRoute({
  component: () => (
    <AriaRouter>
      <AuthWatcher />
      <Outlet />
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

const login = createRoute({
  getParentRoute: () => top,
  path: '/login',
  validateSearch: validateLoginSearch,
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
  component: () => <RegisterPage />,
});

const forgot = createRoute({ getParentRoute: () => top, path: '/forgot', component: () => <ForgotPage /> });

const reset = createRoute({ getParentRoute: () => top, path: '/reset', component: () => <ResetPage /> });

/** `?m=<id>`: the open message. `?q=<text>`: the search shown in the list. Anything else is dropped. */
function mailSearch(search: Record<string, unknown>): { m?: string; q?: string; acc?: string } {
  const q = typeof search.q === 'string' ? search.q.trim() : '';
  return {
    ...(typeof search.m === 'string' && search.m ? { m: search.m } : {}),
    ...(q ? { q } : {}),
    // `?acc=` is the account a search is limited to; it means nothing without a search.
    ...(q && typeof search.acc === 'string' && search.acc ? { acc: search.acc } : {}),
  };
}

/** "Toutes les boîtes": the INBOX of every account in the unified view. */
const mail = createRoute({
  getParentRoute: () => root,
  path: '/mail',
  validateSearch: mailSearch,
  component: function UnifiedMail() {
    const { m, q, acc } = mail.useSearch();
    return <MailScreen key="unified" scope={{ folder: 'INBOX' }} openId={m} q={q} acc={acc} />;
  },
});

const mailFolder = createRoute({
  getParentRoute: () => root,
  path: '/mail/$account/$folder',
  validateSearch: mailSearch,
  component: function MailFolder() {
    const { account, folder } = mailFolder.useParams();
    const { m, q, acc } = mailFolder.useSearch();
    // A new folder starts afresh: no open thread, no cursor from the previous one.
    return (
      <MailScreen
        key={`${account}/${folder}`}
        scope={{ accountId: account, folder }}
        openId={m}
        q={q}
        acc={acc}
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
  component: function Calendar() {
    const view = useCalendarView();
    return <CalendarScreen zone={view.zone} firstDay={view.firstDay} />;
  },
});

const contacts = createRoute({
  getParentRoute: () => root,
  path: '/contacts',
  validateSearch: (raw: Record<string, unknown>): { group?: string; c?: string } => ({
    ...(typeof raw.group === 'string' && raw.group ? { group: raw.group } : {}),
    ...(typeof raw.c === 'string' && raw.c ? { c: raw.c } : {}),
  }),
  component: function Contacts() {
    return <ContactsPage search={contacts.useSearch()} />;
  },
});

const tasks = createRoute({
  getParentRoute: () => root,
  path: '/tasks',
  // `?list=` is a view (`today`, `planned`, `mail`, `all`) or the id of a task list.
  validateSearch: (search: Record<string, unknown>): { list?: string } =>
    typeof search.list === 'string' && search.list !== '' ? { list: search.list } : {},
  component: () => <TasksPage />,
});

const settings = createRoute({
  getParentRoute: () => root,
  path: '/settings',
  beforeLoad: () => {
    throw redirect({ to: '/settings/$section', params: { section: 'general' } });
  },
});

const settingsSection = createRoute({
  getParentRoute: () => root,
  path: '/settings/$section',
  beforeLoad: ({ params }) => {
    if (!isSectionId(params.section)) {
      throw redirect({ to: '/settings/$section', params: { section: 'general' } });
    }
  },
  component: function SettingsSection() {
    const { section } = settingsSection.useParams();
    return isSectionId(section) ? <SettingsPage section={section} /> : null;
  },
});

const help = createRoute({ getParentRoute: () => root, path: '/help', component: HelpPage });
const about = createRoute({ getParentRoute: () => root, path: '/about', component: AboutPage });
const admin = createRoute({
  getParentRoute: () => root,
  path: '/admin',
  beforeLoad: () => {
    throw redirect({ to: '/admin/$section', params: { section: 'users' } });
  },
});

const adminSection = createRoute({
  getParentRoute: () => root,
  path: '/admin/$section',
  beforeLoad: ({ params }) => {
    if (!isAdminSectionId(params.section)) {
      throw redirect({ to: '/admin/$section', params: { section: 'users' } });
    }
  },
  component: function AdminSection() {
    const { section } = adminSection.useParams();
    return isAdminSectionId(section) ? <AdminPage section={section} /> : null;
  },
});

/** Any other path: the 404 page, in the Shell like every page of the app (the sign-in pages sit outside it). */
const notFound = createRoute({ getParentRoute: () => root, path: '$', component: NotFound });

export const routeTree = top.addChildren([
  root.addChildren([
    index,
    mail,
    mailFolder,
    calendar,
    contacts,
    tasks,
    settings,
    settingsSection,
    help,
    about,
    admin,
    adminSection,
    notFound,
  ]),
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
