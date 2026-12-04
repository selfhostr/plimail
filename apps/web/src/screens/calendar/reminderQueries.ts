import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import type { Reminder } from './reminders.ts';

/** Every reminder of an event, read when its form opens (the contract's event carries only the first). */
export function useEventReminders(eventId: string | undefined, recurrenceId: string | null = null) {
  return useQuery({
    queryKey: ['calendar.getEventReminders', { id: eventId, recurrenceId }],
    queryFn: ({ signal }) =>
      api.call(
        route('calendar.getEventReminders'),
        {
          params: { eventId: eventId as string },
          // An override of a series has its own reminders.
          query: recurrenceId ? { recurrenceId } : {},
        },
        { signal },
      ),
    enabled: !!eventId,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function useSetEventReminders() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      eventId: string;
      reminders: Reminder[];
      recurrenceId?: string | null;
      scope?: string;
    }) =>
      api.call(route('calendar.setEventReminders'), {
        params: { eventId: v.eventId },
        body: {
          reminders: v.reminders,
          ...(v.scope ? { scope: v.scope } : {}),
          ...(v.recurrenceId ? { recurrenceId: v.recurrenceId } : {}),
        },
      }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['calendar.getEventReminders'] });
      void client.invalidateQueries({ queryKey: ['calendar.dueReminders'] });
    },
  });
}

const DEFAULTS = ['calendar.listReminderDefaults'];

/** The default reminders of each calendar, by calendar id. */
export function useReminderDefaults() {
  return useQuery({
    queryKey: DEFAULTS,
    queryFn: ({ signal }) => api.call(route('calendar.listReminderDefaults'), {}, { signal }),
    select: (data) => new Map(data.defaults.map((d) => [d.calendarId, d.reminders as Reminder[]])),
    retry: false,
  });
}

export function useSetReminderDefaults() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { calendarId: string; reminders: Reminder[] }) =>
      api.call(route('calendar.setReminderDefaults'), {
        params: { id: v.calendarId },
        body: { reminders: v.reminders },
      }),
    onSettled: () => client.invalidateQueries({ queryKey: DEFAULTS }),
  });
}

/**
 * What is due soon: the server's list (`calendar.dueReminders`, every VALARM of every occurrence). When that route
 * fails, the events around now stand in for it with the one reminder they carry (`reminderMinutes`), so that a
 * server that is unwell does not leave the first reminder of every event silent.
 */
export function useReminderSources(now: Date) {
  const from = new Date(now.getTime() - 2 * 3_600_000);
  from.setMinutes(0, 0, 0);
  const to = new Date(from.getTime() + 3 * 86_400_000);
  const range = { from: from.toISOString(), to: to.toISOString() };
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const due = useQuery({
    queryKey: ['calendar.dueReminders', range],
    queryFn: ({ signal }) =>
      api.call(route('calendar.dueReminders'), { query: { ...range, tz } }, { signal }),
    // The window is 3 days wide and the page ticks every 15 s against it: the server's list only changes when
    // an event or a reminder does, and what the user edits here refetches it (`useSetEventReminders`).
    refetchInterval: 180_000,
    retry: false,
  });
  const events = useQuery({
    queryKey: ['calendar.listEvents', { ...range, tz: 'reminders' }],
    queryFn: ({ signal }) =>
      api.call(route('calendar.listEvents'), { query: { ...range, tz: 'UTC' } }, { signal }),
    enabled: due.isError,
    refetchInterval: 60_000,
    retry: false,
  });
  return { events: due.isError ? (events.data?.events ?? []) : [], due: due.data?.reminders ?? [] };
}
