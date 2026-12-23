// What the shell needs of the chat before the chat screen has loaded: whether the user is in an organisation
// (the Discussions icon) and how many messages are unread (its badge). Kept apart from api.ts so the main
// bundle does not carry the chat's queries and the contract's chat schemas.
import { route } from '@plimail/client';
import type { ChatDecorationId } from '@plimail/contract';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../app/api.ts';

export const meKey = ['chat.me'] as const;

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

/** Unread messages over every conversation of the user (`unreadTotal` of chat.me): the badge of the Discussions icon of the rail. */
export function useChatUnread(): number {
  return useChatMe().data?.unreadTotal ?? 0;
}

/** The decorations the server has images for (chat.me): null when it has none, and nothing of them shows. */
export function useDecorationsFeature(): {
  version: string;
  available: ReadonlySet<ChatDecorationId>;
} | null {
  const feature = useChatMe().data?.features.decorations;
  return feature ? { version: feature.version, available: new Set(feature.available) } : null;
}

/** True once `chat.me` says the user is in an organisation. */
export function useChatEnabled(): boolean {
  return !!useChatMe().data?.org;
}
