import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  type RouterHistory,
  redirect,
  useRouter,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { RouterProvider as AriaRouterProvider } from 'react-aria-components';
import { isAdminSectionId } from '../admin/strings.ts';
import { FirstRun } from '../onboarding/FirstRun.tsx';
import { AboutPage } from '../pages/AboutPage.tsx';
import { ErrorView } from '../pages/ErrorView.tsx';
import { HelpPage } from '../pages/HelpPage.tsx';
import { NotFound } from '../pages/NotFound.tsx';
import { parseAgendaSearch } from '../screens/calendar/week.ts';
import { AttachmentsScreen } from '../screens/mail/actions/AttachmentsScreen.tsx';
import { CATEGORY_IDS } from '../screens/mail/actions/categories.ts';
import { useOpenByMessageId } from '../screens/mail/byMessageId.ts';
import { MailScreen } from '../screens/mail/MailScreen.tsx';
import { ScheduledScreen } from '../screens/mail/ScheduledScreen.tsx';
import { useCalendarView } from '../settings/calendar/calendarPrefs.ts';
import { isSectionId } from '../settings/sections.tsx';
import { Shell } from '../shell/Shell.tsx';
import { StatusPage } from '../syncstatus/StatusPage.tsx';
import { Gate } from './Gate.tsx';

// Mail is the first screen: it ships in the entry. The others are their own chunks, loaded by the route
// before it renders (`loader`), and fetched ahead once the app is idle (`preloadScreens`).
const CalendarScreen = lazyRouteComponent(() => import('../screens/calendar/Calendar.tsx'), 'CalendarScreen');
const ContactsPage = lazyRouteComponent(() => import('../screens/contacts/ContactsPage.tsx'), 'ContactsPage');
const TasksPage = lazyRouteComponent(() => import('../screens/tasks/TasksPage.tsx'), 'TasksPage');
const SettingsPage = lazyRouteComponent(() => import('../settings/SettingsPage.tsx'), 'SettingsPage');
const AdminPage = lazyRouteComponent(() => import('../admin/AdminPage.tsx'), 'AdminPage');
const screens = [CalendarScreen, ContactsPage, TasksPage, SettingsPage, AdminPage];

/** Fetches the code of every screen but mail, for a first visit without a wait. */
export function preloadScreens(): Promise<unknown> {
  return Promise.all(screens.map((s) => s.preload?.()));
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

const root = createRootRoute({
  component: () => (
    <AriaRouter>
      <Gate>
        <FirstRun>
          <Shell />
        </FirstRun>
      </Gate>
    </AriaRouter>
  ),
});

const index = createRoute({
  getParentRoute: () => root,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/mail' });
  },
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

const mailScheduled = createRoute({
  getParentRoute: () => root,
  path: '/mail/scheduled',
  component: ScheduledScreen,
});

const mailAttachments = createRoute({
  getParentRoute: () => root,
  path: '/mail/attachments',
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
  loader: () => CalendarScreen.preload?.(),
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
  ): { group?: string; c?: string; new?: true; import?: true } => ({
    ...(typeof raw.group === 'string' && raw.group ? { group: raw.group } : {}),
    ...(typeof raw.c === 'string' && raw.c ? { c: raw.c } : {}),
    // `?new=1` opens the new-contact form, `?import=1` the import dialog: the targets of the sidebar button and the palette.
    ...(raw.new === '1' || raw.new === 1 || raw.new === true ? { new: true as const } : {}),
    ...(raw.import === '1' || raw.import === 1 || raw.import === true ? { import: true as const } : {}),
  }),
  loader: () => ContactsPage.preload?.(),
  wrapInSuspense: true,
  component: function Contacts() {
    return <ContactsPage search={contacts.useSearch()} />;
  },
});

const tasks = createRoute({
  getParentRoute: () => root,
  path: '/tasks',
  // `?list=` is a view (`today`, `planned`, `mail`, `all`) or the id of a task list; `?task=` the open task.
  validateSearch: (search: Record<string, unknown>): { list?: string; task?: string } => ({
    ...(typeof search.list === 'string' && search.list !== '' ? { list: search.list } : {}),
    ...(typeof search.task === 'string' && search.task !== '' ? { task: search.task } : {}),
  }),
  loader: () => TasksPage.preload?.(),
  wrapInSuspense: true,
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
  loader: () => SettingsPage.preload?.(),
  wrapInSuspense: true,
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
  loader: () => AdminPage.preload?.(),
  wrapInSuspense: true,
  component: function AdminSection() {
    const { section } = adminSection.useParams();
    return isAdminSectionId(section) ? <AdminPage section={section} /> : null;
  },
});

/** État de la synchronisation. `?account=<id>`: the account to bring into view (from a dot or a notice). */
const status = createRoute({
  getParentRoute: () => root,
  path: '/status',
  validateSearch: (raw: Record<string, unknown>): { account?: string } =>
    typeof raw.account === 'string' && raw.account ? { account: raw.account } : {},
  component: function Status() {
    const { account } = status.useSearch();
    return <StatusPage key={account ?? ''} focus={account} />;
  },
});

export const routeTree = root.addChildren([
  index,
  mail,
  mailSnoozed,
  mailScheduled,
  mailAttachments,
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
  status,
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
