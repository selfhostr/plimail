// Queries and mutations of the team chat (specs/api/chat.md). Keys start with the contract route id, so the `chat`
// event of `/ws` (packages/client/src/cache.ts) finds them: a new message is written into the open history, the
// counters are read again.
import { type CallResult, type RouteById, route } from '@plimail/client';
import {
  CHAT_ATTACHMENTS_MAX,
  type ChatAttachment,
  type ChatMessage,
  type ChatPresence,
  type ChatPresenceStatus,
} from '@plimail/contract';
import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api } from '../../app/api.ts';

export type {
  ChatAttachment,
  ChatConversation,
  ChatGif,
  ChatMember,
  ChatMessage,
  ChatPresence,
  ChatPresenceSettings,
  ChatPresenceStatus,
  ChatReaction,
} from '@plimail/contract';

export type ChatMe = CallResult<RouteById<'chat.me'>>;
export type MessagesPage = CallResult<RouteById<'chat.messages'>>;

export const PAGE_SIZE = 50;

export const meKey = ['chat.me'] as const;
export const conversationsKey = ['chat.conversations'] as const;
export const membersKey = ['chat.members'] as const;
export const teamsKey = ['chat.teams'] as const;
export const messagesKey = (id: string) => ['chat.messages', { id }] as const;
export const conversationMembersKey = (id: string) => ['chat.conversationMembers', { id }] as const;
export const presenceKey = ['chat.presence'] as const;
export const presenceSettingsKey = ['chat.presenceSettings'] as const;
export const profilesKey = ['chat.profiles'] as const;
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

/** Unread messages over every conversation of the user (`unreadTotal` of chat.me): the badge of the app switcher. */
export function useChatUnread(): number {
  return useChatMe().data?.unreadTotal ?? 0;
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
    mutationFn: (v: { text: string; attachmentIds?: string[] }) =>
      api.call(route('chat.send'), {
        params: { id },
        body: { text: v.text, ...(v.attachmentIds?.length ? { attachmentIds: v.attachmentIds } : {}) },
      }),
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
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: conversationsKey });
      void qc.invalidateQueries({ queryKey: meKey });
    },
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

/** What the server offers: GIF search (a provider key is set) and the largest file. */
export function useChatFeatures() {
  const features = useChatMe().data?.features;
  return {
    gifs: features?.gifs ?? false,
    maxAttachmentBytes: features?.maxAttachmentBytes ?? 0,
    maxAttachments: CHAT_ATTACHMENTS_MAX,
  };
}

type History = { pages: MessagesPage[]; pageParams: unknown[] };

/** Rewrites one message of the cached history of a conversation (nothing cached: left alone). */
export function patchMessage(
  qc: QueryClient,
  conversationId: string,
  messageId: string,
  patch: (m: ChatMessage) => ChatMessage,
) {
  qc.setQueryData(messagesKey(conversationId), (old: History | undefined) => {
    if (!old) return old;
    return {
      ...old,
      pages: old.pages.map((p) => ({
        ...p,
        messages: p.messages.map((m) => (m.id === messageId ? patch(m) : m)),
      })),
    };
  });
}

export type UploadError = 'too_large' | 'type' | 'limit' | 'rate' | 'conversation' | 'other';

/** A file that could not be uploaded: `kind` says why, for the text shown to the user. */
export class UploadFailure extends Error {
  readonly kind: UploadError;
  constructor(kind: UploadError) {
    super(`chat upload failed: ${kind}`);
    this.kind = kind;
  }
}

/**
 * Uploads `file` to a conversation (chat.uploadAttachment: the raw bytes, the name in `X-Filename`). It is a
 * plain XHR rather than `api.call` because only an XHR reports the progress of what it sends.
 */
