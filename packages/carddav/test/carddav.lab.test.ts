// Against the lab's Radicale (pnpm lab:up). Each run works in an address book of its own.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bindCredentials,
  CarddavClient,
  CarddavConflictError,
  type CarddavTransport,
  emptyContact,
  parseVCard,
  type SyncState,
  serializeVCard,
  suggestRecipients,
} from '../src/index.ts';

// Keep in sync with lab/compose.yml.
const SERVER = process.env.PLIMAIL_TEST_CARDDAV_URL ?? 'http://127.0.0.1:5232/';
const USER = 'u1';
const PASSWORD = 'test';

const transport: CarddavTransport = {
  fetch: (url, init) => fetch(url, init),
  validateHost: async () => null,
};
const creds = bindCredentials(SERVER, { username: USER, password: PASSWORD, allowPrivate: true });
const client = new CarddavClient(transport);
const bookName = `lab-${randomUUID()}`;
const bookUrl = new URL(`/${USER}/${bookName}/`, SERVER).href;

const PHOTO = Buffer.from('fake-png-bytes').toString('base64');

function annCard(fn: string, uid = 'ann-1') {
  return serializeVCard({
    ...emptyContact(uid, '4.0'),
    formattedName: fn,
    name: { family: 'Lee', given: 'Ann', additional: '', prefixes: '', suffixes: '' },
    emails: [
      { value: 'ann@work.test', types: ['work'], pref: true },
      { value: 'ann@home.test', types: ['home'], pref: false },
    ],
    phones: [{ value: '+41 79 000 00 00', types: ['cell'], pref: false }],
    organization: { name: 'Acme', units: ['R&D'] },
    photo: { kind: 'inline', mediaType: 'image/png', base64: PHOTO },
    categories: ['Friends', 'VIP'],
    extra: ['BDAY:19800203'],
  });
}

beforeAll(async () => {
  const res = await fetch(bookUrl, {
    method: 'MKCOL',
    headers: {
      Authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`,
      'Content-Type': 'application/xml',
    },
    body: `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:set><d:prop><d:resourcetype><d:collection/><c:addressbook/></d:resourcetype><d:displayname>Lab book</d:displayname></d:prop></d:set></d:mkcol>`,
  });
  if (res.status !== 201) throw new Error(`MKCOL ${bookUrl}: ${res.status}, is the lab up (pnpm lab:up)?`);
});

// the collections of this run go away with it, so parallel runs and later runs find the account as it was
afterAll(async () => {
  for (const url of [bookUrl]) {
    await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}` },
    }).catch(() => {});
  }
});

describe('CardDAV against Radicale', () => {
  it('discovers the home and lists the address book', async () => {
    const { principal, home } = await client.discover(SERVER, creds);
    expect(principal).toBe(new URL(`/${USER}/`, SERVER).href);
    const { books } = await client.listAddressBooks(home, creds);
    const book = books.find((b) => b.url === bookUrl);
    expect(book).toMatchObject({ name: 'Lab book', readOnly: false, supportsSync: true });
  });

  it('writes, syncs, refuses stale writes and deletes, in both sync modes', async () => {
    const created = await client.createCard(bookUrl, annCard('Ann Lee'), creds, { uid: 'ann-1' });
    await expect(
      client.createCard(bookUrl, annCard('Other'), creds, { uid: 'ann-1' }),
    ).rejects.toBeInstanceOf(CarddavConflictError);

    const first = await client.syncAddressBook(bookUrl, null, creds);
    expect(first.method).toBe('sync-collection');
    expect(first.changed).toHaveLength(1);
    const pulled = first.changed[0];
    if (!pulled) throw new Error('no card');
    expect(pulled.url).toBe(created.url);
    const contact = parseVCard(pulled.vcard);
    expect(contact).toMatchObject({
      version: '4.0',
      uid: 'ann-1',
      formattedName: 'Ann Lee',
      organization: { name: 'Acme', units: ['R&D'] },
      photo: { kind: 'inline', mediaType: 'image/png', base64: PHOTO },
      categories: ['Friends', 'VIP'],
    });
    expect(contact.emails.map((e) => [e.value, e.pref])).toEqual([
      ['ann@work.test', true],
      ['ann@home.test', false],
    ]);
    expect(contact.extra).toContain('BDAY:19800203');
    const etag = pulled.etag;
    if (!etag) throw new Error('no etag');

    const updated = await client.updateCard(pulled.url, annCard('Ann B. Lee'), etag, creds);
    // The first version's etag is stale now: neither a write nor a delete goes through.
    await expect(client.updateCard(pulled.url, annCard('Lost update'), etag, creds)).rejects.toBeInstanceOf(
      CarddavConflictError,
    );
    await expect(client.deleteCard(pulled.url, etag, creds)).rejects.toBeInstanceOf(CarddavConflictError);

    const second = await client.syncAddressBook(bookUrl, first.state, creds);
    expect(second.changed.map((c) => parseVCard(c.vcard).formattedName)).toEqual(['Ann B. Lee']);
    expect(second.removed).toEqual([]);
    const current = second.changed[0]?.etag ?? updated.etag;
    if (!current) throw new Error('no etag');

    // The ctag and etag path sees the same book.
    const byEtag = await client.syncAddressBook(bookUrl, null, creds, { method: 'etag' });
    expect(byEtag.method).toBe('etag');
    expect(Object.keys(byEtag.state.cards)).toEqual([pulled.url]);
    const again = await client.syncAddressBook(bookUrl, byEtag.state, creds, { method: 'etag' });
    expect(again.method).toBe('unchanged');

    const suggestions = suggestRecipients(
      [...first.changed, ...second.changed].map((c) => parseVCard(c.vcard)),
      'ann w',
    );
    expect(suggestions[0]).toMatchObject({ email: 'ann@work.test', uid: 'ann-1' });

    await client.deleteCard(pulled.url, current, creds);
    const third = await client.syncAddressBook(bookUrl, second.state, creds);
    expect(third.removed).toEqual([pulled.url]);
    expect(third.state.cards).toEqual({});
    const afterDelete = await client.syncAddressBook(bookUrl, again.state as SyncState, creds, {
      method: 'etag',
    });
    expect(afterDelete.removed).toEqual([pulled.url]);
  });

  it('starts over from a token the server does not know', async () => {
    const uid = `t-${randomUUID()}`;
    await client.createCard(bookUrl, annCard('Ann', uid), creds, { uid });
    const result = await client.syncAddressBook(
      bookUrl,
      { syncToken: 'http://radicale.org/ns/sync/0000000000000000', ctag: null, cards: {} },
      creds,
    );
    expect(result.method).toBe('sync-collection');
    expect(result.changed).toHaveLength(1);
  });
});
