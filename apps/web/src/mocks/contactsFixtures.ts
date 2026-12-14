// The contacts of `apps/web/e2e/mockups/Contacts.dc.html`, in the shape of the `addressBooks.*` routes of PR #196.

import type { AddressBook, RemoteContact, RemoteContactDetail } from '@plimail/contract';
import type { z } from 'zod';
import type { ContactWriteT } from '../screens/contacts/routes.ts';
import { id } from './fixtures.ts';

type In<S extends z.ZodType> = z.input<S>;

export const books: In<typeof AddressBook>[] = [
  {
    id: id(900),
    accountId: id(950),
    accountName: 'Nextcloud',
    name: 'Contacts',
    description: null,
    readOnly: false,
    // The mockup shows 248 cards in "Tous les contacts" and lists six of them.
    contactCount: 248,
    lastError: null,
  },
];

function card(
  n: number,
  name: string,
  email: string,
  phone: string,
  categories: string[],
  organization: string | null = null,
): In<typeof RemoteContact> {
  const [given = '', ...rest] = name.split(' ');
  return {
    id: id(1000 + n),
    bookId: id(900),
    uid: `uid-${n}`,
    etag: `"e${n}"`,
    formattedName: name,
    name: { family: rest.join(' '), given, additional: '', prefixes: '', suffixes: '' },
    emails: [{ value: email, types: ['work'], pref: true }],
    phones: phone ? [{ value: phone, types: ['cell'], pref: true }] : [],
    organization,
    categories,
    hasPhoto: false,
  };
}

const initialContacts: In<typeof RemoteContact>[] = [
  card(1, 'Léa Dubois', 'lea.dubois@exemple.ch', '+41 78 555 12 34', ['Famille']),
  card(2, 'Lucas Favre', 'lucas@favre.ch', '+41 76 222 98 10', ['Association']),
  card(3, 'Mathieu', 'mathieu@selfhostr.ch', '', ['selfhostr']),
  card(4, 'Marc Rochat', 'marc.rochat@exemple.ch', '+41 79 888 01 02', []),
  card(
    5,
    'Sophie Martin',
    'sophie.martin@exemple.ch',
    '+41 79 123 45 67',
    ['Amis', 'Club de foot'],
    'Graphiste, Atelier Lumen',
  ),
  card(6, 'Sarah Keller', 'sarah.k@exemple.ch', '+41 77 444 56 78', ['Amis']),
];

type Extra = Pick<In<typeof RemoteContactDetail>, 'addresses' | 'birthday' | 'note' | 'photo'>;

const initialExtras: Record<string, Extra> = {
  [id(1005)]: {
    addresses: [
      {
        street: 'Rue du Lac 12',
        postalCode: '1800',
        city: 'Vevey',
        region: '',
        country: 'Suisse',
        types: ['home'],
      },
    ],
    birthday: '1991-03-14',
    note: 'Rencontrée au club. Préfère les mails le matin.',
    photo: null,
  },
};

/** The cards the mock server holds. Writes change them in place; `resetContacts` puts the mockup back. */
export const contacts: In<typeof RemoteContact>[] = structuredClone(initialContacts);
let extras: Record<string, Extra> = structuredClone(initialExtras);
let serial = 5000;

export function resetContacts() {
  contacts.splice(0, contacts.length, ...structuredClone(initialContacts));
  extras = structuredClone(initialExtras);
  serial = 5000;
}

const noExtra: Extra = { addresses: [], birthday: null, note: null, photo: null };

export function detailOf(contactId: string): In<typeof RemoteContactDetail> {
  const c = contacts.find((x) => x.id === contactId);
  if (!c) throw new Error(`no contact ${contactId}`);
  return { ...c, ...(extras[contactId] ?? noExtra) };
}

export function has(contactId: string): boolean {
  return contacts.some((x) => x.id === contactId);
}

