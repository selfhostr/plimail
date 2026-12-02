// MSW handlers built from contract routes: the path and method come from the route, so a moved route moves
// its mock too.
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http, ws } from 'msw';
import * as fx from './fixtures.ts';
import { settingsHandlers } from './settings/index.ts';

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

/** The preferences the mock server holds: a PATCH changes them, so a reload shows what was saved. */
let preferences: Record<string, unknown> = { ...fx.preferences };
/** The bodies of the PATCH requests it received, oldest first. */
export const preferencePatches: Record<string, unknown>[] = [];
export function resetPreferences() {
  preferences = { ...fx.preferences };
  preferencePatches.length = 0;
}

export const handlers = [
  // First: the settings sections keep state (an added account shows in the list), so they answer first.
  ...settingsHandlers,
  live.addEventListener('connection', () => {}),
  mock('auth.me', () => ({ user: fx.me })),
  mock('auth.getPreferences', () => preferences),
  http.patch(`*${contractRoute('auth.patchPreferences').path}`, async ({ request }) => {
    const patch = (await request.json()) as Record<string, unknown>;
    preferencePatches.push(patch);
    preferences = { ...preferences, ...patch };
    return HttpResponse.json({ ok: true });
  }),
  mock('accounts.list', () => fx.accounts),
  mock('mail.unreadCounts', () => fx.unreadCounts),
  mock('mail.listFolders', ({ params }) => fx.folders[String(params.id)] ?? []),
  mock('calendar.listCalendars', () => fx.calendars),
  mock('calendar.listEvents', () => ({ events: fx.upcomingEvents(new Date()) })),
];
