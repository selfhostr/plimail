import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Calendar } from '../../app/api.ts';
import { weekRange } from './layout.ts';

/** The occurrences of the week starting on `monday`, read in `zone`. */
export function useWeekEvents(monday: Date, zone: string) {
  const query = { ...weekRange(monday, zone), tz: zone };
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
