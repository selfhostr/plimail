// The creation of an event, wherever it is asked (the form, « Dupliquer », the assistant): made once however many times
// it is sent (app/createOnce.ts), and brought to what was written last when an earlier try made it.
import { ApiError, type CallResult, type RouteById, route } from '@plimail/client';
import type { QueryClient } from '@tanstack/react-query';
import { api, type Calendar } from '../../app/api.ts';
import { CreateOnce, keyHeaders } from '../../app/createOnce.ts';
import { currentLanguage } from '../../i18n/core.ts';
import type { CreateBody, UpdateBody } from './draft.ts';

export type MadeEvent = Omit<CallResult<RouteById<'calendar.createEvent'>>, 'ok'>;
export type EventCreation = CreateOnce<CreateBody, MadeEvent>;

/** Every field: what the event says is not known. The guests only if it may have some, or is given some. */
function updateOf(wanted: CreateBody, tried: readonly CreateBody[]): UpdateBody {
  const { attendees, ...rest } = wanted;
  const guests = [wanted, ...tried].some((b) => b.attendees?.length);
  return {
    ...rest,
    location: wanted.location ?? null,
    description: wanted.description ?? null,
    recurrence: wanted.recurrence ?? null,
    reminderMinutes: wanted.reminderMinutes ?? null,
    color: wanted.color ?? null,
    ...(guests ? { attendees: attendees ?? [] } : {}),
    scope: 'all',
  };
}

export function newEventCreation(client: QueryClient): EventCreation {
  const accountOf = (id: string) =>
    client.getQueryData<Calendar[]>(['calendar.listCalendars'])?.find((c) => c.id === id)?.accountId;
  return new CreateOnce<CreateBody, MadeEvent>({
    create: (body, key) => api.call(route('calendar.createEvent'), { body }, keyHeaders(key)),
    idOf: (made) => made.eventId,
    update: async ({ id: eventId, tried }, wanted) => {
      try {
        const body = updateOf(wanted, tried);
        return { ...(await api.call(route('calendar.updateEvent'), { params: { eventId }, body })), eventId };
      } catch (err) {
        // The server moves no event to another account: it says so with a 400 that has no code.
        const account = accountOf(wanted.calendarId);
        const moved = tried.some((b) => accountOf(b.calendarId) !== account);
        if (moved && err instanceof ApiError && err.status === 400 && !err.code) return 'elsewhere';
        throw err;
      }
    },
    remove: ({ id: eventId }) =>
      api.call(route('calendar.deleteEvent'), {
        params: { eventId },
        query: { scope: 'all' },
        body: { lang: currentLanguage() },
      }),
  });
}
