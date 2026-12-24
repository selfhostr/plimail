import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { shRoutes } from './localRoutes.ts';

export function useShares(calendarId: string) {
  return useQuery({
    queryKey: ['calendar.listShares', { id: calendarId }],
    queryFn: ({ signal }) => api.call(shRoutes.list, { params: { id: calendarId } }, { signal }),
    retry: false,
  });
}

function useRefresh(calendarId: string) {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ['calendar.listShares', { id: calendarId }] });
}

export function useAddShare(calendarId: string) {
  const refresh = useRefresh(calendarId);
  return useMutation({
    mutationFn: (body: { email: string; permission: 'read' | 'write' }) =>
      api.call(shRoutes.add, { params: { id: calendarId }, body }),
    onSettled: refresh,
  });
}

export function useUpdateShare(calendarId: string) {
  const refresh = useRefresh(calendarId);
  return useMutation({
    mutationFn: (v: { shareId: string; permission: 'read' | 'write'; toNewHolder?: boolean }) =>
      api.call(shRoutes.update, {
        params: { id: calendarId, shareId: v.shareId },
        body: { permission: v.permission, ...(v.toNewHolder ? { toNewHolder: true } : {}) },
      }),
    onSettled: refresh,
  });
}

export function useRemoveShare(calendarId: string) {
  const refresh = useRefresh(calendarId);
  return useMutation({
    mutationFn: (shareId: string) => api.call(shRoutes.remove, { params: { id: calendarId, shareId } }),
    onSettled: refresh,
  });
}

export function useCreatePublicLink(calendarId: string) {
  const refresh = useRefresh(calendarId);
  return useMutation({
    mutationFn: () => api.call(shRoutes.createLink, { params: { id: calendarId } }),
    onSettled: refresh,
  });
}

export function useRevokePublicLink(calendarId: string) {
  const refresh = useRefresh(calendarId);
  return useMutation({
    mutationFn: () => api.call(shRoutes.revokeLink, { params: { id: calendarId } }),
    onSettled: refresh,
  });
}

/** The account of the instance with the whole address typed (the server matches nothing less). */
export function useShareTargets(q: string) {
  const text = q.trim();
  return useQuery({
    queryKey: ['calendar.shareTargets', { q: text }],
    queryFn: ({ signal }) => api.call(shRoutes.targets, { query: { q: text } }, { signal }),
    enabled: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text),
    staleTime: 15_000,
    retry: false,
  });
}

const SHARED = ['calendar.listSharedWithMe'];

export function useSharedWithMe() {
  return useQuery({
    queryKey: SHARED,
    queryFn: ({ signal }) => api.call(shRoutes.sharedWithMe, {}, { signal }),
    retry: false,
  });
}

export function useAnswerShare() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; accept: boolean }) =>
      api.call(shRoutes.answer, { params: { id: v.id }, body: { accept: v.accept } }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: SHARED });
      void client.invalidateQueries({ queryKey: ['calendar.listCalendars'] });
      void client.invalidateQueries({ queryKey: ['calendar.listEvents'] });
    },
  });
}

export function useLeaveShare() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.call(shRoutes.leave, { params: { id } }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: SHARED });
      void client.invalidateQueries({ queryKey: ['calendar.listCalendars'] });
      void client.invalidateQueries({ queryKey: ['calendar.listEvents'] });
    },
  });
}