function apply(card: In<typeof RemoteContact>, w: ContactWriteT) {
  const { photo, addresses, birthday, note, ...own } = w;
  const next: In<typeof RemoteContact> = { ...card };
  for (const k of ['formattedName', 'name', 'emails', 'phones', 'organization', 'categories'] as const) {
    if (own[k] !== undefined) (next as Record<string, unknown>)[k] = own[k];
  }
  if (photo !== undefined) next.hasPhoto = photo !== null;
  next.etag = `"e${++serial}"`;
  const old = extras[card.id] ?? noExtra;
  extras[card.id] = {
    addresses: addresses
      ? addresses.map((a) => ({
          street: a.street ?? '',
          city: a.city ?? '',
          region: a.region ?? '',
          postalCode: a.postalCode ?? '',
          country: a.country ?? '',
          types: a.types ?? [],
        }))
      : old.addresses,
    birthday: birthday === undefined ? old.birthday : birthday,
    note: note === undefined ? old.note : note,
    photo: photo === undefined ? old.photo : photo,
  };
  return next;
}

export function createContact(bookId: string, w: ContactWriteT) {
  serial++;
  const card: In<typeof RemoteContact> = {
    id: id(serial),
    bookId,
    uid: `uid-${serial}`,
    etag: `"e${serial}"`,
    formattedName: '',
    name: null,
    emails: [],
    phones: [],
    organization: null,
    categories: [],
    hasPhoto: false,
  };
  const made = apply(card, w);
  contacts.push(made);
  return detailOf(made.id);
}

/** Returns `undefined` for an unknown card and `'conflict'` when the etag is not the current one. */
export function updateContact(contactId: string, etag: string | null, w: ContactWriteT) {
  const i = contacts.findIndex((x) => x.id === contactId);
  const card = contacts[i];
  if (!card) return undefined;
  if (etag !== null && card.etag !== etag) return 'conflict' as const;
  const next = apply(card, w);
  contacts[i] = next;
  return next;
}

export function deleteContact(contactId: string, etag: string | null) {
  const i = contacts.findIndex((x) => x.id === contactId);
  const card = contacts[i];
  if (!card) return undefined;
  if (etag !== null && card.etag !== etag) return 'conflict' as const;
  contacts.splice(i, 1);
  delete extras[contactId];
  return 'ok' as const;
}

export function exportVcf(): string {
  return contacts
    .map((c) => {
      const d = detailOf(c.id);
      return [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `UID:${c.uid}`,
        `FN:${c.formattedName}`,
        ...c.emails.map((e) => `EMAIL;TYPE=${e.types.join(',') || 'other'}:${e.value}`),
        ...c.phones.map((p) => `TEL;TYPE=${p.types.join(',') || 'other'}:${p.value}`),
        ...(c.organization ? [`ORG:${c.organization}`] : []),
        ...(d.birthday ? [`BDAY:${d.birthday}`] : []),
        ...(c.categories.length ? [`CATEGORIES:${c.categories.join(',')}`] : []),
        'END:VCARD',
      ].join('\r\n');
    })
    .join('\r\n');
}

/** A small vCard reader, enough for the mock: FN, EMAIL, TEL, ORG, BDAY, NOTE, CATEGORIES and UID. */
export function importVcf(
  bookId: string,
  vcf: string,
): { imported: number; skipped: number; failed: number } | undefined {
  const blocks = [...vcf.matchAll(/BEGIN:VCARD\r?\n([\s\S]*?)END:VCARD/gi)].map((m) => m[1] ?? '');
  if (blocks.length === 0) return undefined;
  let imported = 0;
  let skipped = 0;
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => /^([A-Z]+)((?:;[^:]*)?):(.*)$/i.exec(l));
    const val = (k: string) => lines.find((m) => m?.[1]?.toUpperCase() === k)?.[3];
    const all = (k: string) => lines.filter((m) => m?.[1]?.toUpperCase() === k).map((m) => m?.[3] ?? '');
    const uid = val('UID');
    if (uid && contacts.some((c) => c.uid === uid)) {
      skipped++;
      continue;
    }
    createContact(bookId, {
      formattedName: val('FN') ?? '',
      emails: all('EMAIL').map((value, i) => ({ value, types: ['other'], pref: i === 0 })),
      phones: all('TEL').map((value, i) => ({ value, types: ['other'], pref: i === 0 })),
      organization: val('ORG') ?? null,
      birthday: val('BDAY') ?? null,
      note: val('NOTE') ?? null,
      categories: (val('CATEGORIES') ?? '').split(',').filter(Boolean),
    });
    imported++;
  }
  return { imported, skipped, failed: 0 };
}
