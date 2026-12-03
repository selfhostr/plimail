import { route } from '@plimail/client';
import type { RequestHandler } from 'msw';
import * as fx from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

type Cal = (typeof fx.calendars)[number];

// Its own calendars, not the app fixture's (another screen's tests shape those).
const RADICALE = '00000000-0000-4000-8000-0000000049ab';
const NEXTCLOUD = '00000000-0000-4000-8000-0000000049aa';

function cal(
  n: number,
  accountId: string,
  accountName: string,
  name: string,
  color: string,
  extra: Partial<Cal> = {},
): Cal {
  return {
    ...(fx.calendars[0] as Cal),
    id: `00000000-0000-4000-8000-0000000059${String(n).padStart(2, '0')}`,
    accountId,
    accountName,
    name,
    serverName: name,
    displayName: null,
    ignored: false,
    visible: true,
    readOnly: false,
    color,
    ...extra,
  };
}

const seed = (): Cal[] => [
  cal(1, RADICALE, 'Radicale', 'Perso', '#4b6bff'),
  cal(2, RADICALE, 'Radicale', 'Travail', '#2fd17c'),
  cal(3, NEXTCLOUD, 'Nextcloud', 'Famille', '#e5a23b', { readOnly: true }),
];

/** The calendars the mock server holds; a PATCH changes them. */
export const calendarMock = {
  calendars: seed(),
  patches: [] as { id: string; patch: Record<string, unknown> }[],
};

export const calendarHandlers: RequestHandler[] = [
  mockRoute(route('calendar.listCalendars'), ({ request }) => {
    const all = new URL(request.url).searchParams.get('all') === '1';
    return calendarMock.calendars.filter((cal) => all || !cal.ignored);
  }),
  mockRoute(route('calendar.updateCalendar'), async ({ params, request }) => {
    const cal = calendarMock.calendars.find((x) => x.id === String(params.id));
    if (!cal) return fail(404, 'Calendar not found');
    const patch = await body<Record<string, unknown>>(request);
    calendarMock.patches.push({ id: cal.id, patch });
    Object.assign(cal, patch);
    cal.name = cal.displayName ?? cal.serverName;
    return cal;
  }),
];

/** Puts the mock state back as it was (between tests). */
export function resetCalendarMocks() {
  calendarMock.calendars = seed();
  calendarMock.patches.length = 0;
}
