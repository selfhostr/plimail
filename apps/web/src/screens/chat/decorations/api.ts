// The caller's choice (specs/api/chat-decorations.md). What everyone wears is in the member lists
// (`ChatMember.decoration`) and in the directory (`store.ts`).
import { route } from '@plimail/client';
import type { ChatDecorationId } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../app/api.ts';

/** Wears `decoration` (null: none) at once; the lists and the directory are read again. */
export function useWearDecoration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (decoration: ChatDecorationId | null) =>
      api.call(route('chat.wearDecoration'), { body: { decoration } }),
    onSuccess: () => {
      for (const key of [
        'chat.members',
        'chat.conversationMembers',
        'chat.conversations',
        'chat.decorationDirectory',
      ])
        void qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

/**
 * The decorations worn in the organisation, the wearers the caller does not know of included (an external person sees
 * those as « taken », with no name). The same query as the directory of the avatars: the `profile` event reads it
 * again, so an open picker follows who takes and frees a decoration.
 */
export function useTakenDecorations(): ReadonlySet<ChatDecorationId> {
  const directory = useQuery({
    queryKey: ['chat.decorationDirectory'],
    queryFn: ({ signal }) => api.call(route('chat.decorationDirectory'), {}, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return new Set(directory.data?.taken ?? directory.data?.entries.map((e) => e.decoration) ?? []);
}
