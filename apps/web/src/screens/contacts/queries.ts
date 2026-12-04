import { ApiError } from '@plimail/client';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import {
  cardOf,
  inputOf,
  isLocalBook,
  isLocalId,
  localBooks,
  detailOf as localDetailOf,
  localRoutes,
  rawId,
} from './local.ts';
import { bookRoutes, type Contact, type ContactWriteT } from './routes.ts';

const LOCAL_GROUPS = ['contacts.localGroups'] as const;

export function useBooks() {
  return useQuery({
    queryKey: ['addressBooks.list'],
    queryFn: ({ signal }) => api.call(bookRoutes.list, {}, { signal }),
  });
}

const LOCAL_LIST = ['contacts.list', 'all'] as const;
const PAGE = 500;
const LOCAL_MAX = 10_000;

/** Every contact of the app, a page of 500 at a time: the screen filters and groups the whole list locally. */
function useLocalContacts() {
  return useQuery({
    queryKey: LOCAL_LIST,
    queryFn: async ({ signal }) => {
      const rows: Awaited<ReturnType<typeof listPage>>['contacts'] = [];
      for (;;) {
        const page = await listPage(rows.length, signal);
        rows.push(...page.contacts);
        if (page.contacts.length === 0 || rows.length >= page.total) return { rows, truncated: false };
        if (rows.length >= LOCAL_MAX) return { rows, truncated: true };
      }
    },
  });
}

const listPage = (offset: number, signal: AbortSignal) =>
  api.call(localRoutes.list, { query: { limit: String(PAGE), offset: String(offset) } }, { signal });

/** Every card of every book, the contacts of the app first. */
export function useAllContacts() {
  const books = useBooks();
  const own = useLocalContacts();
  const results = useQueries({
    queries: (books.data ?? []).map((b) => ({
      queryKey: ['addressBooks.listContacts', { id: b.id }],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(bookRoutes.listContacts, { params: { id: b.id }, query: {} }, { signal }),
    })),
  });
  const ownRows = own.data?.rows ?? [];
  const contacts: Contact[] = [...ownRows.map(cardOf), ...results.flatMap((r) => r.data?.contacts ?? [])];
  const failed = books.isError || own.isError || results.some((r) => r.isError);
  return {
    books: books.isPending || own.isPending ? undefined : [...localBooks(ownRows), ...(books.data ?? [])],
    contacts,
    truncated: own.data?.truncated === true || results.some((r) => r.data?.truncated),
    isPending: books.isPending || own.isPending || results.some((r) => r.isPending),
    isError: failed,
    refetch: () => {
      void books.refetch();
      void own.refetch();
      for (const r of results) void r.refetch();
    },
  };
}

export function useContactDetail(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['addressBooks.getContact', { id }],
    queryFn: async ({ signal }) =>
      isLocalId(id as string)
        ? localDetailOf(await api.call(localRoutes.get, { params: { id: rawId(id as string) } }, { signal }))
        : api.call(bookRoutes.getContact, { params: { id: id as string } }, { signal }),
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
    mutationFn: ({ contact, categories }: { contact: Contact; categories: string[] }) => {
      // A contact of the app has no groups: refuse loudly rather than pretend it was saved.
      if (isLocalId(contact.id)) return Promise.reject(noGroups());
      return api.call(bookRoutes.updateContact, {
        params: { id: contact.id },
        body: { categories, etag: contact.etag },
      });
    },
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

/** The groups are vCard categories, which the contacts of the app do not have: the screen shows it as read-only. */
const noGroups = () => new ApiError('contacts.update', 503, { error: 'Groups are not available' });

const refreshLists = (qc: ReturnType<typeof useQueryClient>) => {
  void qc.invalidateQueries({ queryKey: LOCAL_LIST });
  void qc.invalidateQueries({ queryKey: ['addressBooks.listContacts'] });
  void qc.invalidateQueries({ queryKey: ['addressBooks.list'] });
};

export function useCreateContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ bookId, write }: { bookId: string; write: ContactWriteT }) =>
      isLocalBook(bookId)
        ? cardOf(await api.call(localRoutes.create, { body: inputOf(write) }))
        : api.call(bookRoutes.createContact, { params: { id: bookId }, body: write }),
    onSuccess: () => refreshLists(qc),
  });
}

/** A full edit of one card, under the etag it was read with. */
export function useUpdateContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, etag, write }: { id: string; etag: string | null; write: ContactWriteT }) =>
      isLocalId(id)
        ? cardOf(await api.call(localRoutes.update, { params: { id: rawId(id) }, body: inputOf(write) }))
        : api.call(bookRoutes.updateContact, { params: { id }, body: { ...write, etag } }),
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
      isLocalId(id)
        ? api.call(localRoutes.remove, { params: { id: rawId(id) } })
        : api.call(bookRoutes.deleteContact, { params: { id }, query: { etag } }),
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
  // The contacts of the app have no vCard export route.
  if (isLocalBook(bookId)) return '';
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
          if (isLocalId(card.id)) throw noGroups();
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
