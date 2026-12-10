// The contacts of the app itself (`contacts.*`, the `contacts` table: the ones added by hand and the ones
// collected from sent mail) shown as two books next to the CardDAV ones. The screen speaks the card model of
// the address books, so these rows are translated to it, and back on a write. Their ids carry a `local:`
// prefix to tell them from a card id.
import { route } from '@plimail/client';
import type { ContactInput, ContactDetail as LocalDetailRow, Contact as LocalRow } from '@plimail/contract';
import type { z } from 'zod';
import { t } from '../../strings.ts';
import type { AddressBookT, Contact, ContactDetail, ContactWriteT } from './routes.ts';

export const LOCAL_BOOK = 'local';
export const AUTO_BOOK = 'local-auto';
const PREFIX = 'local:';

export const localRoutes = {
  list: route('contacts.list'),
  get: route('contacts.get'),
  create: route('contacts.create'),
  update: route('contacts.update'),
  remove: route('contacts.delete'),
};

export const groupRoutes = {
  list: route('contactGroups.list'),
  get: route('contactGroups.get'),
  create: route('contactGroups.create'),
  rename: route('contactGroups.rename'),
  remove: route('contactGroups.delete'),
  addMembers: route('contactGroups.addMembers'),
  removeMember: route('contactGroups.removeMember'),
};

export const isLocalBook = (id: string): boolean => id === LOCAL_BOOK || id === AUTO_BOOK;
export const isLocalId = (id: string): boolean => id.startsWith(PREFIX);
export const rawId = (id: string): string => (isLocalId(id) ? id.slice(PREFIX.length) : id);

export type LocalInput = z.input<typeof ContactInput>;

type Row = z.output<typeof LocalRow>;
type DetailRow = z.output<typeof LocalDetailRow>;

const cardValue = (
  e: { value: string; type?: string | undefined; primary?: boolean | undefined },
  i: number,
) => ({
  value: e.value,
  types: e.type ? [e.type.toLowerCase()] : [],
  pref: e.primary ?? i === 0,
});

/** A row of `contacts.list` as a card of the screen. */
export function cardOf(r: Row & { has_contact_photo?: boolean }, groups: readonly string[] = []): Contact {
  const given = r.first_name ?? '';
  const family = r.last_name ?? '';
  return {
    id: PREFIX + r.id,
    bookId: r.is_auto ? AUTO_BOOK : LOCAL_BOOK,
    uid: r.uid,
    // The row has no card etag; the update date stands in for the screen, which wants one to delete.
    etag: r.etag ?? r.updated_at,
    formattedName: r.display_name ?? [given, family].filter(Boolean).join(' '),
    name: given || family ? { family, given, additional: '', prefixes: '', suffixes: '' } : null,
    emails: r.emails.length
      ? r.emails.map(cardValue)
      : r.primary_email
        ? [{ value: r.primary_email, types: [], pref: true }]
        : [],
    phones: r.phones.map(cardValue),
    organization: r.organization,
    categories: [...groups],
    hasPhoto: r.has_contact_photo ?? false,
  };
}

export function detailOf(r: DetailRow): ContactDetail {
  return {
    ...cardOf({ ...r, has_contact_photo: r.photo_data !== null }),
    photo: r.photo_data,
    addresses: [],
    birthday: null,
    note: r.notes,
  };
}

/** The write of the screen as a `contacts.*` body. What the contacts table has no column for is left out. */
export function inputOf(w: ContactWriteT): LocalInput {
  const out: LocalInput = {};
  if (w.formattedName !== undefined) out.displayName = w.formattedName;
  if (w.name) {
    if (w.name.given !== undefined) out.firstName = w.name.given;
    if (w.name.family !== undefined) out.lastName = w.name.family;
  }
  if (w.emails)
    out.emails = w.emails.map((e) => ({
      value: e.value,
      type: e.types?.[0] ?? 'other',
      primary: e.pref ?? false,
    }));
  if (w.phones) out.phones = w.phones.map((p) => ({ value: p.value, type: p.types?.[0] ?? 'other' }));
  if (w.organization !== undefined) out.organization = w.organization;
  if (w.note !== undefined) out.notes = w.note;
  return out;
}

export function localBooks(rows: readonly Row[]): AddressBookT[] {
  const autos = rows.filter((r) => r.is_auto).length;
  const book = (id: string, name: string, count: number): AddressBookT => ({
    id,
    accountId: id,
    accountName: t.contactsPage.localAccount,
    name,
    description: null,
    readOnly: false,
    contactCount: count,
    lastError: null,
  });
  return [
    book(LOCAL_BOOK, t.contactsPage.localBook, rows.length - autos),
    ...(autos > 0 ? [book(AUTO_BOOK, t.contactsPage.autoBook, autos)] : []),
  ];
}
