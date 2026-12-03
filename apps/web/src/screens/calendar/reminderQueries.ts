import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { remRoutes } from './localRoutes.ts';
import type { Reminder } from './reminders.ts';

/** Every reminder of an event, read when its form opens (the contract's event carries only the first). */
export function useEventReminders(eventId: string | undefined) {
  return useQuery({
    queryKey: ['calendar.getEventReminders', { id: eventId }],
    queryFn: ({ signal }) => api.call(remRoutes.get, { params: { eventId: eventId as string } }, { signal }),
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
      api.call(remRoutes.set, {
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
    queryFn: ({ signal }) => api.call(remRoutes.defaults, {}, { signal }),
    select: (data) => new Map(data.defaults.map((d) => [d.calendarId, d.reminders as Reminder[]])),
    retry: false,
  });
}

export function useSetReminderDefaults() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { calendarId: string; reminders: Reminder[] }) =>
      api.call(remRoutes.setDefaults, { params: { id: v.calendarId }, body: { reminders: v.reminders } }),
    onSettled: () => client.invalidateQueries({ queryKey: DEFAULTS }),
  });
}

/** What can be due soon: the events around now (their first reminder is in the contract), and the server's list. */
export function useReminderSources(now: Date) {
  const from = new Date(now.getTime() - 2 * 3_600_000);
  from.setMinutes(0, 0, 0);
  const to = new Date(from.getTime() + 3 * 86_400_000);
  const range = { from: from.toISOString(), to: to.toISOString() };
  const events = useQuery({
    queryKey: ['calendar.listEvents', { ...range, tz: 'reminders' }],
    queryFn: ({ signal }) =>
      api.call(route('calendar.listEvents'), { query: { ...range, tz: 'UTC' } }, { signal }),
    refetchInterval: 60_000,
    retry: false,
  });
  const due = useQuery({
    queryKey: ['calendar.dueReminders', range],
    queryFn: ({ signal }) => api.call(remRoutes.due, { query: range }, { signal }),
    refetchInterval: 60_000,
    retry: false,
  });
  return { events: events.data?.events ?? [], due: due.data?.reminders ?? [] };
}
