import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Calendar, type Occurrence } from '../../app/api.ts';
import { currentLanguage } from '../../i18n/core.ts';
import type { EventCreation } from './create.ts';
import type { CreateBody, Scope, UpdateBody } from './draft.ts';
import { rangeOf } from './layout.ts';

/** The occurrences of the `days` days from `first`, read in `zone`. */
export function useRangeEvents(first: Date, days: number, zone: string) {
  const query = { ...rangeOf(first, days, zone), tz: zone };
  return useQuery({
    queryKey: ['calendar.listEvents', query],
    queryFn: ({ signal }) => api.call(route('calendar.listEvents'), { query }, { signal }),
  });
}

/** Shows or hides a calendar on the server, so the choice follows the user to other devices. */
export function useSetCalendarVisible() {
  const client = useQueryClient();
  const key = ['calendar.listCalendars'];
  return useMutation({
    mutationFn: ({ id, visible }: { id: string; visible: boolean }) =>
      api.call(route('calendar.updateCalendar'), { params: { id }, body: { visible } }),
    onMutate: async ({ id, visible }) => {
      await client.cancelQueries({ queryKey: key });
      const before = client.getQueryData<Calendar[]>(key);
      client.setQueryData<Calendar[]>(key, (list) => list?.map((c) => (c.id === id ? { ...c, visible } : c)));
      return { before };
    },
    onError: (_err, _vars, ctx) => client.setQueryData(key, ctx?.before),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}

const EVENTS = ['calendar.listEvents'];

/** After any write the events are read again (and the upcoming list in the left column of the mail). */
function refetchEvents(client: ReturnType<typeof useQueryClient>) {
  // The reminders due soon come from the same events: an edit moves them too.
  void client.invalidateQueries({ queryKey: ['calendar.dueReminders'] });
  return client.invalidateQueries({ queryKey: EVENTS });
}

export function useCreateEvent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ creation, body }: { creation: EventCreation; body: CreateBody }) => creation.save(body),
    onSettled: () => refetchEvents(client),
  });
}

export function useUpdateEvent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, body }: { eventId: string; body: UpdateBody }) =>
      api.call(route('calendar.updateEvent'), { params: { eventId }, body }),
    onSettled: () => refetchEvents(client),
  });
}

type Cached = [readonly unknown[], { events: Occurrence[] } | undefined][];

/** Dragging an event: the grid shows it at its new place at once, and goes back if the server refuses. */
export function useMoveEvent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, body }: { eventId: string; body: UpdateBody }) =>
      api.call(route('calendar.updateEvent'), { params: { eventId }, body }),
    onMutate: async ({ eventId, body }) => {
      await client.cancelQueries({ queryKey: EVENTS });
      const before: Cached = client.getQueriesData<{ events: Occurrence[] }>({ queryKey: EVENTS });
      const { start, end, recurrenceId } = body;
      if (start && end) {
        client.setQueriesData<{ events: Occurrence[] }>(
          { queryKey: EVENTS },
          (data) =>
            data && {
              events: data.events.map((e) =>
                e.eventId === eventId && (body.scope !== 'this' || e.recurrenceId === (recurrenceId ?? null))
                  ? { ...e, start, end }
                  : e,
              ),
            },
        );
      }
      return { before };
    },
    onError: (_err, _vars, ctx) => {
      for (const [key, data] of ctx?.before ?? []) client.setQueryData(key, data);
    },
    onSettled: () => refetchEvents(client),
  });
}

export function useDeleteEvent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      eventId,
      scope,
      recurrenceId,
    }: {
      eventId: string;
      scope: Scope;
      recurrenceId: string | null;
    }) =>
      api.call(route('calendar.deleteEvent'), {
        params: { eventId },
        query: { scope, ...(scope !== 'all' && recurrenceId ? { recurrenceId } : {}) },
        body: { lang: currentLanguage() },
      }),
    onSettled: () => refetchEvents(client),
  });
}

export function useReplyEvent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      eventId,
      status,
      zone,
    }: {
      eventId: string;
      status: 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';
      zone: string;
    }) =>
      api.call(route('calendar.replyEvent'), {
        params: { eventId },
        body: { status, lang: currentLanguage(), timezone: zone },
      }),
    onSettled: () => refetchEvents(client),
  });
}

/** Search over the events of the visible calendars; the route wants two characters at least. */
export function useEventSearch(q: string, zone: string) {
  const text = q.trim();
  return useQuery({
    queryKey: ['calendar.searchEvents', { q: text, tz: zone }],
    queryFn: ({ signal }) =>
      api.call(route('calendar.searchEvents'), { query: { q: text, tz: zone } }, { signal }),
    enabled: text.length >= 2,
    staleTime: 15_000,
    retry: false,
  });
}
