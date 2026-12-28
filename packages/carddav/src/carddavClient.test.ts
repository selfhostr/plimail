import { beforeEach, describe, expect, it } from 'vitest';
import {
  BASIC_ORIGINS_MAX,
  bindCredentials,
  CarddavClient,
  type CarddavTransport,
  type SyncState,
} from './carddavClient.ts';
import { CarddavConflictError, CarddavError } from './errors.ts';

type Seen = { method: string; url: string; headers: Record<string, string>; body: string };
type Handler = (req: Seen) => Response | Promise<Response>;

function fakeTransport(handler: Handler) {
  const seen: Seen[] = [];
  const transport: CarddavTransport = {
    async fetch(url, init) {
      const req: Seen = {
        method: String(init.method),
        url,
        headers: { ...(init.headers as Record<string, string>) },
        body: typeof init.body === 'string' ? init.body : '',
      };
      seen.push(req);
      return handler(req);
    },
    async validateHost() {
      return null;
    },
  };
  return { transport, seen };
}

const xml = (body: string, status = 207, headers: Record<string, string> = {}): Response =>
  new Response(`<?xml version="1.0" encoding="utf-8"?>\n${body}`, {
    status,
    headers: { 'content-type': 'application/xml; charset=utf-8', ...headers },
  });
const ms = (...parts: string[]): string =>
  `<d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/">${parts.join('')}</d:multistatus>`;
const resp = (href: string, props: string, status = 'HTTP/1.1 200 OK'): string =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>${status}</d:status></d:propstat></d:response>`;
const bare = (href: string, status: string): string =>
  `<d:response><d:href>${href}</d:href><d:status>${status}</d:status></d:response>`;

const ORIGIN = 'https://dav.test';
const BOOK = `${ORIGIN}/u/book/`;
const creds = () => bindCredentials(ORIGIN, { username: 'u', password: 'pw' });
const card = (uid: string, fn: string) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${fn}\r\nEND:VCARD`;

// An in-memory address book that keeps a change log, so sync tokens name a point in it.
class FakeBook {
  cards = new Map<string, { etag: string; vcard: string }>();
  log: { path: string; deleted: boolean }[] = [];
  syncSupported = true;
  pageSize = Number.POSITIVE_INFINITY;
  forgottenBefore = 0;
  ctag = 0;
  #n = 0;

  put(name: string, vcard: string): string {
    const path = `/u/book/${name}`;
    const etag = `"e${++this.#n}"`;
    this.cards.set(path, { etag, vcard });
    this.log.push({ path, deleted: false });
    this.ctag++;
    return etag;
  }

  remove(name: string): void {
    const path = `/u/book/${name}`;
    this.cards.delete(path);
    this.log.push({ path, deleted: true });
    this.ctag++;
  }

  handle: Handler = (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === 'PROPFIND' && req.headers.Depth === '0') {
      return xml(
        ms(
          resp(
            path,
            `<cs:getctag>c${this.ctag}</cs:getctag><d:sync-token>t-${this.log.length}</d:sync-token>`,
          ),
        ),
      );
    }
    if (req.method === 'PROPFIND') {
      const rows = [...this.cards].map(([p, c]) =>
        resp(p, `<d:getetag>${c.etag}</d:getetag><d:resourcetype/>`),
      );
      return xml(
        ms(resp('/u/book/', '<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>'), ...rows),
      );
    }
    if (req.method === 'REPORT' && req.body.includes('sync-collection')) {
      if (!this.syncSupported) return new Response('', { status: 501 });
      const raw = /<d:sync-token>(.*)<\/d:sync-token>/.exec(req.body)?.[1] ?? '';
      const from = raw === '' ? 0 : Number(raw.replace('t-', ''));
      if (raw !== '' && from < this.forgottenBefore) {
        return xml('<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>', 403);
      }
      const to = Math.min(this.log.length, from + this.pageSize);
      const latest = new Map<string, boolean>();
      for (const entry of this.log.slice(from, to)) latest.set(entry.path, entry.deleted);
      const rows = [...latest].map(([p, deleted]) => {
        const c = this.cards.get(p);
        return deleted || !c
          ? bare(p, 'HTTP/1.1 404 Not Found')
          : resp(p, `<d:getetag>${c.etag}</d:getetag>`);
      });
      if (to < this.log.length) rows.push(bare('/u/book/', 'HTTP/1.1 507 Insufficient Storage'));
      return xml(
        ms(...rows).replace('</d:multistatus>', `<d:sync-token>t-${to}</d:sync-token></d:multistatus>`),
      );
    }
    if (req.method === 'REPORT' && req.body.includes('addressbook-multiget')) {
      const hrefs = [...req.body.matchAll(/<d:href>([^<]*)<\/d:href>/g)].map((m) => m[1] ?? '');
      return xml(
        ms(
          ...hrefs.map((h) => {
            const c = this.cards.get(h);
            return c
              ? resp(h, `<d:getetag>${c.etag}</d:getetag><card:address-data>${c.vcard}</card:address-data>`)
              : bare(h, 'HTTP/1.1 404 Not Found');
          }),
        ),
      );
    }
    return new Response('', { status: 405 });
  };
}

