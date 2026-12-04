import { Suspense } from 'react';
import { AttachmentsScreen, CalendarScreen, ContactsPage, ScheduledScreen, TasksPage } from '../app/lazy.ts';
import { MailScreen } from '../screens/mail/MailScreen.tsx';
import { useCalendarView } from './calendar/calendarPrefs.ts';

/** The first `key=value` of the address's search, as the route would have validated it. */
function pick(params: URLSearchParams, key: string): string | undefined {
  return params.get(key) || undefined;
}

/**
 * The view behind the settings window, drawn again from its address: the screens read their own route, so the
 * one under /settings/… is given what it needs as props. It is inert, only there to be seen through the dim.
 */
export function Backdrop({ href }: { href: string }) {
  const view = useCalendarView();
  const url = new URL(href, 'http://plimail.invalid');
  const parts = url.pathname.split('/').filter(Boolean);
  const params = url.searchParams;
  let screen: React.ReactNode;
  if (parts[0] === 'calendar') screen = <CalendarScreen zone={view.zone} firstDay={view.firstDay} />;
  else if (parts[0] === 'contacts')
    screen = (
      <ContactsPage
        search={{
          ...(pick(params, 'group') ? { group: pick(params, 'group') } : {}),
          ...(pick(params, 'book') ? { book: pick(params, 'book') } : {}),
          ...(pick(params, 'c') ? { c: pick(params, 'c') } : {}),
        }}
      />
    );
  else if (parts[0] === 'tasks') screen = <TasksPage />;
  else if (parts[0] === 'mail' && parts[1] === 'scheduled') screen = <ScheduledScreen />;
  else if (parts[0] === 'mail' && parts[1] === 'attachments') screen = <AttachmentsScreen />;
  else if (parts[0] === 'mail' && parts[1] === 'snoozed')
    screen = (
      <MailScreen key="snoozed" scope={{ folder: 'Snoozed', snoozed: true }} openId={pick(params, 'm')} />
    );
  else if (parts[0] === 'mail' && parts[1] && parts[2])
    screen = (
      <MailScreen
        key={`${parts[1]}/${parts[2]}`}
        scope={{ accountId: decodeURIComponent(parts[1]), folder: decodeURIComponent(parts[2]) }}
        openId={pick(params, 'm')}
        q={pick(params, 'q')}
      />
    );
  else
    screen = (
      <MailScreen
        key="unified"
        scope={{ folder: 'INBOX' }}
        openId={pick(params, 'm')}
        q={pick(params, 'q')}
      />
    );
  return (
    <div inert aria-hidden="true" data-settings-backdrop="" style={{ display: 'contents' }}>
      <Suspense fallback={null}>{screen}</Suspense>
    </div>
  );
}
