// Queries and mutations of the team chat (specs/api/chat.md). Keys start with the contract route id, so the `chat`
// event of `/ws` (packages/client/src/cache.ts) finds them: a new message is written into the open history, the
// counters are read again.
import {
  appendChatMessage,
  type CallResult,
  type RouteById,
  replaceChatMessage,
  route,
  setChatMemberStatus,
} from '@plimail/client';
import {
  CHAT_ATTACHMENTS_MAX,
  type ChatAttachment,
  type ChatMember,
  type ChatMessage,
  type ChatPresence,
  type ChatPresenceStatus,
  type ChatVoiceTranscript,
} from '@plimail/contract';
import {
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { meKey, useChatMe } from './me.ts';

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
export { meKey, useChatEnabled, useChatMe, useChatUnread } from './me.ts';

export type ChatMe = CallResult<RouteById<'chat.me'>>;
export type MessagesPage = CallResult<RouteById<'chat.messages'>>;

export const PAGE_SIZE = 50;

export const conversationsKey = ['chat.conversations'] as const;
export const membersKey = ['chat.members'] as const;
export const teamsKey = ['chat.teams'] as const;
/** The history of a conversation; with `around`, the view opened on a search result (a different cache entry). */
export const messagesKey = (id: string, around?: string) =>
  (around ? ['chat.messages', { id, around }] : ['chat.messages', { id }]) as readonly unknown[];
/** The posts list of a posts channel and one post with its replies. */
export const postsKey = (id: string) => ['chat.posts', { id }] as const;
export const postKey = (id: string, postId: string) => ['chat.post', { id, postId }] as const;
export const conversationMembersKey = (id: string) => ['chat.conversationMembers', { id }] as const;
export const presenceSettingsKey = ['chat.presenceSettings'] as const;
export const webhooksKey = (id: string) => ['chat.webhooks', { id }] as const;

export function useConversations(enabled = true) {
  return useQuery({
    queryKey: conversationsKey,
    queryFn: async ({ signal, client }) => {
      const data = await api.call(route('chat.conversations'), {}, { signal });
      // One that was there and is not any more (left or deleted here, on another device, or by someone else): what was
      // kept of it goes, so that it is not shown again if the conversation comes back.
      const before = client.getQueryData<CallResult<RouteById<'chat.conversations'>>>(conversationsKey);
      const now = new Set(data.conversations.map((c) => c.id));
      for (const c of before?.conversations ?? []) if (!now.has(c.id)) dropConversation(client, c.id);
      return data;
    },
    enabled,
  });
}

/** Forgets what was read of a conversation: its messages, posts, members and webhooks, and the search results. */
export function dropConversation(qc: QueryClient, id: string) {
  for (const name of [
    'chat.messages',
    'chat.posts',
    'chat.post',
    'chat.conversationMembers',
    'chat.webhooks',
  ])
    qc.removeQueries({ queryKey: [name, { id }] });
  qc.removeQueries({ queryKey: ['chat.search'] });
}

const membersQuery = {
  queryKey: membersKey,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.call(route('chat.members'), {}, { signal }),
  // Every avatar reads this list (photo and status are in it): the socket keeps it current.
  staleTime: 5 * 60_000,
};

export function useMembers(enabled = true) {
  return useQuery({ ...membersQuery, enabled });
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

type PageParam = { before: string } | { after: string } | { around: string } | Record<string, never>;

/**
 * The history, newest page first; `fetchNextPage` reads the page before the oldest one shown. With `around` (a
 * search result) the first page is the one centred on that `seq` (chat.messages `around`, one request instead of
 * reading the pages one by one); `fetchNextPage` still goes up, `fetchPreviousPage` reads the page after the
 * newest one shown.
 */
export function useMessages(id: string, around?: string) {
  return useInfiniteQuery({
    queryKey: messagesKey(id, around),
    queryFn: ({ signal, pageParam }) =>
      api.call(
        route('chat.messages'),
        { params: { id }, query: { limit: String(PAGE_SIZE), ...pageParam } },
        { signal },
      ),
    initialPageParam: (around ? { around } : {}) as PageParam,
    getNextPageParam: (last: MessagesPage): PageParam | undefined => {
      const first = last.messages[0];
      return (last.hasBefore ?? last.hasMore) && first ? { before: first.seq } : undefined;
    },
    getPreviousPageParam: (first: MessagesPage): PageParam | undefined => {
      const newest = first.messages.at(-1);
      return first.hasAfter && newest ? { after: newest.seq } : undefined;
    },
    // Messages arrive by the socket; a reconnect reads everything again. A view on a search result is read
    // again each time it opens and dropped when it closes.
    staleTime: around ? 0 : Number.POSITIVE_INFINITY,
    gcTime: around ? 0 : 5 * 60_000,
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
    mutationFn: (v: {
      text: string;
      attachmentIds?: string[];
      title?: string;
      parentId?: string;
      replyTo?: string;
    }) =>
      api.call(route('chat.send'), {
        params: { id },
        body: {
          text: v.text,
          ...(v.attachmentIds?.length ? { attachmentIds: v.attachmentIds } : {}),
          ...(v.title ? { title: v.title } : {}),
          ...(v.parentId ? { parentId: v.parentId } : {}),
          ...(v.replyTo ? { replyTo: v.replyTo } : {}),
        },
      }),
    onSuccess: ({ message }) => {
      qc.setQueriesData({ queryKey: messagesKey(id) }, (old: unknown) => appendChatMessage(old, message));
      void qc.invalidateQueries({ queryKey: conversationsKey });
      void qc.invalidateQueries({ queryKey: postsKey(id) });
      void qc.invalidateQueries({ queryKey: ['chat.post', { id }] });
    },
  });
}

/** The read mark moved: the counters read again once the server has it. */
export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; seq: string }) =>
      api.call(route('chat.markRead'), { params: { id: v.id }, body: { seq: v.seq } }),
    // Opened: the dot of a new channel goes at once.
    onMutate: ({ id }) => {
      qc.setQueryData<CallResult<RouteById<'chat.conversations'>>>(
        conversationsKey,
        (old) =>
          old && {
            conversations: old.conversations.map((c) =>
              c.id === id && c.isNew ? { ...c, isNew: false } : c,
            ),
          },
      );
    },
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

