// MSW handlers built from contract routes: the path and method come from the route, so a moved route moves
// its mock too.
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http, ws } from 'msw';
import { messageByMessageId, taskRoutes } from '../screens/tasks/contract.ts';
import * as fx from './fixtures.ts';
import * as tasksFx from './tasksFixtures.ts';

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

function tasksHandlers() {
  const path = (r: { path: string }) => `*${r.path}`;
  const echo = (body: unknown, status = 200) => HttpResponse.json(body as never, { status });
  const missing = () => HttpResponse.json({ error: 'Not found' }, { status: 404 });
  return [
    http.get(path(taskRoutes.listLists), () => echo({ lists: tasksFx.lists, errors: [] })),
    http.get(path(taskRoutes.listTasks), ({ params }) => {
      const list = tasksFx.lists.find((l) => l.id === params.id);
      return list ? echo({ tasks: tasksFx.tasksOfList(list.id), invalid: 0 }) : missing();
    }),
    http.post(path(taskRoutes.createTask), async ({ params, request }) => {
      const body = (await request.json()) as { summary: string; due?: never };
      return echo(tasksFx.addTask(String(params.id), body.summary, body.due ?? null), 201);
    }),
    http.put(path(taskRoutes.updateTask), async ({ params, request }) => {
      const { etag: _etag, ...patch } = (await request.json()) as Record<string, unknown>;
      const task = tasksFx.updateTask(String(params.id), patch);
      return task ? echo(task) : missing();
    }),
    http.post(path(taskRoutes.completeTask), ({ params }) => {
      const task = tasksFx.updateTask(String(params.id), {
        status: 'COMPLETED',
        completed: new Date().toISOString(),
      });
      return task ? echo({ ...task, advanced: false }) : missing();
    }),
    http.get(path(messageByMessageId), ({ request }) => {
      const found = tasksFx.mailLookup(new URL(request.url).searchParams.get('messageId') ?? '');
      return found ? echo(found) : missing();
    }),
  ];
}

/** Calendar writes and searches, enough for the agenda to be driven by hand against the fixtures. */
function calendarWriteHandlers() {
  const path = (id: RouteId) => `*${contractRoute(id).path}`;
  return [
    http.post(path('calendar.createEvent'), () => HttpResponse.json({ ok: true, eventId: fx.id(6900) })),
    http.patch(path('calendar.updateEvent'), () => HttpResponse.json({ ok: true })),
    http.delete(path('calendar.deleteEvent'), () => HttpResponse.json({ ok: true })),
    http.post(path('calendar.replyEvent'), () => HttpResponse.json({ ok: true })),
    http.get(path('search.contacts'), ({ request }) => {
      const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
      const contacts = [
        { name: 'Sophie Martin', email: 'sophie@example.org' },
        { name: 'Marc Dubois', email: 'marc@example.org' },
      ].filter((c) => c.name.toLowerCase().includes(q) || c.email.includes(q));
      return HttpResponse.json({ contacts });
    }),
    http.get(path('calendar.searchEvents'), ({ request }) => {
      const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
      const events = fx
        .mockupWeekEvents()
        .filter((e) => e.summary.toLowerCase().includes(q))
        .map((e) => ({ ...e, upcoming: true }));
      return HttpResponse.json({ events, truncated: false });
    }),
  ];
}

export const handlers = [
  ...calendarWriteHandlers(),
  ...tasksHandlers(),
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