export function uploadAttachment(
  conversationId: string,
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<ChatAttachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/chat/conversations/${encodeURIComponent(conversationId)}/attachments`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-Requested-With', 'Plimail');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new UploadFailure('other'));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    xhr.onload = () => {
      if (xhr.status === 201) {
        try {
          const out = JSON.parse(xhr.responseText) as { attachment?: ChatAttachment };
          if (out.attachment) return resolve(out.attachment);
        } catch {
          // falls through to `other`
        }
        return reject(new UploadFailure('other'));
      }
      const kind: UploadError =
        xhr.status === 413
          ? 'too_large'
          : xhr.status === 415
            ? 'type'
            : xhr.status === 409
              ? 'limit'
              : xhr.status === 429
                ? 'rate'
                : xhr.status === 404
                  ? 'conversation'
                  : 'other';
      reject(new UploadFailure(kind));
    };
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

/** A file taken off the composer before it is sent: the server drops it (only its uploader could see it). */
export function useDeleteAttachment(conversationId: string) {
  return useMutation({
    mutationFn: (attachmentId: string) =>
      api.call(route('chat.deleteAttachment'), { params: { id: conversationId, attachmentId } }),
  });
}

/** Puts the caller's emoji on a message, or takes it off; the answer is the message's reactions as now stored. */
export function useReact(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { messageId: string; emoji: string; add: boolean }) =>
      api.call(v.add ? route('chat.addReaction') : route('chat.removeReaction'), {
        params: { id: conversationId, messageId: v.messageId, emoji: v.emoji },
      }),
    onSuccess: ({ reactions }, v) =>
      patchMessage(qc, conversationId, v.messageId, (m) => ({ ...m, reactions })),
  });
}

/** Messages matching `q` over every conversation of the caller, newest first. Off under the server's minimum. */
export function useChatSearch(q: string, enabled: boolean) {
  return useQuery({
    queryKey: ['chat.search', { q }],
    queryFn: ({ signal }) => api.call(route('chat.search'), { query: { q, limit: '20' } }, { signal }),
    enabled,
    staleTime: 30_000,
  });
}

/** GIF search through the server's proxy: trending when `q` is empty. */
export function useGifSearch(q: string, enabled: boolean) {
  return useQuery({
    queryKey: ['chat.gifSearch', { q }],
    queryFn: ({ signal }) =>
      api.call(route('chat.gifSearch'), { query: { ...(q ? { q } : {}), limit: '24' } }, { signal }),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** What every member of the organisation shows (online, away, do-not-disturb, offline). */
export function usePresence(enabled = true) {
  return useQuery({
    queryKey: presenceKey,
    queryFn: ({ signal }) => api.call(route('chat.presence'), {}, { signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** The status of `userId` by id: the shown presence, else what `chat.members` says (online or not). */
export function statusOf(
  presence: readonly ChatPresence[] | undefined,
  userId: string,
  online?: boolean,
): ChatPresenceStatus | null {
  const p = presence?.find((x) => x.userId === userId);
  if (p) return p.status;
  return online === undefined ? null : online ? 'online' : 'offline';
}

export function usePresenceSettings() {
  return useQuery({
    queryKey: presenceSettingsKey,
    queryFn: ({ signal }) => api.call(route('chat.presenceSettings'), {}, { signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useUpdatePresenceSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { status?: ChatPresenceStatus | null; calendarDnd?: boolean }) =>
      api.call(route('chat.updatePresenceSettings'), { body }),
    onSuccess: (settings) => {
      qc.setQueryData(presenceSettingsKey, settings);
      qc.setQueryData(presenceKey, (old: { presence: ChatPresence[] } | undefined) => {
        if (!old) return old;
        const rest = old.presence.filter((p) => p.userId !== settings.effective.userId);
        return { presence: [...rest, settings.effective] };
      });
    },
  });
}

/** The chat photo of each member who has one (never the account's: there is none). */
export function useProfiles(enabled = true) {
  return useQuery({
    queryKey: profilesKey,
    queryFn: ({ signal }) => api.call(route('chat.profiles'), {}, { signal }),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** The photo of `userId`, or null. */
export function usePhotoUrl(userId: string | undefined): string | null {
  const profiles = useProfiles().data?.profiles;
  return (userId && profiles?.find((p) => p.userId === userId)?.photoUrl) || null;
}

export type PhotoError = 'too_large' | 'type' | 'rate' | 'busy' | 'other';

export class PhotoFailure extends Error {
  readonly kind: PhotoError;
  constructor(kind: PhotoError) {
    super(`chat photo failed: ${kind}`);
    this.kind = kind;
  }
}

/** PUT of the raw image (chat.uploadPhoto); the server resizes it. */
export function useUploadPhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (image: Blob) => {
      let res: Response;
      try {
        res = await fetch('/api/chat/profile/photo', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': image.type,
            'X-Requested-With': 'Plimail',
            Accept: 'application/json',
          },
          body: image,
        });
      } catch {
        throw new PhotoFailure('other');
      }
      if (res.status !== 200)
        throw new PhotoFailure(
          res.status === 413
            ? 'too_large'
            : res.status === 415
              ? 'type'
              : res.status === 429
                ? 'rate'
                : res.status === 503
                  ? 'busy'
                  : 'other',
        );
      return (await res.json()) as { profile: { userId: string; photoUrl: string | null } };
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: profilesKey }),
  });
}

export function useDeletePhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.call(route('chat.deletePhoto')),
    onSuccess: () => void qc.invalidateQueries({ queryKey: profilesKey }),
  });
}