export type PostsPage = CallResult<RouteById<'chat.posts'>>;

/** The posts of a posts channel, newest activity first; the socket and a send read them again. */
export function usePosts(id: string) {
  return useInfiniteQuery({
    queryKey: postsKey(id),
    queryFn: ({ signal, pageParam }) =>
      api.call(
        route('chat.posts'),
        { params: { id }, query: { ...(pageParam ? { before: pageParam } : {}) } },
        { signal },
      ),
    initialPageParam: '' as string,
    getNextPageParam: (last: PostsPage): string | undefined =>
      last.hasMore ? last.posts.at(-1)?.lastActivityAt : undefined,
  });
}

/** One post and its replies. */
export function usePost(id: string, postId: string) {
  return useQuery({
    queryKey: postKey(id, postId),
    queryFn: ({ signal }) => api.call(route('chat.post'), { params: { id, postId } }, { signal }),
  });
}

export function useSaveTeam() {
  const done = useTeamInvalidate();
  return useMutation({
    mutationFn: (v: { id?: string; name: string; memberIds: string[]; posts?: boolean }) =>
      v.id
        ? api.call(route('chat.updateTeam'), {
            params: { id: v.id },
            body: { name: v.name, memberIds: v.memberIds, posts: v.posts ?? false },
          })
        : api.call(route('chat.createTeam'), {
            body: { name: v.name, memberIds: v.memberIds, posts: v.posts ?? false },
          }),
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
    voiceTranscription: features?.voiceTranscription ?? false,
  };
}

/** Rewrites one message in every cached history of a conversation (nothing cached: left alone). */
export function patchMessage(
  qc: QueryClient,
  conversationId: string,
  messageId: string,
  patch: (m: ChatMessage) => ChatMessage,
) {
  qc.setQueriesData({ queryKey: messagesKey(conversationId) }, (old: unknown) => {
    const d = old as { pages?: MessagesPage[] } | undefined;
    if (!d?.pages) return old;
    return {
      ...d,
      pages: d.pages.map((p) => ({
        ...p,
        messages: p.messages.map((m) => (m.id === messageId ? patch(m) : m)),
      })),
    };
  });
}

export type UploadError =
  | 'too_large'
  | 'type'
  | 'limit'
  | 'full'
  | 'rate'
  | 'busy'
  | 'conversation'
  | 'other';

/** A file that could not be uploaded: `kind` says why, for the text shown to the user. */
export class UploadFailure extends Error {
  readonly kind: UploadError;
  constructor(kind: UploadError) {
    super(`chat upload failed: ${kind}`);
    this.kind = kind;
  }
}

/** Which limit a 413 is about: the file's, the user's files not sent yet, or the room of their organisation. */
function tooLargeKind(answer: string): UploadError {
  try {
    const { code } = JSON.parse(answer) as { code?: string };
    if (code === 'chat_files_full') return 'full';
    if (code === 'chat_attachment_storage_full') return 'limit';
  } catch {
    // an answer of a proxy
  }
  return 'too_large';
}

/**
 * Uploads `file` to a conversation (chat.uploadAttachment: the raw bytes, the name in `X-Filename`). It is a
 * plain XHR rather than `api.call` because only an XHR reports the progress of what it sends.
 */
function sendFile(
  conversationId: string,
  file: File,
  onProgress: (fraction: number) => void,
  signal: AbortSignal | undefined,
  extraHeaders: Record<string, string>,
): Promise<ChatAttachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/chat/conversations/${encodeURIComponent(conversationId)}/attachments`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-Requested-With', 'Plimail');
    xhr.setRequestHeader('Accept', 'application/json');
    for (const [name, value] of Object.entries(extraHeaders)) xhr.setRequestHeader(name, value);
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
          ? tooLargeKind(xhr.responseText)
          : xhr.status === 415
            ? 'type'
            : xhr.status === 409
              ? 'limit'
              : xhr.status === 429 || xhr.status === 503
                ? xhr.status === 503
                  ? 'busy'
                  : 'rate'
                : xhr.status === 404
                  ? 'conversation'
                  : 'other';
      reject(new UploadFailure(kind));
    };
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

/** Files sent at once from this page; the next ones wait here. */
const UPLOADS_AT_ONCE = 4;
/** Tries of a file the server had no memory for: each has waited 8 s there. */
const UPLOAD_TRIES = 8;
let sending = 0;
const waiting: (() => void)[] = [];

/** Uploads a file (`sendFile`) in its turn, and again when the server had no room to receive it just then. */
export async function uploadAttachment(
  conversationId: string,
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
  /** More request headers: the `X-Voice-*` ones of a voice note. */
  extraHeaders: Record<string, string> = {},
): Promise<ChatAttachment> {
  if (sending >= UPLOADS_AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else sending += 1;
  try {
    for (let tries = 1; ; tries++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        return await sendFile(conversationId, file, onProgress, signal, extraHeaders);
      } catch (err) {
        if (!(err instanceof UploadFailure && err.kind === 'busy') || tries >= UPLOAD_TRIES) throw err;
        onProgress(0);
      }
    }
  } finally {
    const next = waiting.shift();
    if (next) next();
    else sending -= 1;
  }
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

/** Changes the text of one's own message; the answer is the message as now stored (`editedAt` set). */
export function useEditMessage(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { messageId: string; text: string; title?: string; expectedEditedAt?: string | null }) =>
      api.call(route('chat.editMessage'), {
        params: { id: conversationId, messageId: v.messageId },
        body: {
          text: v.text,
          ...(v.title !== undefined ? { title: v.title } : {}),
          ...(v.expectedEditedAt !== undefined ? { expectedEditedAt: v.expectedEditedAt } : {}),
        },
      }),
    onSuccess: ({ message }) => {
      qc.setQueriesData({ queryKey: messagesKey(conversationId) }, (old: unknown) =>
        replaceChatMessage(old, message),
      );
      void qc.invalidateQueries({ queryKey: conversationsKey });
      // In a posts channel the list and the open post carry the title and the text too.
      void qc.invalidateQueries({ queryKey: postsKey(conversationId) });
      void qc.invalidateQueries({ queryKey: ['chat.post', { id: conversationId }] });
    },
  });
}

/** Takes a link's card off one's own message, for everyone. */
export function useRemovePreview(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { messageId: string; previewId: string }) =>
      api.call(route('chat.removePreview'), { params: { id: conversationId, ...v } }),
    onSuccess: ({ message }) => {
      qc.setQueriesData({ queryKey: messagesKey(conversationId) }, (old: unknown) =>
        replaceChatMessage(old, message),
      );
      void qc.invalidateQueries({ queryKey: ['chat.post', { id: conversationId }] });
    },
    // A message changed meanwhile (409): the open post and its list read again, the editor keeps the typed text.
    onError: () => {
      void qc.invalidateQueries({ queryKey: postsKey(conversationId) });
      void qc.invalidateQueries({ queryKey: ['chat.post', { id: conversationId }] });
    },
  });
}

/** Deletes one's own message: it stays in the history as a deleted one (`deletedAt` set). */
export function useDeleteMessage(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) =>
      api.call(route('chat.deleteMessage'), { params: { id: conversationId, messageId } }),
    onSuccess: ({ message }) => {
      qc.setQueriesData({ queryKey: messagesKey(conversationId) }, (old: unknown) =>
        replaceChatMessage(old, message),
      );
      void qc.invalidateQueries({ queryKey: conversationsKey });
      void qc.invalidateQueries({ queryKey: meKey });
      // In a posts channel a manager's delete takes the replies of a post too: the list and the open post read again.
      void qc.invalidateQueries({ queryKey: postsKey(conversationId) });
      void qc.invalidateQueries({ queryKey: ['chat.post', { id: conversationId }] });
    },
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
    // The GIFs shown stay until the next ones are there.
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** What a member shows: `status` of `chat.members` (v2.1), else its `online` flag from an older server. */
export function statusOfMember(m: { status?: ChatPresenceStatus | undefined; online: boolean }) {
  return m.status ?? (m.online ? 'online' : 'offline');
}

/**
 * A member of the organisation by id, from the one list every avatar reads (photo and status are in it). Who calls
 * it is drawn again when that member changes, not when any other comes or goes.
 */
export function useMember(userId: string | undefined): ChatMember | undefined {
  return (
    useQuery({
      ...membersQuery,
      select: (d) => (userId ? d.members.find((m) => m.id === userId) : undefined) ?? null,
    }).data ?? undefined
  );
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
      // chat.me carries `calendarDnd`; what the member shows goes in the lists that carry it.
      qc.setQueryData(meKey, (old: ChatMe | undefined) =>
        old ? { ...old, calendarDnd: settings.calendarDnd } : old,
      );
      for (const key of [membersKey, ['chat.conversationMembers'], conversationsKey]) {
        qc.setQueriesData({ queryKey: key }, (old: unknown) =>
          setChatMemberStatus(old, settings.effective.userId, settings.effective.status),
        );
      }
    },
  });
}

/** The photo of `userId` (a member of the organisation), or null. */
export function usePhotoUrl(userId: string | undefined): string | null {
  return useMember(userId)?.photoUrl || null;
}

/** The photo changed: the lists that carry `photoUrl` are read again. */
function usePhotoChanged() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: membersKey });
    void qc.invalidateQueries({ queryKey: ['chat.conversationMembers'] });
    void qc.invalidateQueries({ queryKey: conversationsKey });
  };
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
  const changed = usePhotoChanged();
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
    onSuccess: changed,
  });
}

export function useDeletePhoto() {
  const changed = usePhotoChanged();
  return useMutation({
    mutationFn: () => api.call(route('chat.deletePhoto')),
    onSuccess: changed,
  });
}

/** Uploads a recorded voice note (specs/api/chat-voice.md#upload): the length and the waveform go in headers. */
export function uploadVoice(
  conversationId: string,
  file: File,
  voice: { durationMs: number; waveform: number[] },
  signal?: AbortSignal,
): Promise<ChatAttachment> {
  return uploadAttachment(conversationId, file, () => {}, signal, {
    'X-Voice-Duration-Ms': String(Math.max(1, Math.round(voice.durationMs))),
    'X-Voice-Waveform': voice.waveform.join(','),
  });
}

/** The summary of a voice note's transcription (chat.summarizeVoice): cached on the server for every member. */
export function useSummarizeVoice(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (attachmentId: string) =>
      api.call(route('chat.summarizeVoice'), { params: { id: conversationId, attachmentId } }),
    onSuccess: ({ transcript }, attachmentId) =>
      qc.setQueriesData({ queryKey: messagesKey(conversationId) }, (old: unknown) =>
        withTranscript(old, attachmentId, transcript),
      ),
  });
}

/** The cached history with the transcription of one voice note replaced (not cached, not there: left alone). */
function withTranscript(data: unknown, attachmentId: string, transcript: ChatVoiceTranscript): unknown {
  const d = data as { pages?: MessagesPage[] } | undefined;
  if (!d?.pages) return data;
  return {
    ...d,
    pages: d.pages.map((p) => ({
      ...p,
      messages: p.messages.map((m) =>
        m.attachments.some((a) => a.id === attachmentId)
          ? {
              ...m,
              attachments: m.attachments.map((a) =>
                a.id === attachmentId && a.voice ? { ...a, voice: { ...a.voice, transcript } } : a,
              ),
            }
          : m,
      ),
    })),
  };
}

// Voice rooms (specs/api/chat-rooms.md). The `chat` event of kind `rooms` reads the list again.
export const roomsKey = ['chat.rooms'] as const;
export type { ChatRoom, ChatRoomAccess, ChatRoomParticipant } from '@plimail/contract';

export function useRooms(enabled: boolean) {
  return useQuery({
    queryKey: roomsKey,
    queryFn: ({ signal }) => api.call(route('chat.rooms'), {}, { signal }),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

type RoomInput = {
  name: string;
  access: 'org' | 'members' | 'hidden';
  memberIds: string[];
  limit: number | null;
};

export function useSaveRoom() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: RoomInput & { id?: string | undefined }) =>
      id
        ? api.call(route('chat.updateRoom'), { params: { id }, body })
        : api.call(route('chat.createRoom'), { body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: roomsKey }),
  });
}

export function useDeleteRoom() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.call(route('chat.deleteRoom'), { params: { id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: roomsKey }),
  });
}

export function useMuteParticipant(id: string) {
  return useMutation({
    mutationFn: (identity: string) =>
      api.call(route('chat.muteRoomParticipant'), { params: { id, identity } }),
  });
}

export function useRemoveParticipant(id: string) {
  return useMutation({
    mutationFn: (identity: string) =>
      api.call(route('chat.removeRoomParticipant'), { params: { id, identity } }),
  });
}
