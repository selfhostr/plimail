// Queries and mutations of the bots of the team chat (specs/api/chat-bots.md). The `bots` event of `/ws` reads the
// list again (packages/client/src/cache.ts). An older server has no such route: 404, no retry, no bots.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { conversationsKey } from './api.ts';

export type { ChatBot, ChatBotCommand, ChatBotStatus } from '@plimail/contract';

export const botsKey = ['chat.bots'] as const;

export function useBots(enabled: boolean) {
  return useQuery({
    queryKey: botsKey,
    queryFn: ({ signal }) => api.call(route('chat.bots'), {}, { signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
    // A server without bots answers 404: the next conversation does not ask again.
    retryOnMount: false,
  });
}

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: botsKey });
    // The bot channel appears with the first bot.
    void qc.invalidateQueries({ queryKey: conversationsKey });
  };
}

export function useCreateBot() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: { name: string; prefix: string }) => api.call(route('chat.createBot'), { body }),
    onSuccess: refresh,
  });
}

export function useSetBotEnabled() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.call(route('chat.updateBot'), { params: { id }, body: { enabled } }),
    onSuccess: refresh,
  });
}

export function useRenewBotToken() {
  return useMutation({
    mutationFn: (id: string) => api.call(route('chat.renewBotToken'), { params: { id } }),
  });
}

export function useDeleteBot() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: string) => api.call(route('chat.deleteBot'), { params: { id } }),
    onSuccess: refresh,
  });
}
