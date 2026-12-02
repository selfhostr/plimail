import { IconCalendar, IconContacts, IconMail, IconTasks } from '@plimail/ui';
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
import { Placeholder } from '../screens/Placeholder.tsx';
import { SettingsPage } from '../settings/SettingsPage.tsx';
import { isSectionId } from '../settings/sections.tsx';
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
