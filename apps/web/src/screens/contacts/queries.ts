import { ApiError, isSwitchedOff } from '@plimail/client';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { CreateOnce, keyHeaders } from '../../app/createOnce.ts';
import {
  cardOf,
  groupRoutes,
  inputOf,
  isLocalBook,
  isLocalId,
  localBooks,
  detailOf as localDetailOf,
  localRoutes,
  rawId,
} from './local.ts';
import { bookRoutes, type Contact, type ContactDetail, type ContactWriteT } from './routes.ts';

const GROUPS = ['contactGroups.list'] as const;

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
  const { memberOf, isError: groupsFailed } = useGroupMembership();
  const contacts: Contact[] = [
    ...ownRows.map((r) => cardOf(r, memberOf.get(r.id))),
    ...results.flatMap((r) => r.data?.contacts ?? []),
  ];
  const failed = books.isError || own.isError || groupsFailed || results.some((r) => r.isError);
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

type GroupList = Awaited<ReturnType<typeof listGroups>>;

/** The groups of the app (`contactGroups.*`) with their members: a contact of the app is in these groups. */
async function listGroups(signal?: AbortSignal) {
  const { groups } = await api.call(groupRoutes.list, {}, { signal });
  const members = await Promise.all(
    groups.map(async (g) =>
      g.member_count > 0
        ? (await api.call(groupRoutes.get, { params: { id: g.id } }, { signal })).members.map((m) => m.id)
        : [],
    ),
  );
  return groups.map((g, i) => ({ id: g.id, name: g.name, source: g.source, members: members[i] ?? [] }));
}

function useGroupList() {
  return useQuery({ queryKey: GROUPS, queryFn: ({ signal }) => listGroups(signal) });
}

/** For each contact of the app (by its row id), the names of the groups it is in. */
function useGroupMembership() {
  const query = useGroupList();
  const memberOf = new Map<string, string[]>();
  for (const g of query.data ?? []) {
    for (const id of g.members) memberOf.set(id, [...(memberOf.get(id) ?? []), g.name]);
  }
  return { memberOf, isError: query.isError };
}

const refreshGroups = (qc: ReturnType<typeof useQueryClient>) => {
  void qc.invalidateQueries({ queryKey: GROUPS });
};

/** The group named `name`, made when the user has none by that name (another tab may make it first). */
async function groupNamed(qc: ReturnType<typeof useQueryClient>, name: string) {
  const known = (list: GroupList | undefined) =>
    list?.find((g) => g.name.toLowerCase() === name.toLowerCase());
  const cached = known(qc.getQueryData<GroupList>(GROUPS));
  if (cached) return cached.id;
  try {
    return (await api.call(groupRoutes.create, { body: { name } })).id;
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 409) throw err;
    const found = known(await listGroups());
    if (!found) throw err;
    return found.id;
  }
}

/** Puts a contact of the app in exactly the groups named, through the group routes. */
async function setLocalGroups(qc: ReturnType<typeof useQueryClient>, id: string, names: string[]) {
  const contactId = rawId(id);
  const list = qc.getQueryData<GroupList>(GROUPS) ?? (await listGroups());
  const now = list.filter((g) => g.members.includes(contactId));
  for (const name of names) {
    if (now.some((g) => g.name === name)) continue;
    const groupId = await groupNamed(qc, name);
    await api.call(groupRoutes.addMembers, { params: { id: groupId }, body: { contactIds: [contactId] } });
  }
  for (const g of now) {
    if (names.includes(g.name)) continue;
    await api.call(groupRoutes.removeMember, { params: { id: g.id, contactId } });
  }
}

/** The names of the groups of the app, the empty ones included, and a way to make one from the column. */
export function useLocalGroups() {
  const qc = useQueryClient();
  const query = useGroupList();
  return {
    groups: (query.data ?? []).map((g) => g.name),
    add: async (name: string) => {
      await groupNamed(qc, name);
      refreshGroups(qc);
    },
  };
}

