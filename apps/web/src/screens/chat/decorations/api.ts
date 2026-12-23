// The caller's choice (specs/api/chat-decorations.md). What everyone wears is in the member lists
// (`ChatMember.decoration`) and in the directory (`store.ts`).
import { route } from '@plimail/client';
import type { ChatDecorationId } from '@plimail/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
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
