import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
  redirect,
  useRouter,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { RouterProvider as AriaRouterProvider } from 'react-aria-components';
import { CalendarScreen } from '../screens/calendar/Calendar.tsx';
import { ContactsPage } from '../screens/contacts/ContactsPage.tsx';
import { AttachmentsScreen } from '../screens/mail/actions/AttachmentsScreen.tsx';
import { CATEGORY_IDS } from '../screens/mail/actions/categories.ts';
import { MailScreen } from '../screens/mail/MailScreen.tsx';
import { ScheduledScreen } from '../screens/mail/ScheduledScreen.tsx';
import { TasksPage } from '../screens/tasks/TasksPage.tsx';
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

const root = createRootRoute({
  component: () => (
    <AriaRouter>
      <Gate>
        <Shell />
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
function mailSearch(search: Record<string, unknown>): { m?: string; q?: string; cat?: string } {
  const q = typeof search.q === 'string' ? search.q.trim() : '';
  return {
    ...(typeof search.m === 'string' && search.m ? { m: search.m } : {}),
    ...(q ? { q } : {}),
    // `?cat=`: one of the five categories, whatever the server stored.
    ...(typeof search.cat === 'string' && CATEGORY_IDS.includes(search.cat as never)
      ? { cat: search.cat }
      : {}),
  };
}

/** "Toutes les boîtes": the INBOX of every account in the unified view. */
const mail = createRoute({
  getParentRoute: () => root,
  path: '/mail',
  validateSearch: mailSearch,
  component: function UnifiedMail() {
    const { m, q, cat } = mail.useSearch();
    return <MailScreen key="unified" scope={{ folder: 'INBOX' }} openId={m} q={q} cat={cat} />;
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
    const { m, q, cat } = mailFolder.useSearch();
    // A new folder starts afresh: no open thread, no cursor from the previous one.
    return (
      <MailScreen
        key={`${account}/${folder}`}
        scope={{ accountId: account, folder }}
        openId={m}
        q={q}
        cat={cat}
      />
    );
  },
});

const calendar = createRoute({
  getParentRoute: () => root,
  path: '/calendar',
  // `week` is any day of the week to show, as YYYY-MM-DD; anything else means this week.
  validateSearch: (search: Record<string, unknown>): { week?: string } =>
    typeof search.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(search.week) ? { week: search.week } : {},
  component: () => <CalendarScreen />,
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
]);

export function makeRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history, defaultPreload: false });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
