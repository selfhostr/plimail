import { emptyContact, serializeVCard } from '@plimail/carddav';
import { encrypt } from '@plimail/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type FakeRemoteDav, fakeRemoteDav } from '../addressBooks/fakeRemoteDav.ts';
import { CARDDAV_READ_ONLY_CODE } from '../addressBooks/readOnly.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { addressBookRuntime } from './addressBooks.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const PHOTO = Buffer.from('png-bytes').toString('base64');

function card(uid: string, fn: string, email: string, extra: string[] = []) {
  return serializeVCard({
    ...emptyContact(uid),
    formattedName: fn,
    emails: [{ value: email, types: ['work'], pref: true }],
    photo: { kind: 'inline', mediaType: 'image/png', base64: PHOTO },
    extra,
  });
}

let pg: PgliteDb;
beforeAll(async () => {
  pg = await createPgliteDb();
});
afterAll(() => pg.close());

describe('/api/address-books', () => {
  let deps: TestDeps;
  let dav: FakeRemoteDav;
  let ann: string;
  let bob: string;
  let call: (
    method: string,
    path: string,
    body?: unknown,
    as?: 'ann' | 'bob',
  ) => Response | Promise<Response>;

  beforeEach(async () => {
    await pg.pool.query('DELETE FROM carddav_accounts');
    deps = createTestDeps();
    deps.db = pg.db;
    dav = fakeRemoteDav();
    deps.remoteDav = dav.clients;
    ann = await addUser(pg.db);
    bob = await addUser(pg.db);
    deps.users.add(ann);
    deps.users.add(bob);
    const cookies = {
      ann: await loginCookie(deps, { userId: ann }),
      bob: await loginCookie(deps, { userId: bob }),
    };
    const { app } = createTestApp(deps);
    call = (method, path, body, as = 'ann') =>
      app.request(path, {
        method,
        headers: {
          cookie: cookies[as],
          ...(method === 'GET' ? {} : XRW),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
  });
  afterEach(() => {
    delete process.env.CARDDAV_READ_ONLY;
  });

  async function addAccount(as: 'ann' | 'bob' = 'ann') {
    const res = await call(
      'POST',
      '/api/address-books/accounts',
      { serverUrl: `${dav.origin}/`, username: as, password: 'pw' },
      as,
    );
    expect(res.status).toBe(200);
    const account = await jsonOf(res);
    await addressBookRuntime(deps).idle();
    return account as { id: string; name: string };
  }

  async function seeded() {
    const bookUrl = dav.addBook('Friends');
    dav.addCard(bookUrl, 'ann-lee', card('ann-lee', 'Ann Lee', 'ann@work.test', ['BDAY:19800203']));
    dav.addCard(bookUrl, 'jose', card('jose', 'José Núñez', 'jose@example.org'));
    const account = await addAccount();
    const [book] = await jsonOf(await call('GET', '/api/address-books'));
    const { contacts } = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts`));
    return { account, book, contacts, bookUrl };
  }

  it('adds an account, syncs its books and lists the cards', async () => {
    const { account, book, contacts } = await seeded();
    expect(book).toMatchObject({ accountId: account.id, name: 'Friends', readOnly: false, contactCount: 2 });
    expect(contacts.map((c: { formattedName: string }) => c.formattedName)).toEqual([
      'Ann Lee',
      'José Núñez',
    ]);
    expect(contacts[0]).toMatchObject({
      emails: [{ value: 'ann@work.test', types: ['work'], pref: true }],
      hasPhoto: true,
    });
    const accounts = await jsonOf(await call('GET', '/api/address-books/accounts'));
    expect(accounts).toEqual([
      expect.objectContaining({ id: account.id, bookCount: 1, contactCount: 2, lastError: null }),
    ]);
    expect(JSON.stringify(accounts)).not.toContain('pw');
    const stored = await pg.pool.query('SELECT password FROM carddav_accounts');
    expect(stored.rows[0].password).not.toBe('pw');
  });

  it('refuses a missing field, a plaintext public URL and a server that does not answer', async () => {
    expect((await call('POST', '/api/address-books/accounts', { serverUrl: 'https://x.test/' })).status).toBe(
      400,
    );
    const http = await call('POST', '/api/address-books/accounts', {
      serverUrl: 'http://dav.example.org/',
      username: 'a',
      password: 'b',
    });
    expect(await jsonOf(http)).toEqual({ error: 'Server URL must use HTTPS.' });
    dav.state.failWith = 'Authentication failed, check the username and app password';
    const res = await call('POST', '/api/address-books/accounts', {
      serverUrl: `${dav.origin}/`,
      username: 'a',
      password: 'b',
    });
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toEqual({
      error: 'Authentication failed, check the username and app password',
    });
    expect((await pg.pool.query('SELECT 1 FROM carddav_accounts')).rows).toEqual([]);
  });

  it('filters the list, gives the photo only as a data URI', async () => {
    const { book, contacts } = await seeded();
    const { contacts: found } = await jsonOf(
      await call('GET', `/api/address-books/${book.id}/contacts?q=nunez`),
    );
    expect(found.map((c: { formattedName: string }) => c.formattedName)).toEqual(['José Núñez']);
    const detail = await jsonOf(await call('GET', `/api/address-books/contacts/${contacts[0].id}`));
    expect(detail.photo).toBe(`data:image/png;base64,${PHOTO}`);
  });

  it('creates, updates and deletes a card on the server, keeping what Plimail does not model', async () => {
    const { book, contacts, bookUrl } = await seeded();
    const created = await call('POST', `/api/address-books/${book.id}/contacts`, {
      name: { given: 'Eve', family: 'Moss' },
      emails: [{ value: 'eve@example.org' }],
    });
    expect(created.status).toBe(201);
    const eve = await jsonOf(created);
    expect(eve).toMatchObject({
      formattedName: 'Eve Moss',
      emails: [{ value: 'eve@example.org', types: [], pref: false }],
    });
    expect(
      [...(dav.books.get(bookUrl)?.cards.values() ?? [])].some((c) => c.vcard.includes('FN:Eve Moss')),
    ).toBe(true);

    const annCard = contacts[0];
    const updated = await call('PUT', `/api/address-books/contacts/${annCard.id}`, {
      etag: annCard.etag,
      organization: 'Acme',
    });
    expect(updated.status).toBe(200);
    const after = await jsonOf(updated);
    expect(after).toMatchObject({ organization: 'Acme', formattedName: 'Ann Lee' });
    expect(after.etag).not.toBe(annCard.etag);
    const onServer = dav.books.get(bookUrl)?.cards.get(`${bookUrl}ann-lee.vcf`)?.vcard ?? '';
    expect(onServer).toContain('BDAY:19800203');
    expect(onServer).toContain('PHOTO');

    // The etag the client read is stale now.
    const stale = await call('PUT', `/api/address-books/contacts/${annCard.id}`, {
      etag: annCard.etag,
      organization: 'X',
    });
    expect(stale.status).toBe(409);
    expect((await jsonOf(stale)).code).toBe('conflict');

    const del = await call(
      'DELETE',
      `/api/address-books/contacts/${annCard.id}?etag=${encodeURIComponent(after.etag)}`,
    );
    expect(del.status).toBe(200);
    expect(dav.books.get(bookUrl)?.cards.has(`${bookUrl}ann-lee.vcf`)).toBe(false);
    expect((await call('GET', `/api/address-books/contacts/${annCard.id}`)).status).toBe(404);
  });

  it('answers 409 when the server refuses the precondition', async () => {
    const { contacts, bookUrl } = await seeded();
    const onServer = dav.books.get(bookUrl)?.cards.get(`${bookUrl}ann-lee.vcf`);
    if (onServer) onServer.etag = '"changed-elsewhere"';
    const res = await call('PUT', `/api/address-books/contacts/${contacts[0].id}`, {
      etag: contacts[0].etag,
      organization: 'Acme',
    });
    expect(res.status).toBe(409);
  });

  it('syncs again: a card changed and one removed on the server', async () => {
    const { account, book, bookUrl } = await seeded();
    dav.books.get(bookUrl)?.cards.delete(`${bookUrl}jose.vcf`);
    dav.addCard(bookUrl, 'ann-lee', card('ann-lee', 'Ann Lee-Moss', 'ann@work.test'));
    const res = await jsonOf(await call('POST', `/api/address-books/accounts/${account.id}/sync`));
    expect(res).toMatchObject({ ok: true, account: { contactCount: 1 } });
    const { contacts } = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts`));
    expect(contacts.map((c: { formattedName: string }) => c.formattedName)).toEqual(['Ann Lee-Moss']);
  });

  it('a failed sync is reported and stored', async () => {
    const { account } = await seeded();
    dav.state.failWith = 'CardDAV server did not respond (timed out)';
    const res = await jsonOf(await call('POST', `/api/address-books/accounts/${account.id}/sync`));
    expect(res).toMatchObject({ ok: false, error: 'CardDAV server did not respond (timed out)' });
    expect(res.account.lastError).toBe('CardDAV server did not respond (timed out)');
  });

  it('suggests recipients from the synced cards', async () => {
    await seeded();
    const res = await jsonOf(await call('GET', '/api/address-books/suggest?q=jose'));
    expect(res).toEqual({ suggestions: [{ name: 'José Núñez', email: 'jose@example.org', uid: 'jose' }] });
    const excluded = await jsonOf(
      await call('GET', '/api/address-books/suggest?q=jose&exclude=jose@example.org'),
    );
    expect(excluded.suggestions).toEqual([]);
    expect(await jsonOf(await call('GET', '/api/address-books/suggest?q='))).toEqual({ suggestions: [] });
  });

  it('refuses writes to a read-only book', async () => {
    dav.addBook('Shared', true);
    await addAccount();
    const [book] = await jsonOf(await call('GET', '/api/address-books'));
    const res = await call('POST', `/api/address-books/${book.id}/contacts`, { formattedName: 'X' });
    expect(res.status).toBe(400);
    expect((await jsonOf(res)).code).toBe('read_only_book');
  });

  it('CARDDAV_READ_ONLY: writes answer 503 and nothing reaches the server or the database', async () => {
    const { book, contacts } = await seeded();
    process.env.CARDDAV_READ_ONLY = 'yes';
    const before = dav.calls.length;
    const writes = [
      call('POST', `/api/address-books/${book.id}/contacts`, { formattedName: 'X' }),
      call('PUT', `/api/address-books/contacts/${contacts[0].id}`, {
        etag: contacts[0].etag,
        organization: 'X',
      }),
      call(
        'DELETE',
        `/api/address-books/contacts/${contacts[0].id}?etag=${encodeURIComponent(contacts[0].etag)}`,
      ),
    ];
    for (const res of await Promise.all(writes)) {
      expect(res.status).toBe(503);
      expect((await jsonOf(res)).code).toBe(CARDDAV_READ_ONLY_CODE);
    }
    expect(dav.calls.length).toBe(before);
    const { contacts: still } = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts`));
    expect(still).toEqual(contacts);
  });

  it('INV-24: every id of another user answers 404 and reaches no server', async () => {
    const { account, book, contacts } = await seeded();
    const before = dav.calls.length;
    const asBob = [
      call('PATCH', `/api/address-books/accounts/${account.id}`, { name: 'x' }, 'bob'),
      call('POST', `/api/address-books/accounts/${account.id}/sync`, undefined, 'bob'),
      call('DELETE', `/api/address-books/accounts/${account.id}`, undefined, 'bob'),
      call('GET', `/api/address-books/${book.id}/contacts`, undefined, 'bob'),
      call('GET', `/api/address-books/contacts/${contacts[0].id}`, undefined, 'bob'),
      call('POST', `/api/address-books/${book.id}/contacts`, { formattedName: 'X' }, 'bob'),
      call('PUT', `/api/address-books/contacts/${contacts[0].id}`, { etag: contacts[0].etag }, 'bob'),
      call('DELETE', `/api/address-books/contacts/${contacts[0].id}?etag=x`, undefined, 'bob'),
    ];
    for (const res of await Promise.all(asBob)) {
      expect(res.status).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Not found' });
    }
    expect(dav.calls.length).toBe(before);
    expect(await jsonOf(await call('GET', '/api/address-books', undefined, 'bob'))).toEqual([]);
    expect(await jsonOf(await call('GET', '/api/address-books/accounts', undefined, 'bob'))).toEqual([]);
    expect(await jsonOf(await call('GET', '/api/address-books/suggest?q=ann', undefined, 'bob'))).toEqual({
      suggestions: [],
    });
    // Still Ann's, unchanged.
    expect(await jsonOf(await call('GET', '/api/address-books/accounts'))).toEqual([
      expect.objectContaining({ id: account.id, name: 'dav.example.org' }),
    ]);
  });

  it('removes an account with its books and cards, nothing on the server', async () => {
    const { account } = await seeded();
    const before = dav.calls.length;
    expect((await call('DELETE', `/api/address-books/accounts/${account.id}`)).status).toBe(200);
    expect(dav.calls.length).toBe(before);
    expect((await pg.pool.query('SELECT 1 FROM carddav_cards')).rows).toEqual([]);
  });

  it('cannot read a stored password: the sync says so', async () => {
    const { account } = await seeded();
    await pg.pool.query('UPDATE carddav_accounts SET password = $1', [encrypt('pw', 'f'.repeat(64))]);
    const res = await jsonOf(await call('POST', `/api/address-books/accounts/${account.id}/sync`));
    expect(res).toMatchObject({ ok: false, error: 'The stored password cannot be read: enter it again' });
  });
});
