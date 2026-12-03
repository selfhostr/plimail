import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { recRoutes, type SeriesExceptionT } from './localRoutes.ts';
import type { WireRule } from './recurrence.ts';

/** What the server can do with recurrence beyond the contract; nothing until it says so (a 404 is "nothing"). */
export function useRecurrenceSupport() {
  const query = useQuery({
    queryKey: ['calendar.recurrenceSupport'],
    queryFn: ({ signal }) => api.call(recRoutes.support, {}, { signal }),
    staleTime: 600_000,
    retry: false,
  });
  return query.data ?? { rules: false, following: false, exceptions: false };
}

/** The full rule of a series, and its exceptions. */
export function useEventRecurrence(eventId: string | undefined) {
  return useQuery({
    queryKey: ['calendar.getEventRecurrence', { id: eventId }],
    queryFn: ({ signal }) => api.call(recRoutes.get, { params: { eventId: eventId as string } }, { signal }),
    enabled: !!eventId,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function useSetEventRecurrence() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      eventId: string;
      rule: WireRule | null;
      scope?: string;
      recurrenceId?: string | null;
    }) =>
      api.call(recRoutes.set, {
        params: { eventId: v.eventId },
        body: {
          rule: v.rule,
          ...(v.scope ? { scope: v.scope } : {}),
          ...(v.recurrenceId ? { recurrenceId: v.recurrenceId } : {}),
        },
      }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['calendar.listEvents'] });
      void client.invalidateQueries({ queryKey: ['calendar.getEventRecurrence'] });
    },
  });
}

/** The exceptions of several series at once (the list view), by event id; nothing when the server has none to say. */
export function useSeriesExceptions(eventIds: string[], enabled: boolean): Map<string, SeriesExceptionT[]> {
  const results = useQueries({
    queries: eventIds.map((id) => ({
      queryKey: ['calendar.getEventRecurrence', { id, list: true }],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(recRoutes.get, { params: { eventId: id } }, { signal }),
      enabled,
      staleTime: 60_000,
      retry: false,
    })),
  });
  const out = new Map<string, SeriesExceptionT[]>();
  eventIds.forEach((id, i) => {
    const data = results[i]?.data;
    if (data) out.set(id, data.exceptions);
  });
  return out;
}
