// MSW handlers built from contract routes: the path and method come from the route, so a moved route moves
// its mock too.
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http, ws } from 'msw';
import * as fx from './fixtures.ts';

type Resolver = (info: { params: Record<string, string | readonly string[] | undefined> }) => unknown;

export function mock(id: RouteId, resolve: Resolver, status = 200) {
  const r = contractRoute(id);
  const method = r.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  return http[method](`*${r.path}`, ({ params }) =>
    HttpResponse.json(resolve({ params }) as never, { status }),
  );
}

/**
 * `/ws` accepts the connection, says `connected` as the hub does, then stays quiet; tests push events
 * through it when they need to. A page that sets `window.__mockWsDown` before it loads has every connection
 * closed at once instead (the "Reconnexion…" banner in Playwright).
 */
export const live = ws.link(/\/ws$/);

export const handlers = [
  live.addEventListener('connection', ({ client }) => {
    if ((globalThis as { __mockWsDown?: boolean }).__mockWsDown) client.close(3000, 'down');
    else client.send(JSON.stringify({ type: 'connected' }));
  }),
  mock('auth.me', () => ({ user: fx.me })),
  mock('accounts.list', () => fx.accounts),
  mock('mail.unreadCounts', () => fx.unreadCounts),
  mock('mail.listFolders', ({ params }) => fx.folders[String(params.id)] ?? []),
  mock('calendar.listCalendars', () => fx.calendars),
  mock('calendar.listEvents', () => ({ events: fx.upcomingEvents(new Date()) })),
];