describe('discover', () => {
  it('sends no password before the challenge, follows the well-known redirect, then reads the home set', async () => {
    const { transport, seen } = fakeTransport((req) => {
      if (!req.headers.Authorization)
        return new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' } });
      const path = new URL(req.url).pathname;
      if (path === '/') return xml(ms(resp('/', '')), 207);
      if (path === '/.well-known/carddav')
        return new Response('', { status: 301, headers: { Location: '/dav/' } });
      if (path === '/dav/')
        return xml(
          ms(
            resp(
              '/dav/',
              '<d:current-user-principal><d:href>/dav/principals/u/</d:href></d:current-user-principal>',
            ),
          ),
        );
      if (path === '/dav/principals/u/')
        return xml(
          ms(
            resp(
              path,
              '<card:addressbook-home-set><d:href>/dav/books/u/</d:href></card:addressbook-home-set>',
            ),
          ),
        );
      return new Response('', { status: 404 });
    });
    const client = new CarddavClient(transport);
    const found = await client.discover(`${ORIGIN}/`, creds());
    expect(found).toEqual({ principal: `${ORIGIN}/dav/principals/u/`, home: `${ORIGIN}/dav/books/u/` });
    expect(seen[0]?.headers.Authorization).toBeUndefined();
    expect(seen[1]?.headers.Authorization).toBe(`Basic ${Buffer.from('u:pw').toString('base64')}`);
    // Once Basic is known to work, it goes up front.
    expect(seen.slice(2).every((r) => r.headers.Authorization)).toBe(true);
  });

  it('does not follow a redirect to another origin, and names it', async () => {
    const { transport, seen } = fakeTransport(
      () => new Response('', { status: 301, headers: { Location: 'https://evil.test/dav/' } }),
    );
    const err = await new CarddavClient(transport).discover(`${ORIGIN}/`, creds()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CarddavError);
    expect((err as CarddavError).otherOrigin).toBe('https://evil.test/dav/');
    expect(seen.every((r) => r.url.startsWith(ORIGIN))).toBe(true);
  });

  it('stops at a refused password', async () => {
    const { transport, seen } = fakeTransport(
      () => new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic' } }),
    );
    await expect(new CarddavClient(transport).discover(`${ORIGIN}/`, creds())).rejects.toMatchObject({
      status: 401,
    });
    expect(seen).toHaveLength(2);
  });
});

