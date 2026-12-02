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

/** `/ws` accepts the connection and stays quiet; tests push events through it when they need to. */
export const live = ws.link(/\/ws$/);

export const handlers = [
  live.addEventListener('connection', () => {}),
  mock('auth.me', () => ({ user: fx.me })),
  mock('accounts.list', () => fx.accounts),
  mock('mail.unreadCounts', () => fx.unreadCounts),
  mock('mail.listFolders', ({ params }) => fx.folders[String(params.id)] ?? []),
  mock('calendar.listCalendars', () => fx.calendars),
  mock(
    'calendar.updateCalendar',
    ({ params }) => fx.calendars.find((c) => c.id === params.id) ?? fx.calendars[0],
  ),
  http.get(`*${contractRoute('calendar.listEvents').path}`, ({ request }) => {
    const q = new URL(request.url).searchParams;
    const from = new Date(q.get('from') ?? '');
    const to = new Date(q.get('to') ?? '');
    const zone = q.get('tz') ?? 'UTC';
    const hour = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' })
      .formatToParts(from)
      .find((p) => p.type === 'hour')?.value;
    // The agenda asks for whole weeks from midnight, the sidebar for the next days from the current hour.
    if (Number(hour) !== 0) return HttpResponse.json({ events: fx.upcomingEvents(new Date()) });
    const events = fx.mockupWeekEvents().filter((e) => new Date(e.start) < to && new Date(e.end) > from);
    return HttpResponse.json({ events });
  }),
];
