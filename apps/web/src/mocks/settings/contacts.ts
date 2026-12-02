import { route } from '@plimail/client';
import type { RequestHandler } from 'msw';
import type { AddressBook, CarddavAccount } from '../../settings/kit/addressBooks.ts';
import { fail, mockRoute } from './route.ts';

const seedAccounts = (): CarddavAccount[] => [
  {
    id: 'card-1',
    name: 'Nextcloud',
    serverUrl: 'https://cloud.example.test/remote.php/dav',
    username: 'noe',
    lastSyncAt: '2026-11-30T08:00:00.000Z',
    lastError: null,
    bookCount: 2,
    contactCount: 143,
  },
];

const seedBooks = (): AddressBook[] => [
  {
    id: 'book-1',
    accountId: 'card-1',
    accountName: 'Nextcloud',
    name: 'Contacts',
    description: null,
    readOnly: false,
    contactCount: 120,
    lastError: null,
  },
  {
    id: 'book-2',
    accountId: 'card-1',
    accountName: 'Nextcloud',
    name: 'Association',
    description: null,
    readOnly: true,
    contactCount: 23,
    lastError: 'Certificat refusé',
  },
];

/** What the mock server holds, for tests to change and look at. */
export const contactsMock = {
  accounts: seedAccounts(),
  books: seedBooks(),
  syncs: [] as string[],
  /** The status the sync route answers instead of 200, when set. */
  syncStatus: 200,
};

export const contactsHandlers: RequestHandler[] = [
  mockRoute(route('addressBooks.listAccounts'), () => contactsMock.accounts),
  mockRoute(route('addressBooks.list'), () => contactsMock.books),
  mockRoute(route('addressBooks.syncAccount'), ({ params }) => {
    const account = contactsMock.accounts.find((a) => a.id === String(params.id));
    if (!account) return fail(404, 'Account not found');
    if (contactsMock.syncStatus !== 200) return fail(contactsMock.syncStatus, 'busy');
    contactsMock.syncs.push(account.id);
    account.lastSyncAt = new Date().toISOString();
    return { ok: true, account };
  }),
];

/** Puts the mock state back as it was (between tests). */
export function resetContactsMocks() {
  contactsMock.accounts = seedAccounts();
  contactsMock.books = seedBooks();
  contactsMock.syncs.length = 0;
  contactsMock.syncStatus = 200;
}