export type SaveError = 'conflict' | 'readOnly' | 'failed';

export function saveErrorOf(err: unknown): SaveError {
  if (err instanceof ApiError) {
    if (err.status === 409) return 'conflict';
    if (isSwitchedOff(err)) return 'readOnly';
  }
  return 'failed';
}

/** Sets the groups of a card, under the etag it was read with. A 409 refreshes the list so the next try sees the new etag. */
export function useSetGroups() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ contact, categories }: { contact: Contact; categories: string[] }) => {
      // A contact of the app is in server groups, a card of an address book has vCard categories.
      if (isLocalId(contact.id)) {
        await setLocalGroups(qc, contact.id, categories);
        return { ...contact, categories };
      }
      return api.call(bookRoutes.updateContact, {
        params: { id: contact.id },
        body: { categories, etag: contact.etag },
      });
    },
    onSuccess: (saved) => {
      refreshGroups(qc);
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
  refreshGroups(qc);
  void qc.invalidateQueries({ queryKey: LOCAL_LIST });
  void qc.invalidateQueries({ queryKey: ['addressBooks.listContacts'] });
  void qc.invalidateQueries({ queryKey: ['addressBooks.list'] });
};

type NewContact = { bookId: string; write: ContactWriteT };
export type ContactCreation = CreateOnce<NewContact, Contact>;

/** The creation of one contact: made once however many times it is sent (app/createOnce.ts). */
export function newContactCreation(): ContactCreation {
  return new CreateOnce<NewContact, Contact>({
    create: async ({ bookId, write }, key) =>
      isLocalBook(bookId)
        ? cardOf(await api.call(localRoutes.create, { body: inputOf(write) }, keyHeaders(key)))
        : api.call(bookRoutes.createContact, { params: { id: bookId }, body: write }, keyHeaders(key)),
    idOf: (made) => rawId(made.id),
    update: async ({ id, like }, { bookId, write }) => {
      if (isLocalBook(like.bookId)) {
        if (!isLocalBook(bookId)) return 'elsewhere';
        // A name taken out of the form is left out of the write of a new contact.
        const body = { firstName: null, lastName: null, ...inputOf(write) };
        return cardOf(await api.call(localRoutes.update, { params: { id }, body }));
      }
      const card = await cardAt(id);
      if (card.bookId !== bookId) return 'elsewhere';
      return api.call(bookRoutes.updateContact, { params: { id }, body: { ...write, etag: card.etag } });
    },
    remove: async ({ id, like }) =>
      isLocalBook(like.bookId)
        ? api.call(localRoutes.remove, { params: { id } })
        : api.call(bookRoutes.deleteContact, {
            params: { id },
            query: { etag: (await cardAt(id)).etag ?? '' },
          }),
  });
}

/** Read again each time: an address book only takes a change of the version it has. */
const cardAt = (id: string): Promise<ContactDetail> => api.call(bookRoutes.getContact, { params: { id } });

export function useCreateContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ creation, ...contact }: NewContact & { creation: ContactCreation }) =>
      creation.save(contact),
    // After a failure too: it may be there.
    onSettled: () => refreshLists(qc),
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
      const held = await api.call(groupRoutes.list, {}).catch(() => ({ groups: [] }));
      const own = held.groups.find((g) => g.source === 'local' && g.name === group);
      if (own) {
        try {
          if (to) await api.call(groupRoutes.rename, { params: { id: own.id }, body: { name: to } });
          else await api.call(groupRoutes.remove, { params: { id: own.id } });
        } catch {
          failed++;
        }
      }
      for (const card of cards) {
        const rest = card.categories.filter((g) => g !== group);
        const categories = to && !rest.includes(to) ? [...rest, to] : rest;
        try {
          // The cards of the app are in a server group, changed once below.
          if (isLocalId(card.id)) continue;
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
