import { IconCalendar, IconContacts, IconSettings, IconTasks } from '@plimail/ui';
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
import { MailScreen } from '../screens/mail/MailScreen.tsx';
import { Placeholder } from '../screens/Placeholder.tsx';
import { Shell } from '../shell/Shell.tsx';
import { t } from '../strings.ts';
import { Gate } from './Gate.tsx';

/** Lets React Aria links (`href`) navigate through the router instead of reloading the page. */
function AriaRouter({ children }: { children: ReactNode }) {
  const router = useRouter();
  return (
    <AriaRouterProvider
      navigate={(href) => void router.navigate({ to: href as never })}
      useHref={(href) => router.buildLocation({ to: href as never }).href}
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

/** `?m=<id>`: the open message. Anything else in the query is dropped. */
function mailSearch(search: Record<string, unknown>): { m?: string } {
  return typeof search.m === 'string' && search.m ? { m: search.m } : {};
}

/** "Toutes les boîtes": the INBOX of every account in the unified view. */
const mail = createRoute({
  getParentRoute: () => root,
  path: '/mail',
  validateSearch: mailSearch,
  component: function UnifiedMail() {
    const { m } = mail.useSearch();
    return <MailScreen key="unified" scope={{ folder: 'INBOX' }} openId={m} />;
  },
});

const mailFolder = createRoute({
  getParentRoute: () => root,
  path: '/mail/$account/$folder',
  validateSearch: mailSearch,
  component: function MailFolder() {
    const { account, folder } = mailFolder.useParams();
    const { m } = mailFolder.useSearch();
    // A new folder starts afresh: no open thread, no cursor from the previous one.
    return <MailScreen key={`${account}/${folder}`} scope={{ accountId: account, folder }} openId={m} />;
  },
});

const calendar = createRoute({
  getParentRoute: () => root,
  path: '/calendar',
  component: () => <Placeholder title={t.calendar} icon={<IconCalendar />} />,
});

const contacts = createRoute({
  getParentRoute: () => root,
  path: '/contacts',
  component: () => <Placeholder title={t.contacts} icon={<IconContacts />} />,
});

const tasks = createRoute({
  getParentRoute: () => root,
  path: '/tasks',
  component: () => <Placeholder title={t.tasks} icon={<IconTasks />} />,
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