describe('listAddressBooks', () => {
  it('keeps address books only, and sets apart one on another origin', async () => {
    const { transport } = fakeTransport(() =>
      xml(
        ms(
          resp('/u/', '<d:resourcetype><d:collection/></d:resourcetype>'),
          resp(
            '/u/book/',
            '<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>Perso</d:displayname><cs:getctag>c1</cs:getctag><d:sync-token>t-1</d:sync-token><d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>',
          ),
          resp(
            '/u/work%20book/',
            '<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:supported-report-set><d:supported-report><d:report><d:sync-collection/></d:report></d:supported-report></d:supported-report-set>',
          ),
          resp(
            '/u/cal/',
            '<d:resourcetype><d:collection/><c:calendar xmlns:c="urn:ietf:params:xml:ns:caldav"/></d:resourcetype>',
          ),
          resp(
            'https://other.test/b/',
            '<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>',
          ),
        ),
      ),
    );
    const { books, elsewhere } = await new CarddavClient(transport).listAddressBooks(`${ORIGIN}/u/`, creds());
    expect(books).toEqual([
      {
        url: BOOK,
        name: 'Perso',
        description: null,
        ctag: 'c1',
        syncToken: 't-1',
        supportsSync: true,
        readOnly: true,
      },
      {
        url: `${ORIGIN}/u/work%20book/`,
        name: 'work book',
        description: null,
        ctag: null,
        syncToken: null,
        supportsSync: true,
        readOnly: false,
      },
    ]);
    expect(elsewhere.map((b) => b.url)).toEqual(['https://other.test/b/']);
  });
});

describe('syncAddressBook', () => {
  let book: FakeBook;
  let client: CarddavClient;
  let seen: Seen[];
  beforeEach(() => {
    book = new FakeBook();
    const fake = fakeTransport(book.handle);
    client = new CarddavClient(fake.transport);
    seen = fake.seen;
  });

  it('pulls everything on the first run, then only what changed', async () => {
    book.put('a.vcf', card('a', 'Ann'));
    book.put('b.vcf', card('b', 'Bob'));
    const first = await client.syncAddressBook(BOOK, null, creds());
    expect(first.method).toBe('sync-collection');
    expect(first.changed.map((c) => c.url).sort()).toEqual([`${BOOK}a.vcf`, `${BOOK}b.vcf`]);
    expect(first.changed.find((c) => c.url.endsWith('a.vcf'))?.vcard).toContain('FN:Ann');
    expect(first.removed).toEqual([]);
    expect(first.state.syncToken).toBe('t-2');

    book.put('a.vcf', card('a', 'Ann B'));
    book.remove('b.vcf');
    book.put('c.vcf', card('c', 'Cat'));
    seen.length = 0;
    const second = await client.syncAddressBook(BOOK, first.state, creds());
    expect(second.changed.map((c) => c.url).sort()).toEqual([`${BOOK}a.vcf`, `${BOOK}c.vcf`]);
    expect(second.removed).toEqual([`${BOOK}b.vcf`]);
    expect(Object.keys(second.state.cards).sort()).toEqual([`${BOOK}a.vcf`, `${BOOK}c.vcf`]);
    expect(seen.some((r) => r.method === 'PROPFIND')).toBe(false);
  });

  it('follows truncated answers until the server has sent every change', async () => {
    book.pageSize = 2;
    for (const n of ['a', 'b', 'c', 'd', 'e']) book.put(`${n}.vcf`, card(n, n));
    const result = await client.syncAddressBook(BOOK, null, creds());
    expect(result.changed).toHaveLength(5);
    expect(result.state.syncToken).toBe('t-5');
  });

  it('starts over when the server forgot the token, and reports what disappeared meanwhile', async () => {
    book.put('a.vcf', card('a', 'Ann'));
    book.put('b.vcf', card('b', 'Bob'));
    const first = await client.syncAddressBook(BOOK, null, creds());
    book.remove('b.vcf');
    book.forgottenBefore = 100;
    seen.length = 0;
    const second = await client.syncAddressBook(BOOK, first.state, creds());
    expect(second.method).toBe('sync-collection');
    expect(second.removed).toEqual([`${BOOK}b.vcf`]);
    // Ann did not change: her card is not downloaded again.
    expect(second.changed).toEqual([]);
    expect(seen.filter((r) => r.body.includes('addressbook-multiget'))).toHaveLength(0);
  });

  it('falls back to the ctag and etags when sync-collection is not supported', async () => {
    book.syncSupported = false;
    book.put('a.vcf', card('a', 'Ann'));
    book.put('b.vcf', card('b', 'Bob'));
    const first = await client.syncAddressBook(BOOK, null, creds());
    expect(first.method).toBe('etag');
    expect(first.changed).toHaveLength(2);

    seen.length = 0;
    const idle = await client.syncAddressBook(BOOK, first.state, creds());
    expect(idle.method).toBe('unchanged');
    expect(seen.filter((r) => r.method === 'PROPFIND')).toHaveLength(1);

    book.put('b.vcf', card('b', 'Bobby'));
    book.remove('a.vcf');
    const next = await client.syncAddressBook(BOOK, idle.state, creds());
    expect(next.method).toBe('etag');
    expect(next.changed.map((c) => c.vcard)).toEqual([card('b', 'Bobby').replace(/\r\n/g, '\n')]);
    expect(next.removed).toEqual([`${BOOK}a.vcf`]);
  });

  it('treats a truncated etag listing as an error, never as deletions', async () => {
    const { transport } = fakeTransport((req) =>
      req.method === 'REPORT'
        ? new Response('', { status: 501 })
        : req.headers.Depth === '0'
          ? xml(ms(resp('/u/book/', '<cs:getctag>c9</cs:getctag>')))
          : xml(
              ms(
                resp('/u/book/a.vcf', '<d:getetag>"1"</d:getetag>'),
                bare('/u/book/', 'HTTP/1.1 507 Insufficient Storage'),
              ),
            ),
    );
    const previous: SyncState = {
      syncToken: null,
      ctag: 'c1',
      cards: { [`${BOOK}a.vcf`]: '"1"', [`${BOOK}b.vcf`]: '"2"' },
    };
    await expect(new CarddavClient(transport).syncAddressBook(BOOK, previous, creds())).rejects.toThrow(
      /truncated/,
    );
  });

  it('fails when the server leaves a card out of a multiget, rather than skipping it', async () => {
    book.put('a.vcf', card('a', 'Ann'));
    const original = book.handle;
    book.handle = (req) => (req.body.includes('addressbook-multiget') ? xml(ms()) : original(req));
    const fake = fakeTransport(book.handle);
    await expect(new CarddavClient(fake.transport).syncAddressBook(BOOK, null, creds())).rejects.toThrow(
      /did not return 1 card/,
    );
  });

  it('reports a card deleted between the report and the multiget as removed', async () => {
    book.put('a.vcf', card('a', 'Ann'));
    const first = await client.syncAddressBook(BOOK, null, creds());
    book.put('a.vcf', card('a', 'Ann 2'));
    const original = book.handle;
    const fake = fakeTransport((req) => {
      if (req.body.includes('addressbook-multiget')) book.cards.delete('/u/book/a.vcf');
      return original(req);
    });
    const next = await new CarddavClient(fake.transport).syncAddressBook(BOOK, first.state, creds());
    expect(next.removed).toEqual([`${BOOK}a.vcf`]);
    expect(next.state.cards).toEqual({});
  });
});

