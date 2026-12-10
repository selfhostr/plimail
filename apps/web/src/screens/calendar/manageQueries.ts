import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { calRoutes } from './localRoutes.ts';

const KEY = ['calendar.listCalendars'];

function useRefresh() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: KEY });
    void client.invalidateQueries({ queryKey: ['calendar.listEvents'] });
  };
}

/** Renames, recolors or hides a calendar. */
export function useEditCalendar() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string;
      displayName?: string | null;
      color?: string;
      ignored?: boolean;
    }) => api.call(route('calendar.updateCalendar'), { params: { id }, body }),
    onSettled: refresh,
  });
}

export function useCreateCalendar() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: { accountId: string; name: string; color?: string }) =>
      api.call(calRoutes.createCalendar, { body }),
    onSettled: refresh,
  });
}

export function useDeleteCalendar() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: string) => api.call(calRoutes.deleteCalendar, { params: { id } }),
    onSettled: refresh,
  });
}

export function useSubscribeIcs() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: { url: string; name?: string; color?: string }) =>
      api.call(route('calendar.subscribeIcs'), { body }),
    onSettled: refresh,
  });
}
