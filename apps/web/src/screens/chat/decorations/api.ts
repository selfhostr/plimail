// Queries of the decorations (specs/api/chat-decorations.md). The member lists carry the decoration worn
// (`ChatMember.decoration`); these are the caller's own choices and what is still locked.
import { route } from '@plimail/client';
import type { ChatDecorationId, ChatDecorations } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../app/api.ts';

export const decorationsKey = ['chat.decorations'] as const;

export function useDecorations(enabled = true) {
  return useQuery({
    queryKey: decorationsKey,
    queryFn: ({ signal }) => api.call(route('chat.decorations'), {}, { signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** What changed for others: the lists that carry `decoration` are read again. */
function useListsChanged() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['chat.members'] });
    void qc.invalidateQueries({ queryKey: ['chat.conversationMembers'] });
    void qc.invalidateQueries({ queryKey: ['chat.conversations'] });
  };
}

/** Wears `decoration` (null: none) at once; the server refuses one that is not unlocked. */
export function useWearDecoration() {
  const qc = useQueryClient();
  const changed = useListsChanged();
  return useMutation({
    mutationFn: (decoration: ChatDecorationId | null) =>
      api.call(route('chat.wearDecoration'), { body: { decoration } }),
    onSuccess: (state: ChatDecorations) => {
      qc.setQueryData(decorationsKey, state);
      changed();
    },
  });
}

/** The app opened: counts the day and says what is new. */
export function useDecorationVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.call(route('chat.decorationsVisit')),
    onSuccess: (state: ChatDecorations) => qc.setQueryData(decorationsKey, state),
  });
}

export function useDecorationsSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.call(route('chat.decorationsSeen')),
    onSuccess: () => {
      qc.setQueryData(decorationsKey, (old: ChatDecorations | undefined) =>
        old ? { ...old, fresh: null } : old,
      );
    },
  });
}