describe('writes', () => {
  it('updates under If-Match and reports a 412 as a conflict, without retrying', async () => {
    const { transport, seen } = fakeTransport(() => new Response('', { status: 412 }));
    const err = await new CarddavClient(transport)
      .updateCard(`${BOOK}a.vcf`, card('a', 'x'), 'abc', creds())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CarddavConflictError);
    expect(err).toMatchObject({ url: `${BOOK}a.vcf`, expectedEtag: 'abc', status: 412 });
    expect(seen.map((r) => [r.method, r.headers['If-Match'], r.headers['Content-Type']])).toEqual([
      ['PUT', '"abc"', 'text/vcard; charset=utf-8'],
    ]);
  });

  it('returns the new etag of a write', async () => {
    const { transport } = fakeTransport(() => new Response(null, { status: 204, headers: { ETag: '"e2"' } }));
    await expect(
      new CarddavClient(transport).updateCard(`${BOOK}a.vcf`, card('a', 'x'), '"e1"', creds()),
    ).resolves.toEqual({ url: `${BOOK}a.vcf`, etag: '"e2"' });
  });

  it('creates under If-None-Match, so an existing card is never replaced', async () => {
    const { transport, seen } = fakeTransport(() => new Response('', { status: 412 }));
    await expect(
      new CarddavClient(transport).createCard(BOOK, card('a b', 'x'), creds(), { uid: 'a b' }),
    ).rejects.toBeInstanceOf(CarddavConflictError);
    expect(seen[0]?.url).toBe(`${BOOK}a_b.vcf`);
    expect(seen[0]?.headers['If-None-Match']).toBe('*');
  });

  it('reads a card back at the address it was created under, null when there is none', async () => {
    const { transport, seen } = fakeTransport((req) =>
      req.url.endsWith('/a_b.vcf')
        ? new Response(card('a b', 'x'), { status: 200, headers: { etag: '"e1"' } })
        : new Response('', { status: 404 }),
    );
    const client = new CarddavClient(transport);
    expect(await client.getCreated(BOOK, 'a b', creds())).toEqual({
      url: `${BOOK}a_b.vcf`,
      etag: '"e1"',
      vcard: card('a b', 'x'),
    });
    expect(await client.getCreated(BOOK, 'c', creds())).toBeNull();
    expect(seen.map((r) => r.method)).toEqual(['GET', 'GET']);
  });

  it('deletes under If-Match and reports a 412 as a conflict', async () => {
    const { transport, seen } = fakeTransport(() => new Response('', { status: 412 }));
    await expect(
      new CarddavClient(transport).deleteCard(`${BOOK}a.vcf`, '"e1"', creds()),
    ).rejects.toBeInstanceOf(CarddavConflictError);
    expect(seen.map((r) => [r.method, r.headers['If-Match']])).toEqual([['DELETE', '"e1"']]);
  });

  it('sends an empty body with a delete, so the request has a Content-Length', async () => {
    const bodies: unknown[] = [];
    const transport: CarddavTransport = {
      async fetch(_url, init) {
        bodies.push(init.body);
        return new Response(null, { status: 204 });
      },
      async validateHost() {
        return null;
      },
    };
    await new CarddavClient(transport).deleteCard(`${BOOK}a.vcf`, '"e1"', creds());
    expect(bodies).toEqual(['']);
  });

  it('keeps the code of a transport refusal, so the caller can tell it from a network failure', async () => {
    class Refused extends Error {
      readonly code = 'carddav_read_only';
      readonly status = 503;
    }
    const transport: CarddavTransport = {
      async fetch() {
        throw new Refused('Address book writes are turned off');
      },
      async validateHost() {
        return null;
      },
    };
    const err = await new CarddavClient(transport)
      .deleteCard(`${BOOK}a.vcf`, '"e1"', creds())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CarddavError);
    expect(err).toMatchObject({ code: 'carddav_read_only', message: 'Address book writes are turned off' });
    expect((err as Error).cause).toBeInstanceOf(Refused);
    // A plain network failure keeps the usual words and carries no code.
    const down: CarddavTransport = {
      async fetch() {
        throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
      },
      async validateHost() {
        return null;
      },
    };
    const failed = await new CarddavClient(down)
      .deleteCard(`${BOOK}a.vcf`, '"e1"', creds())
      .catch((e: unknown) => e);
    expect(failed).toMatchObject({ message: 'Could not reach the CardDAV server: connect ECONNREFUSED' });
    expect((failed as { code?: string }).code).toBeUndefined();
  });

  it('refuses an update or delete with no known etag, without a request', async () => {
    const { transport, seen } = fakeTransport(() => new Response('', { status: 204 }));
    const client = new CarddavClient(transport);
    await expect(client.updateCard(`${BOOK}a.vcf`, 'x', '', creds())).rejects.toThrow(/not known/);
    await expect(client.deleteCard(`${BOOK}a.vcf`, '', creds())).rejects.toThrow(/not known/);
    expect(seen).toHaveLength(0);
  });
});

describe('origins held as Basic', () => {
  it(`remembers at most ${BASIC_ORIGINS_MAX}, the oldest first out`, async () => {
    const { transport } = fakeTransport((req) =>
      req.headers.Authorization
        ? xml(ms())
        : new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' } }),
    );
    const client = new CarddavClient(transport);
    for (let i = 0; i <= BASIC_ORIGINS_MAX; i++) {
      const origin = `https://dav${i}.test`;
      await client
        .listAddressBooks(`${origin}/books/`, bindCredentials(origin, { username: 'u', password: 'pw' }))
        .catch(() => {});
    }
    expect(client.basicOriginsHeld).toBe(BASIC_ORIGINS_MAX);
  });
});
