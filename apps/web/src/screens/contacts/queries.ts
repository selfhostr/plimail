import { ApiError } from '@plimail/client';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { bookRoutes, type Contact, type ContactWriteT } from './routes.ts';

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
    /** Drops a group, or renames it when `to` is given. */
    drop: (name: string, to?: string) =>
      qc.setQueryData<string[]>(LOCAL_GROUPS, (old = []) => {
        const rest = old.filter((g) => g !== name);
        return to && !rest.includes(to) && old.includes(name) ? [...rest, to] : rest;
      }),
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

const refreshLists = (qc: ReturnType<typeof useQueryClient>) => {
  void qc.invalidateQueries({ queryKey: ['addressBooks.listContacts'] });
  void qc.invalidateQueries({ queryKey: ['addressBooks.list'] });
};

export function useCreateContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ bookId, write }: { bookId: string; write: ContactWriteT }) =>
      api.call(bookRoutes.createContact, { params: { id: bookId }, body: write }),
    onSuccess: () => refreshLists(qc),
  });
}

/** A full edit of one card, under the etag it was read with. */
export function useUpdateContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, etag, write }: { id: string; etag: string | null; write: ContactWriteT }) =>
      api.call(bookRoutes.updateContact, { params: { id }, body: { ...write, etag } }),
    onSettled: (_data, _err, vars) => {
      refreshLists(qc);
      void qc.invalidateQueries({ queryKey: ['addressBooks.getContact', { id: vars.id }] });
    },
  });
}

export function useDeleteContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, etag }: { id: string; etag: string }) =>
      api.call(bookRoutes.deleteContact, { params: { id }, query: { etag } }),
    onSuccess: () => refreshLists(qc),
  });
}

export function useImportContacts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ bookId, vcf }: { bookId: string; vcf: string }) =>
      api.call(bookRoutes.importContacts, { params: { id: bookId }, body: { vcf } }),
    onSuccess: () => refreshLists(qc),
  });
}

/** The vCard text of a whole book. */
export async function exportBook(bookId: string, signal?: AbortSignal) {
  const bytes = await api.call(bookRoutes.exportContacts, { params: { id: bookId } }, { signal });
  return new TextDecoder().decode(bytes);
}

/**
 * Renames a group, or deletes it (`to` null), on every card that holds it. One write per card, each under its
 * own etag; it carries on after a failure and reports how many cards it could not update.
 */
export function useChangeGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ group, to, cards }: { group: string; to: string | null; cards: Contact[] }) => {
      let failed = 0;
      for (const card of cards) {
        const rest = card.categories.filter((g) => g !== group);
        const categories = to && !rest.includes(to) ? [...rest, to] : rest;
        try {
          await api.call(bookRoutes.updateContact, {
            params: { id: card.id },
            body: { categories, etag: card.etag },
          });
        } catch {
          failed++;
        }
      }
      return { failed };
    },
    onSettled: () => refreshLists(qc),
  });
}
