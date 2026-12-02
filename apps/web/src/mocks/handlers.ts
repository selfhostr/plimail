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

export const handlers = [
  ...tasksHandlers(),
  live.addEventListener('connection', () => {}),
  mock('auth.me', () => ({ user: fx.me })),
  mock('accounts.list', () => fx.accounts),
  mock('mail.unreadCounts', () => fx.unreadCounts),
  mock('mail.listFolders', ({ params }) => fx.folders[String(params.id)] ?? []),
  mock('calendar.listCalendars', () => fx.calendars),
  mock('calendar.listEvents', () => ({ events: fx.upcomingEvents(new Date()) })),
];
