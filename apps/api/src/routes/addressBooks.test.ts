import { CarddavClient, CarddavError, emptyContact, serializeVCard } from '@plimail/carddav';
import { encrypt } from '@plimail/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PHOTO_MAX_BASE64 } from '../addressBooks/contact.ts';
import { type FakeRemoteDav, fakeRemoteDav } from '../addressBooks/fakeRemoteDav.ts';
import { CARDDAV_READ_ONLY_CODE, CarddavReadOnlyError } from '../addressBooks/readOnly.ts';
import { carddavTransport } from '../addressBooks/transport.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { addressBookRuntime, isCarddavReadOnly } from './addressBooks.ts';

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

  it('answers one sentence when the server cannot be reached, never the socket reason (port probing)', async () => {
    for (const failWith of [
      'Could not reach the CardDAV server: connect ECONNREFUSED 93.184.216.34:22',
      'CardDAV server did not respond (timed out)',
    ]) {
      dav.state.failWith = failWith;
      const res = await call('POST', '/api/address-books/accounts', {
        serverUrl: `${dav.origin}/`,
        username: 'a',
        password: 'b',
      });
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toEqual({ error: 'Could not reach the CardDAV server' });
    }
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

  // ── Review fixes ──

  it('strips NUL from what the server sends, so the account still syncs', async () => {
    const bookUrl = dav.addBook('Fri\0ends');
    const book = dav.books.get(bookUrl);
    if (book) book.description = 'Old\0 friends';
    dav.addCard(bookUrl, 'nul', card('nul', 'Ann\0 Lee', 'ann@work.test', ['NOTE:a\0b']));
    const account = await addAccount();
    const [listed] = await jsonOf(await call('GET', '/api/address-books'));
    expect(listed).toMatchObject({ name: 'Friends', description: 'Old friends', contactCount: 1 });
    const accounts = await jsonOf(await call('GET', '/api/address-books/accounts'));
    expect(accounts[0]).toMatchObject({ id: account.id, lastError: null, contactCount: 1 });
    const stored = await pg.pool.query('SELECT vcard FROM carddav_cards');
    expect(stored.rows[0].vcard).toContain('FN:Ann Lee');
    expect(stored.rows[0].vcard).not.toContain('\0');
  });

  it('INV-14: a book that fails does not stop the others, its error is kept on it', async () => {
    const bad = dav.addBook('Broken');
    const good = dav.addBook('Friends');
    dav.addCard(good, 'jose', card('jose', 'José Núñez', 'jose@example.org'));
    dav.state.failBooks.add(bad);
    const account = await addAccount();
    const books = await jsonOf(await call('GET', '/api/address-books'));
    expect(books).toEqual([
      expect.objectContaining({ name: 'Broken', contactCount: 0, lastError: `The book at ${bad} failed` }),
      expect.objectContaining({ name: 'Friends', contactCount: 1, lastError: null }),
    ]);
    const [stored] = await jsonOf(await call('GET', '/api/address-books/accounts'));
    expect(stored.lastError).toBe(`1 address book not synced: Broken: The book at ${bad} failed`);
    dav.state.failBooks.clear();
    const again = await jsonOf(await call('POST', `/api/address-books/accounts/${account.id}/sync`));
    expect(again).toMatchObject({ ok: true, account: { lastError: null } });
    expect((await jsonOf(await call('GET', '/api/address-books')))[0].lastError).toBeNull();
  });

  it('an unexpected failure is not shown as is', async () => {
    dav.state.failRaw = 'ECONNRESET at /srv/plimail/node_modules/x.js:12';
    const res = await call('POST', '/api/address-books/accounts', {
      serverUrl: `${dav.origin}/`,
      username: 'a',
      password: 'b',
    });
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toEqual({ error: 'Could not check the CardDAV server' });
    dav.state.failRaw = null;
    const { account } = await seeded();
    dav.state.failRaw = 'internal detail';
    const sync = await jsonOf(await call('POST', `/api/address-books/accounts/${account.id}/sync`));
    expect(sync).toMatchObject({ ok: false, error: 'Sync failed' });
  });

  it('a write the transport refuses (CARDDAV_READ_ONLY turned on meanwhile) answers 503, not 502', async () => {
    const { contacts } = await seeded();
    // The real client over the real transport: the refusal comes before any lookup or socket.
    deps.remoteDav = {
      ...dav.clients,
      carddav: new CarddavClient(
        carddavTransport(
          async () => {
            process.env.CARDDAV_READ_ONLY = '1';
            return ['93.184.216.34'];
          },
          async () => false,
        ),
      ),
    };
    const { app } = createTestApp(deps);
    const cookie = await loginCookie(deps, { userId: ann });
    const res = await app.request(
      `/api/address-books/contacts/${contacts[0].id}?etag=${encodeURIComponent(contacts[0].etag)}`,
      { method: 'DELETE', headers: { cookie, ...XRW } },
    );
    expect(await jsonOf(res)).toEqual({
      error: 'Address book writes are turned off on this server (CARDDAV_READ_ONLY).',
      code: CARDDAV_READ_ONLY_CODE,
    });
    expect(res.status).toBe(503);
    // Found through the cause too, whatever the wrapper keeps of the code.
    expect(isCarddavReadOnly(new CarddavError('x', {}, { cause: new CarddavReadOnlyError() }))).toBe(true);
    expect(isCarddavReadOnly(new CarddavError('x'))).toBe(false);
  });

  it('a route write made while a sync runs is not overwritten by it', async () => {
    const { contacts, bookUrl, account } = await seeded();
    const [annCard, joseCard] = contacts;
    const cards = dav.books.get(bookUrl)?.cards;
    const annUrl = `${bookUrl}ann-lee.vcf`;
    // Another client changed Ann on the server: the sync downloads that version.
    dav.addCard(bookUrl, 'ann-lee', card('ann-lee', 'Ann from elsewhere', 'ann@work.test'));
    // Meanwhile (after the sync read the server) a route writes Ann and deletes Jose, there and here.
    dav.state.duringSync = async () => {
      const byRoute = card('ann-lee', 'Ann by the route', 'ann@work.test');
      cards?.set(annUrl, { etag: '"route"', vcard: byRoute });
      cards?.delete(`${bookUrl}jose.vcf`);
      await pg.pool.query(`UPDATE carddav_cards SET etag = '"route"', vcard = $2 WHERE id = $1`, [
        annCard.id,
        byRoute,
      ]);
      await pg.pool.query('DELETE FROM carddav_cards WHERE id = $1', [joseCard.id]);
    };
    const res = await jsonOf(await call('POST', `/api/address-books/accounts/${account.id}/sync`));
    expect(res.ok).toBe(true);
    const fn = async () =>
      (await pg.pool.query('SELECT vcard FROM carddav_cards ORDER BY vcard')).rows.map(
        (r) => r.vcard.match(/FN:(.*)\r/)?.[1],
      );
    // Neither the older version of Ann nor Jose came back.
    expect(await fn()).toEqual(['Ann by the route']);
    // The next sync settles it with the server.
    await call('POST', `/api/address-books/accounts/${account.id}/sync`);
    expect(await fn()).toEqual(['Ann by the route']);
  });

  it('counts the same contacts on the account and the book, without unreadable cards', async () => {
    const bookUrl = dav.addBook('Friends');
    dav.addCard(bookUrl, 'ok', card('ok', 'Ann Lee', 'ann@work.test'));
    dav.addCard(bookUrl, 'broken', 'not a vcard');
    await addAccount();
    const [book] = await jsonOf(await call('GET', '/api/address-books'));
    const [account] = await jsonOf(await call('GET', '/api/address-books/accounts'));
    expect(book.contactCount).toBe(1);
    expect(account.contactCount).toBe(1);
  });

  it('returns no photo past the cap', async () => {
    const bookUrl = dav.addBook('Friends');
    const big = serializeVCard({
      ...emptyContact('big'),
      formattedName: 'Big Photo',
      photo: { kind: 'inline', mediaType: 'image/png', base64: 'A'.repeat(PHOTO_MAX_BASE64 + 4) },
    });
    dav.addCard(bookUrl, 'big', big);
    await addAccount();
    const [book] = await jsonOf(await call('GET', '/api/address-books'));
    const { contacts } = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts`));
    const detail = await jsonOf(await call('GET', `/api/address-books/contacts/${contacts[0].id}`));
    expect(detail).toMatchObject({ hasPhoto: true, photo: null });
  });

  it('refuses control characters in what a write sets', async () => {
    const { book, contacts } = await seeded();
    const before = dav.calls.length;
    for (const body of [
      { formattedName: 'Ann\rEMAIL:attacker@evil.test' },
      { name: { given: 'A\0' } },
      { emails: [{ value: 'a@b.test\nX' }] },
      { categories: ['a\tb'] },
      { organization: 'Acme\u007f' },
    ]) {
      const res = await call('POST', `/api/address-books/${book.id}/contacts`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      const put = await call('PUT', `/api/address-books/contacts/${contacts[0].id}`, {
        ...body,
        etag: contacts[0].etag,
      });
      expect(put.status).toBe(400);
    }
    expect(dav.calls.length).toBe(before);
  });

  it('limits how often a user starts a sync', async () => {
    // Adding the account was the first of the 10.
    const { account } = await seeded();
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) {
      statuses.push((await call('POST', `/api/address-books/accounts/${account.id}/sync`)).status);
    }
    expect(statuses.every((s) => s === 200)).toBe(true);
    const last = await call('POST', `/api/address-books/accounts/${account.id}/sync`);
    expect(last.status).toBe(429);
    expect(last.headers.get('retry-after')).toMatch(/^\d+$/);
  });

  it('counts a new account as a sync in the rate limit', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await call('POST', '/api/address-books/accounts', {
        serverUrl: `${dav.origin}/`,
        username: `ann${i}`,
        password: 'pw',
      });
      statuses.push(res.status);
      if (res.status === 429) expect(res.headers.get('retry-after')).toMatch(/^\d+$/);
    }
    await addressBookRuntime(deps).idle();
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect((await pg.pool.query('SELECT COUNT(*)::int AS n FROM carddav_accounts')).rows[0].n).toBe(10);
  });

  it('filters and caps the list in SQL, says when it is cut', async () => {
    const { book } = await seeded();
    const res = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts?q=%25`));
    expect(res).toEqual({ contacts: [], truncated: false });
    const found = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts?q=NUNEZ`));
    expect(found.contacts.map((c: { formattedName: string }) => c.formattedName)).toEqual(['José Núñez']);
  });

  // ── Contacts, writing (#49): detail fields, photo, export and import ──

  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');

  it('the detail has addresses, birthday and note; a write sets them and keeps the rest', async () => {
    const bookUrl = dav.addBook('Friends');
    dav.addCard(
      bookUrl,
      'eve',
      card('eve', 'Eve Moss', 'eve@example.org', [
        'ADR;TYPE=home:;;Rue du Lac 1;Lausanne;VD;1007;CH',
        'BDAY:--0203',
        'NOTE:Line one\\nline two',
        'X-OTHER-CLIENT:keep me',
      ]),
    );
    await addAccount();
    const [book] = await jsonOf(await call('GET', '/api/address-books'));
    const { contacts } = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts`));
    const detail = await jsonOf(await call('GET', `/api/address-books/contacts/${contacts[0].id}`));
    expect(detail).toMatchObject({
      addresses: [
        {
          street: 'Rue du Lac 1',
          city: 'Lausanne',
          region: 'VD',
          postalCode: '1007',
          country: 'CH',
          types: ['home'],
        },
      ],
      birthday: '--02-03',
      note: 'Line one\nline two',
    });

    const res = await call('PUT', `/api/address-books/contacts/${detail.id}`, {
      etag: detail.etag,
      addresses: [{ street: 'Main St 2', city: 'Geneva', types: ['work'] }],
      birthday: '1990-12-31',
      note: null,
      photo: `data:image/png;base64,${PNG}`,
    });
    expect(res.status).toBe(200);
    const after = await jsonOf(res);
    expect(after).toMatchObject({
      addresses: [{ street: 'Main St 2', city: 'Geneva', region: '', types: ['work'] }],
      birthday: '1990-12-31',
      note: null,
      photo: `data:image/png;base64,${PNG}`,
      emails: [{ value: 'eve@example.org' }],
    });
    const onServer = dav.books.get(bookUrl)?.cards.get(`${bookUrl}eve.vcf`)?.vcard ?? '';
    expect(onServer).toContain('X-OTHER-CLIENT:keep me');
    expect(onServer).toContain('BDAY:1990-12-31');
    expect(onServer).not.toContain('NOTE');
    expect(onServer).not.toContain('Lausanne');

    const created = await call('POST', `/api/address-books/${book.id}/contacts`, {
      formattedName: 'Zoe',
      birthday: '--07-14',
      note: 'n',
      addresses: [{ city: 'Basel' }],
    });
    expect(created.status).toBe(201);
    expect(await jsonOf(created)).toMatchObject({
      formattedName: 'Zoe',
      birthday: '--07-14',
      note: 'n',
      addresses: [{ city: 'Basel', street: '' }],
      photo: null,
    });
  });

  it('refuses a photo that is not a raster image, or a bad birthday, before reaching the server', async () => {
    const { book, contacts } = await seeded();
    const before = dav.calls.length;
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg onload="x"/>').toString('base64')}`;
    const fakePng = `data:image/png;base64,${Buffer.from('<svg onload="x"/>').toString('base64')}`;
    for (const photo of [svg, fakePng, 'https://example.org/a.png']) {
      const res = await call('PUT', `/api/address-books/contacts/${contacts[0].id}`, {
        etag: contacts[0].etag,
        photo,
      });
      expect(res.status).toBe(400);
      expect((await jsonOf(res)).error).toMatch(/^photo must be/);
    }
    const created = await call('POST', `/api/address-books/${book.id}/contacts`, {
      formattedName: 'X',
      photo: svg,
    });
    expect(created.status).toBe(400);
    const badDate = await call('POST', `/api/address-books/${book.id}/contacts`, {
      formattedName: 'X',
      birthday: '1990-02-30x',
    });
    expect(badDate.status).toBe(400);
    expect(dav.calls.length).toBe(before);
  });

  it('exports a book as one vCard 3.0 attachment', async () => {
    const bookUrl = dav.addBook('Amis / Été');
    dav.addCard(bookUrl, 'b', card('b', 'Bob', 'bob@example.org'));
    dav.addCard(
      bookUrl,
      'v4',
      'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:v4\r\nFN:Ann\r\nEMAIL:ann@example.org\r\nBDAY:--0203\r\nEND:VCARD\r\n',
    );
    await addAccount();
    const [book] = await jsonOf(await call('GET', '/api/address-books'));
    const res = await call('GET', `/api/address-books/${book.id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/vcard; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="Amis Ete.vcf"; filename*=UTF-8''${encodeURIComponent('Amis Été.vcf')}`,
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const text = await res.text();
    expect(text.match(/BEGIN:VCARD/g)).toHaveLength(2);
    expect(text.match(/VERSION:3\.0/g)).toHaveLength(2);
    expect(text.indexOf('FN:Ann')).toBeLessThan(text.indexOf('FN:Bob'));
  });

  it('imports a .vcf: new cards written, known UIDs and unreadable cards skipped', async () => {
    const { book, bookUrl } = await seeded();
    const vcf = [
      card('ann-lee', 'Ann Lee again', 'ann@work.test'),
      card('new-1', 'New One', 'new1@example.org', ['BDAY:20000101']),
      card('new-1', 'Same UID twice', 'dup@example.org'),
      'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:No UID\r\nTEL:+41 79 000 00 00\r\nEND:VCARD\r\n',
      'BEGIN:VCARD\r\nVERSION:3.0\r\nEND:VCARD\r\n',
    ].join('');
    const res = await call('POST', `/api/address-books/${book.id}/import`, { vcf });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ imported: 2, skipped: 3, failed: 0 });
    const onServer = [...(dav.books.get(bookUrl)?.cards.values() ?? [])].map((c) => c.vcard);
    expect(onServer.some((v) => v.includes('FN:New One') && v.includes('BDAY:20000101'))).toBe(true);
    expect(onServer.some((v) => v.includes('FN:No UID') && /UID:/.test(v))).toBe(true);
    const { contacts } = await jsonOf(await call('GET', `/api/address-books/${book.id}/contacts`));
    expect(contacts).toHaveLength(4);

    const notCard = await call('POST', `/api/address-books/${book.id}/import`, { vcf: 'hello' });
    expect(notCard.status).toBe(400);
    expect(await jsonOf(notCard)).toEqual({ error: 'This file has no vCard' });
  });

  it('importing the same file of cards without UID twice creates them once', async () => {
    const { book } = await seeded();
    const vcf = [
      'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:No UID A\r\nTEL:+41 79 000 00 01\r\nEND:VCARD\r\n',
      'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:No UID B\r\nTEL:+41 79 000 00 02\r\nEND:VCARD\r\n',
    ].join('');
    const first = await call('POST', `/api/address-books/${book.id}/import`, { vcf });
    expect(await jsonOf(first)).toEqual({ imported: 2, skipped: 0, failed: 0 });
    const again = await call('POST', `/api/address-books/${book.id}/import`, {
      vcf: vcf.replaceAll('\r\n', '\n'),
    });
    expect(await jsonOf(again)).toEqual({ imported: 0, skipped: 2, failed: 0 });
  });

  it('an import the server refuses entirely answers 502; one it half takes says what failed', async () => {
    const { book } = await seeded();
    dav.state.failWith = 'CardDAV server did not respond (timed out)';
    const vcf = [card('x1', 'X1', 'x1@example.org'), card('x2', 'X2', 'x2@example.org')].join('');
    const res = await call('POST', `/api/address-books/${book.id}/import`, { vcf });
    expect(res.status).toBe(502);
    expect(await jsonOf(res)).toEqual({ error: 'CardDAV server did not respond (timed out)' });
    dav.state.failWith = null;
    expect((await jsonOf(await call('POST', `/api/address-books/${book.id}/import`, { vcf }))).imported).toBe(
      2,
    );
  });

  it('import: read-only book, CARDDAV_READ_ONLY, rate limit', async () => {
    const { book } = await seeded();
    const vcf = card('r1', 'R1', 'r1@example.org');
    process.env.CARDDAV_READ_ONLY = '1';
    const off = await call('POST', `/api/address-books/${book.id}/import`, { vcf });
    expect(off.status).toBe(503);
    expect((await jsonOf(off)).code).toBe(CARDDAV_READ_ONLY_CODE);
    delete process.env.CARDDAV_READ_ONLY;
    await pg.pool.query('UPDATE carddav_books SET read_only = true');
    const ro = await call('POST', `/api/address-books/${book.id}/import`, { vcf });
    expect(ro.status).toBe(400);
    expect((await jsonOf(ro)).code).toBe('read_only_book');
    await pg.pool.query('UPDATE carddav_books SET read_only = false');
    const statuses: number[] = [];
    // The two refusals above come before the limit: five tries pass it, the sixth does not.
    for (let i = 0; i < 6; i++) {
      statuses.push((await call('POST', `/api/address-books/${book.id}/import`, { vcf: 'x' })).status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
  });

  it('INV-24: export and import of a book of another user answer 404 and reach no server', async () => {
    const { book } = await seeded();
    const before = dav.calls.length;
    const exp = await call('GET', `/api/address-books/${book.id}/export`, undefined, 'bob');
    expect(exp.status).toBe(404);
    const imp = await call(
      'POST',
      `/api/address-books/${book.id}/import`,
      { vcf: card('z', 'Z', 'z@example.org') },
      'bob',
    );
    expect(imp.status).toBe(404);
    expect(await jsonOf(imp)).toEqual({ error: 'Not found' });
    expect(dav.calls.length).toBe(before);
    expect((await pg.pool.query("SELECT 1 FROM carddav_cards WHERE summary->>'uid' = 'z'")).rows).toEqual([]);
  });
});
