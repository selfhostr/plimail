import { IconContacts, IconMail, IconSettings } from '@plimail/ui';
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
import { parseAgendaSearch } from '../screens/calendar/week.ts';
import { Placeholder } from '../screens/Placeholder.tsx';
import { TasksPage } from '../screens/tasks/TasksPage.tsx';
import { Shell } from '../shell/Shell.tsx';
import { t } from '../strings.ts';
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

const mail = createRoute({
  getParentRoute: () => root,
  path: '/mail',
  component: () => <Placeholder title={t.mail} icon={<IconMail />} />,
});

const mailFolder = createRoute({
  getParentRoute: () => root,
  path: '/mail/$accountId/$folder',
  component: function MailFolder() {
    const { folder } = mailFolder.useParams();
    return <Placeholder title={folder} icon={<IconMail />} />;
  },
});

const calendar = createRoute({
  getParentRoute: () => root,
  path: '/calendar',
  // `week` is any day of the period to show, as YYYY-MM-DD (today when absent); `view` is `day` or `month`
  // (the week when absent); `new` asks for the new event form.
  validateSearch: parseAgendaSearch,
  component: () => <CalendarScreen />,
});

const contacts = createRoute({
  getParentRoute: () => root,
  path: '/contacts',
  component: () => <Placeholder title={t.contacts} icon={<IconContacts />} />,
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
  component: () => <Placeholder title={t.settings} icon={<IconSettings />} />,
});

export const routeTree = root.addChildren([index, mail, mailFolder, calendar, contacts, tasks, settings]);

export function makeRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history, defaultPreload: false });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
