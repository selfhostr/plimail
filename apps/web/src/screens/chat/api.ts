// Queries and mutations of the team chat (specs/api/chat.md). Keys start with the contract route id, so the `chat`
// event of `/ws` (packages/client/src/cache.ts) finds them: a new message is written into the open history, the
// counters are read again.
import { type CallResult, type RouteById, route } from '@plimail/client';
import type { ChatMessage } from '@plimail/contract';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';

export type { ChatConversation, ChatMember, ChatMessage } from '@plimail/contract';

export type ChatMe = CallResult<RouteById<'chat.me'>>;
export type MessagesPage = CallResult<RouteById<'chat.messages'>>;

export const PAGE_SIZE = 50;

export const meKey = ['chat.me'] as const;
export const conversationsKey = ['chat.conversations'] as const;
export const membersKey = ['chat.members'] as const;
export const teamsKey = ['chat.teams'] as const;
export const messagesKey = (id: string) => ['chat.messages', { id }] as const;
export const conversationMembersKey = (id: string) => ['chat.conversationMembers', { id }] as const;
export const webhooksKey = (id: string) => ['chat.webhooks', { id }] as const;

/** Whether the user is in an organisation: the chat exists for them only then. */
export function useChatMe() {
  return useQuery({
    queryKey: meKey,
    queryFn: ({ signal }) => api.call(route('chat.me'), {}, { signal }),
    staleTime: 5 * 60_000,
    // A server without the chat (an older version) answers 404: no chat, and no retry.
    retry: false,
  });
}

/** True once `chat.me` says the user is in an organisation. */
export function useChatEnabled(): boolean {
  return !!useChatMe().data?.org;
}

export function useConversations(enabled = true) {
  return useQuery({
    queryKey: conversationsKey,
    queryFn: ({ signal }) => api.call(route('chat.conversations'), {}, { signal }),
    enabled,
  });
}

export function useMembers(enabled = true) {
  return useQuery({
    queryKey: membersKey,
    queryFn: ({ signal }) => api.call(route('chat.members'), {}, { signal }),
    enabled,
  });
}

export function useTeams(enabled: boolean) {
  return useQuery({
    queryKey: teamsKey,
    queryFn: ({ signal }) => api.call(route('chat.teams'), {}, { signal }),
    enabled,
  });
}

export function useConversationMembers(id: string) {
  return useQuery({
    queryKey: conversationMembersKey(id),
    queryFn: ({ signal }) => api.call(route('chat.conversationMembers'), { params: { id } }, { signal }),
  });
}

export function useWebhooks(id: string, enabled: boolean) {
  return useQuery({
    queryKey: webhooksKey(id),
    queryFn: ({ signal }) => api.call(route('chat.webhooks'), { params: { id } }, { signal }),
    enabled,
  });
}

/** The history, newest page first; `fetchNextPage` reads the page before the oldest one shown. */
export function useMessages(id: string) {
  return useInfiniteQuery({
    queryKey: messagesKey(id),
    queryFn: ({ signal, pageParam }) =>
      api.call(
        route('chat.messages'),
        {
          params: { id },
          query: { limit: String(PAGE_SIZE), ...(pageParam ? { before: pageParam } : {}) },
        },
        { signal },
      ),
    initialPageParam: '' as string,
    getNextPageParam: (last: MessagesPage) => (last.hasMore ? last.messages[0]?.seq : undefined),
    // Messages arrive by the socket; a reconnect reads everything again.
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The pages of the history as one list, oldest first. */
export function flatten(pages: readonly MessagesPage[] | undefined): ChatMessage[] {
  if (!pages) return [];
  return [...pages].reverse().flatMap((p) => p.messages);
}

export function useSend(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (text: string) => api.call(route('chat.send'), { params: { id }, body: { text } }),
    onSuccess: ({ message }) => {
      qc.setQueryData(
        messagesKey(id),
        (old: { pages: MessagesPage[]; pageParams: unknown[] } | undefined) => {
          if (!old?.pages.length) return old;
          if (old.pages.some((p) => p.messages.some((m) => m.id === message.id))) return old;
          const [first, ...rest] = old.pages;
          return { ...old, pages: [{ ...first, messages: [...(first?.messages ?? []), message] }, ...rest] };
        },
      );
      void qc.invalidateQueries({ queryKey: conversationsKey });
    },
  });
}

/** The read mark moved: the counters read again once the server has it. */
export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; seq: string }) =>
      api.call(route('chat.markRead'), { params: { id: v.id }, body: { seq: v.seq } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: conversationsKey }),
  });
}

export function useOpenDirect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.call(route('chat.openDirect'), { body: { userId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: conversationsKey }),
  });
}

/** After a change to a team: the list, the teams and their members. */
function useTeamInvalidate() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: conversationsKey });
    void qc.invalidateQueries({ queryKey: teamsKey });
    void qc.invalidateQueries({ queryKey: ['chat.conversationMembers'] });
  };
}

export function useSaveTeam() {
  const done = useTeamInvalidate();
  return useMutation({
    mutationFn: (v: { id?: string; name: string; memberIds: string[] }) =>
      v.id
        ? api.call(route('chat.updateTeam'), {
            params: { id: v.id },
            body: { name: v.name, memberIds: v.memberIds },
          })
        : api.call(route('chat.createTeam'), { body: { name: v.name, memberIds: v.memberIds } }),
    onSuccess: done,
  });
}

export function useDeleteTeam() {
  const done = useTeamInvalidate();
  return useMutation({
    mutationFn: (id: string) => api.call(route('chat.deleteTeam'), { params: { id } }),
    onSuccess: done,
  });
}

export function useCreateWebhook(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.call(route('chat.createWebhook'), { params: { id }, body: { name } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: webhooksKey(id) }),
  });
}

export function useRevokeWebhook(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (webhookId: string) => api.call(route('chat.revokeWebhook'), { params: { id, webhookId } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: webhooksKey(id) }),
  });
}
