import { ApiError } from '@plimail/client';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { bookRoutes, type Contact } from './routes.ts';

const LOCAL_GROUPS = ['contacts.localGroups'] as const;

export function useBooks() {
  return useQuery({
    queryKey: ['addressBooks.list'],
    queryFn: ({ signal }) => api.call(bookRoutes.list, {}, { signal }),
  });
}

/** Every card of every book. The list is the whole address book; search and groups filter it locally. */
export function useAllContacts() {
  const books = useBooks();
  const results = useQueries({
    queries: (books.data ?? []).map((b) => ({
      queryKey: ['addressBooks.listContacts', { id: b.id }],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(bookRoutes.listContacts, { params: { id: b.id }, query: {} }, { signal }),
    })),
  });
  const contacts: Contact[] = results.flatMap((r) => r.data?.contacts ?? []);
  return {
    books: books.data,
    contacts,
    truncated: results.some((r) => r.data?.truncated),
    isPending: books.isPending || results.some((r) => r.isPending),
    isError: books.isError || results.some((r) => r.isError),
    refetch: () => {
      void books.refetch();
      for (const r of results) void r.refetch();
    },
  };
}

export function useContactDetail(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['addressBooks.getContact', { id }],
    queryFn: ({ signal }) => api.call(bookRoutes.getContact, { params: { id: id as string } }, { signal }),
    enabled: enabled && id !== undefined,
  });
}

/** Groups created in the column that no card holds yet: a group exists on the server only through its cards. */
export function useLocalGroups() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: LOCAL_GROUPS,
    queryFn: () => [] as string[],
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  return {
    groups: query.data ?? [],
    add: (name: string) =>
      qc.setQueryData<string[]>(LOCAL_GROUPS, (old = []) => (old.includes(name) ? old : [...old, name])),
  };
}

export type SaveError = 'conflict' | 'readOnly' | 'failed';

export function saveErrorOf(err: unknown): SaveError {
  if (err instanceof ApiError) {
    if (err.status === 409) return 'conflict';
    if (err.status === 503) return 'readOnly';
  }
  return 'failed';
}

/** Sets the groups of a card, under the etag it was read with. A 409 refreshes the list so the next try sees the new etag. */
export function useSetGroups() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contact, categories }: { contact: Contact; categories: string[] }) =>
      api.call(bookRoutes.updateContact, {
        params: { id: contact.id },
        body: { categories, etag: contact.etag },
      }),
    onSuccess: (saved) => {
      qc.setQueryData<{ contacts: Contact[]; truncated: boolean }>(
        ['addressBooks.listContacts', { id: saved.bookId }],
        (old) => old && { ...old, contacts: old.contacts.map((c) => (c.id === saved.id ? saved : c)) },
      );
      void qc.invalidateQueries({ queryKey: ['addressBooks.getContact', { id: saved.id }] });
    },
    onError: () => {
      void qc.invalidateQueries({ queryKey: ['addressBooks.listContacts'] });
    },
  });
}
