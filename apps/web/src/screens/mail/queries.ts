// Queries and actions of the mail screen, on contract routes only. Actions are optimistic: the cache
// changes at once, an error puts it back and says so, and the server's answer replaces it either way.
import { ApiError, NetworkError, route } from '@plimail/client';
import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { type Flags, keys, patchFlags, removeMessage } from './cache.ts';

export const PAGE_SIZE = 50;

/** One account's folder, or the unified INBOX when `accountId` is absent. */
export type Scope = { accountId?: string; folder: string };

export function listQuery(scope: Scope) {
  return {
    ...(scope.accountId ? { accountId: scope.accountId, folder: scope.folder } : { folder: 'INBOX' }),
    threaded: 'true',
  };
}

export function useMessageList(scope: Scope, enabled = true) {
  const query = listQuery(scope);
  return useInfiniteQuery({
    queryKey: [...keys.lists, query],
    queryFn: ({ pageParam, signal }) =>
      api.call(
        route('mail.listMessages'),
        { query: { ...query, limit: String(PAGE_SIZE), offset: String(pageParam) } },
        { signal },
      ),
    initialPageParam: 0,
    enabled,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.messages.length, 0);
      return last.messages.length > 0 && loaded < last.total ? loaded : undefined;
    },
  });
}

export function threadQuery(threadId: string, unified: boolean) {
  const query = { id: threadId, ...(unified ? { unified: 'true' } : {}) };
  return {
    queryKey: [...keys.threads, query],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.call(route('mail.getThread'), { query }, { signal }),
  };
}

export function useMessage(id: string | undefined) {
  return useQuery({
    queryKey: keys.message(id ?? ''),
    queryFn: ({ signal }) => api.call(route('mail.getMessage'), { params: { id: id ?? '' } }, { signal }),
    enabled: !!id,
    // A 404 is an answer: the message is gone.
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });
}

export function useBody(id: string | undefined) {
  return useQuery({
    queryKey: keys.body(id ?? ''),
    queryFn: ({ signal }) => api.call(route('mail.getBody'), { params: { id: id ?? '' } }, { signal }),
    enabled: !!id,
    staleTime: Number.POSITIVE_INFINITY,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });
}

export function foldersQuery(accountId: string) {
  return {
    queryKey: ['mail.listFolders', { id: accountId }],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.call(route('mail.listFolders'), { params: { id: accountId } }, { signal }),
  };
}

/** The text shown when an action fails. */
export function actionError(kind: ActionKind, err: unknown): string {
  const e = t.messages.errors;
  if (err instanceof NoArchiveFolderError) return e.noArchiveFolder;
  if (err instanceof NetworkError) return e.network;
  if (err instanceof ApiError) {
    if (kind === 'delete' && err.status === 422) return e.noTrash;
    if (kind === 'delete' && err.status === 409) return /already/i.test(err.message) ? e.busy : e.changed;
    if (err.status === 404) return e.notFound;
  }
  return { read: e.read, unread: e.unread, star: e.star, archive: e.archive, delete: e.delete }[kind];
}

export type ActionKind = 'read' | 'unread' | 'star' | 'archive' | 'delete';

class NoArchiveFolderError extends Error {
  override name = 'NoArchiveFolderError';
}

const MUTATION_KEY = ['mail.action'];

/** Refetches what an action changed, once no other action is still in flight. */
function settle(qc: QueryClient, id: string) {
  if (qc.isMutating({ mutationKey: MUTATION_KEY }) > 1) return;
  void qc.invalidateQueries({ queryKey: keys.lists });
  void qc.invalidateQueries({ queryKey: keys.threads });
  void qc.invalidateQueries({ queryKey: keys.message(id) });
  void qc.invalidateQueries({ queryKey: ['mail.unreadCounts'] });
  void qc.invalidateQueries({ queryKey: ['mail.listFolders'] });
}

type Vars = { id: string; kind: ActionKind; value?: boolean };

export function useMailActions(notify: (text: string) => void) {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationKey: MUTATION_KEY,
    mutationFn: async ({ id, kind, value }: Vars) => {
      switch (kind) {
        case 'read':
        case 'unread':
          await api.call(route('mail.setRead'), { params: { id }, body: { read: kind === 'read' } });
          return;
        case 'star':
          await api.call(route('mail.setStar'), { params: { id }, body: { starred: !!value } });
          return;
        case 'archive': {
          const res = await api.call(route('mail.bulkArchive'), { body: { ids: [id] } });
          if (res.noArchiveFolder.length > 0) throw new NoArchiveFolderError();
          if (!res.archived.includes(id)) throw new Error('not archived');
          return;
        }
        case 'delete':
          await api.call(route('mail.deleteMessage'), { params: { id } });
          return;
      }
    },
    onMutate: async ({ id, kind, value }) => {
      await qc.cancelQueries({ queryKey: keys.lists });
      await qc.cancelQueries({ queryKey: keys.threads });
      await qc.cancelQueries({ queryKey: keys.message(id) });
      if (kind === 'archive' || kind === 'delete') return { undo: removeMessage(qc, id) };
      const flags: Flags = kind === 'star' ? { is_starred: !!value } : { is_read: kind === 'read' };
      return { undo: patchFlags(qc, id, flags) };
    },
    onError: (err, vars, context) => {
      context?.undo();
      notify(actionError(vars.kind, err));
    },
    onSettled: (_data, _err, vars) => settle(qc, vars.id),
  });
  const run = (vars: Vars) => mutation.mutate(vars);
  return {
    setRead: (id: string, read: boolean) => run({ id, kind: read ? 'read' : 'unread' }),
    setStar: (id: string, starred: boolean) => run({ id, kind: 'star', value: starred }),
    archive: (id: string) => run({ id, kind: 'archive' }),
    remove: (id: string) => run({ id, kind: 'delete' }),
  };
}

export type MailActions = ReturnType<typeof useMailActions>;
