// MSW handlers built from contract routes: the path and method come from the route, so a moved route moves
// its mock too.
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http, ws } from 'msw';
import { bookRoutes } from '../screens/contacts/routes.ts';
import * as cx from './contactsFixtures.ts';
import * as fx from './fixtures.ts';

type Resolver = (info: { params: Record<string, string | readonly string[] | undefined> }) => unknown;

export function mock(id: RouteId, resolve: Resolver, status = 200) {
  const r = contractRoute(id);
  const method = r.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  return http[method](`*${r.path}`, ({ params }) =>
    HttpResponse.json(resolve({ params }) as never, { status }),
  );
}

/** `/ws` accepts the connection and stays quiet; tests push events through it when they need to. */
export const live = ws.link(/\/ws$/);

type Local = (typeof bookRoutes)[keyof typeof bookRoutes];

/** Mocks a route that is not in the contract yet (see `screens/contacts/routes.ts`), same shape as `mock`. */
export function mockLocal(r: Local, resolve: Resolver, status = 200) {
  const method = r.method.toLowerCase() as 'get' | 'put';
  return http[method](`*${r.path}`, ({ params }) =>
    HttpResponse.json(resolve({ params }) as never, { status }),
  );
}

export const handlers = [
  live.addEventListener('connection', () => {}),
  mock('auth.me', () => ({ user: fx.me })),
  mock('accounts.list', () => fx.accounts),
  mock('mail.unreadCounts', () => fx.unreadCounts),
  mock('mail.listFolders', ({ params }) => fx.folders[String(params.id)] ?? []),
  mock('calendar.listCalendars', () => fx.calendars),
  mock('calendar.listEvents', () => ({ events: fx.upcomingEvents(new Date()) })),
  mockLocal(bookRoutes.list, () => cx.books),
  mockLocal(bookRoutes.listContacts, () => ({ contacts: cx.contacts, truncated: false })),
  mockLocal(bookRoutes.getContact, ({ params }) => cx.detailOf(String(params.id))),
];
