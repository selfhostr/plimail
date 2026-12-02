// The contacts of `docs/design/Contacts.dc.html`, in the shape of the `addressBooks.*` routes of PR #196.
import type { z } from 'zod';
import type { AddressBook, RemoteContact, RemoteContactDetail } from '../screens/contacts/routes.ts';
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

export const contacts: In<typeof RemoteContact>[] = [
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

export function detailOf(contactId: string): In<typeof RemoteContactDetail> {
  const c = contacts.find((x) => x.id === contactId);
  if (!c) throw new Error(`no contact ${contactId}`);
  return { ...c, photo: null };
}
