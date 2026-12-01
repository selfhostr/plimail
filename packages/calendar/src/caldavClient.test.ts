import { describe, expect, it } from 'vitest';
import {
  bindCredentials,
  CaldavClient,
  CaldavError,
  digestHeader,
  hrefKey,
  MAX_RESPONSE_BYTES,
  parseCalendars,
  parseResources,
  ResponseTooLargeError,
} from './caldavClient.ts';
import { fakeTransport, multistatus, response, type SeenRequest, xml } from './testing/fakeDav.ts';

const SERVER = 'https://cloud.example.org/remote.php/dav/';
const creds = () => bindCredentials(SERVER, { username: 'ann', password: 's3cret' });
const BASIC = `Basic ${Buffer.from('ann:s3cret').toString('base64')}`;

// A Nextcloud-like server: Basic auth, principal, home, three collections.
function nextcloud(req: SeenRequest): Response {
  if (req.headers.Authorization !== BASIC) {
    return new Response('', { status: 401, headers: { 'www-authenticate': 'Basic realm="Nextcloud"' } });
  }
  const path = new URL(req.url).pathname;
  if (req.method === 'PROPFIND' && path === '/remote.php/dav/') {
    return xml(
      multistatus(
        response(
          '/remote.php/dav/',
          '<d:current-user-principal><d:href>/remote.php/dav/principals/users/ann/</d:href></d:current-user-principal>',
        ),
      ),
    );
  }
  if (req.method === 'PROPFIND' && path === '/remote.php/dav/principals/users/ann/') {
    return xml(
      multistatus(
        response(
          path,
          '<cal:calendar-home-set><d:href>/remote.php/dav/calendars/ann/</d:href></cal:calendar-home-set>',
        ),
      ),
    );
  }
  if (req.method === 'PROPFIND' && path === '/remote.php/dav/calendars/ann/') {
    return xml(
      multistatus(
        response(path, '<d:resourcetype><d:collection/></d:resourcetype>'),
        response(
          '/remote.php/dav/calendars/ann/personal/',
          `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Personal</d:displayname>
           <cs:getctag>http://sabre.io/ns/sync/42</cs:getctag><x1:calendar-color>#0082C9FF</x1:calendar-color>
           <cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set>
           <d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>`,
        ),
        response(
          '/remote.php/dav/calendars/ann/tasks/',
          `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Tasks</d:displayname>
           <cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set>`,
        ),
        response(
          '/remote.php/dav/calendars/ann/holidays%40shared/',
          `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
           <d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>`,
        ),
        response(
          'https://other.example.net/cal/ann/',
          '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Elsewhere</d:displayname>',
        ),
      ),
    );
  }
  return new Response('', { status: 404 });
}

describe('CaldavClient discovery', () => {
  it('finds the calendars of a Nextcloud account, and asks for Basic only once', async () => {
    const { transport, seen } = fakeTransport(nextcloud);
    const client = new CaldavClient(transport);
    const { home } = await client.discoverHome(SERVER, creds());
    expect(home).toBe('https://cloud.example.org/remote.php/dav/calendars/ann/');
    const listed = await client.listCalendars(home, creds());
    expect(listed.calendars).toEqual([
      {
        url: 'https://cloud.example.org/remote.php/dav/calendars/ann/personal/',
        name: 'Personal',
        color: '#0082c9',
        ctag: 'http://sabre.io/ns/sync/42',
        readOnly: false,
      },
      {
        url: 'https://cloud.example.org/remote.php/dav/calendars/ann/holidays%40shared/',
        name: 'holidays@shared',
        color: null,
        ctag: null,
        readOnly: true,
      },
    ]);
    expect(listed.elsewhere.map((c) => c.name)).toEqual(['Elsewhere']);
    // Only the first request went out without credentials.
    expect(seen.filter((r) => !r.headers.Authorization)).toHaveLength(1);
    expect(seen.every((r) => new URL(r.url).origin === 'https://cloud.example.org')).toBe(true);
  });

  it('refuses a redirect to another origin without sending the password there', async () => {
    const { transport, seen } = fakeTransport(
      () => new Response('', { status: 301, headers: { location: 'https://evil.example.com/dav/' } }),
    );
    const client = new CaldavClient(transport);
    const err = await client.listCalendars(SERVER, creds()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CaldavError);
    expect((err as CaldavError).otherOrigin).toBe('https://evil.example.com/dav/');
    expect(seen.map((r) => new URL(r.url).host)).toEqual(['cloud.example.org']);
  });

  it('follows a same-origin redirect and keeps the verb', async () => {
    const { transport, seen } = fakeTransport((req) => {
      if (req.url.endsWith('/old/')) return new Response('', { status: 308, headers: { location: '/new/' } });
      return xml(multistatus());
    });
    const client = new CaldavClient(transport);
    const listed = await client.listCalendars(
      'https://cloud.example.org/old/',
      bindCredentials('https://cloud.example.org/', { username: 'a', password: 'b' }),
    );
    expect(listed.home).toBe('https://cloud.example.org/new/');
    expect(seen.map((r) => r.method)).toEqual(['PROPFIND', 'PROPFIND']);
  });

  it('applies the host policy before any request', async () => {
    const { transport, seen } = fakeTransport(nextcloud, { blockedHosts: ['cloud.example.org'] });
    await expect(new CaldavClient(transport).listCalendars(SERVER, creds())).rejects.toThrow(
      'is not allowed',
    );
    expect(seen).toEqual([]);
  });

  it('reports a wrong password as 401', async () => {
    const { transport } = fakeTransport(
      () => new Response('', { status: 401, headers: { 'www-authenticate': 'Basic realm="x"' } }),
    );
    const err = await new CaldavClient(transport).listCalendars(SERVER, creds()).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 401 });
  });

  it('answers a Digest challenge and never sends the password as Basic', async () => {
    const { transport, seen } = fakeTransport((req) => {
      if (!req.headers.Authorization?.startsWith('Digest ')) {
        return new Response('', {
          status: 401,
          headers: {
            'www-authenticate': 'Digest realm="MDaemon", qop="auth", nonce="abc123", algorithm=MD5',
          },
        });
      }
      return xml(multistatus());
    });
    const client = new CaldavClient(transport);
    await client.listCalendars(SERVER, creds());
    await client.listCalendars(SERVER, creds());
    expect(seen.some((r) => r.headers.Authorization?.startsWith('Basic'))).toBe(false);
    expect(seen[1]?.headers.Authorization).toMatch(/^Digest username="ann", realm="MDaemon", nonce="abc123"/);
  });

  it('refuses an answer over the size cap', async () => {
    const { transport } = fakeTransport(
      () => new Response('x', { status: 207, headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } }),
    );
    const err = await new CaldavClient(transport)
      .listCalendars(SERVER, bindCredentials(SERVER, { username: 'a', password: 'b' }))
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ tooLarge: true });
  });

  it('reports a transport that cut the answer off as too large', async () => {
    const { transport } = fakeTransport(() => {
      throw new ResponseTooLargeError(MAX_RESPONSE_BYTES);
    });
    const err = await new CaldavClient(transport)
      .listCalendars(SERVER, bindCredentials(SERVER, { username: 'a', password: 'b' }))
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ tooLarge: true });
  });
});

describe('digestHeader', () => {
  it('computes the RFC 2617 example', () => {
    const header = digestHeader(
      'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
      {
        username: 'Mufasa',
        password: 'Circle Of Life',
        method: 'GET',
        url: 'http://www.nowhere.org/dir/index.html',
        cnonce: '0a4f113b',
      },
    );
    expect(header).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(header).toContain('qop=auth, nc=00000001, cnonce="0a4f113b"');
    expect(header).toContain('opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  });

  it('returns null for an unknown algorithm or a Basic challenge', () => {
    const opts = { username: 'a', password: 'b', method: 'GET', url: 'https://x.example/' };
    expect(digestHeader('Digest realm="x", nonce="n", algorithm=SHA-512-256', opts)).toBeNull();
    expect(digestHeader('Basic realm="x"', opts)).toBeNull();
  });
});

describe('events', () => {
  const CAL = 'https://cloud.example.org/remote.php/dav/calendars/ann/personal/';
  const ICS =
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:e1\r\nDTSTART:20260101T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';

  it('lists etags, then multigets the data with SabreDAV CR references decoded', async () => {
    const { transport, seen } = fakeTransport((req) => {
      if (req.body.includes('calendar-query')) {
        return xml(
          multistatus(
            response('/remote.php/dav/calendars/ann/personal/', '<d:getetag/>'),
            response('/remote.php/dav/calendars/ann/personal/e1.ics', '<d:getetag>"1"</d:getetag>'),
          ),
        );
      }
      return xml(
        multistatus(
          response(
            '/remote.php/dav/calendars/ann/personal/e1.ics',
            `<d:getetag>"1"</d:getetag><cal:calendar-data>${ICS.replace(/\r\n/g, '&#13;\n')}</cal:calendar-data>`,
          ),
        ),
      );
    });
    const client = new CaldavClient(transport);
    const c = bindCredentials(CAL, { username: 'ann', password: 's3cret' });
    const listing = await client.listEvents(CAL, c);
    expect(listing).toEqual([
      {
        rawHref: '/remote.php/dav/calendars/ann/personal/e1.ics',
        url: `${CAL}e1.ics`,
        etag: '"1"',
        ical: null,
      },
    ]);
    const [ev] = await client.fetchEvents(CAL, listing, c);
    expect(ev?.ical).toBe(ICS.replace(/\r\n/g, '\r\n'));
    expect(seen.at(-1)?.body).toContain('<href>/remote.php/dav/calendars/ann/personal/e1.ics</href>');
  });

  it('writes guarded by etags: create, conflict, delete of a gone event', async () => {
    const { transport, seen } = fakeTransport((req) => {
      if (req.method === 'PUT' && req.headers['If-None-Match'] === '*')
        return new Response(null, { status: 201, headers: { etag: '"new"' } });
      if (req.method === 'PUT') return new Response(null, { status: 412 });
      if (req.method === 'DELETE') return new Response(null, { status: 404 });
      return new Response(null, { status: 500 });
    });
    const client = new CaldavClient(transport);
    const c = bindCredentials(CAL, { username: 'ann', password: 's3cret' });
    expect(await client.putEvent(`${CAL}e1.ics`, ICS, c, { create: true })).toEqual({
      url: `${CAL}e1.ics`,
      etag: '"new"',
    });
    await expect(client.putEvent(`${CAL}e1.ics`, ICS, c, { etag: '"old"' })).rejects.toMatchObject({
      conflict: true,
    });
    await expect(client.putEvent(`${CAL}e1.ics`, ICS, c, {})).rejects.toThrow('version of this event');
    await client.deleteEvent(`${CAL}e1.ics`, c, { etag: '"1"' });
    expect(seen.at(-1)?.headers).toMatchObject({ 'If-Match': '"1"' });
    expect(seen.at(-1)?.headers['Content-Type']).toBeUndefined();
  });

  it('marks a server that will not MOVE', async () => {
    const { transport } = fakeTransport(() => new Response(null, { status: 502 }));
    const c = bindCredentials(CAL, { username: 'ann', password: 's3cret' });
    await expect(
      new CaldavClient(transport).moveEvent(`${CAL}e1.ics`, `${CAL}../work/e1.ics`, c, { etag: '"1"' }),
    ).rejects.toMatchObject({
      unsupported: true,
    });
  });

  it('probes scheduling: the DAV header and the user addresses', async () => {
    const { transport } = fakeTransport((req) => {
      if (req.method === 'OPTIONS')
        return new Response(null, {
          status: 200,
          headers: { dav: '1, 3, access-control, calendar-access, calendar-auto-schedule' },
        });
      if (req.body.includes('current-user-principal')) {
        return xml(
          multistatus(
            response(CAL, '<d:current-user-principal><d:href>/p/ann/</d:href></d:current-user-principal>'),
          ),
        );
      }
      return xml(
        multistatus(
          response(
            '/p/ann/',
            '<cal:calendar-user-address-set><d:href>mailto:Ann%40Example.org</d:href><d:href>/p/ann/</d:href></cal:calendar-user-address-set>',
          ),
        ),
      );
    });
    const c = bindCredentials(CAL, { username: 'ann', password: 's3cret' });
    expect(await new CaldavClient(transport).schedulingInfo(CAL, c)).toEqual({
      serverSchedules: true,
      addresses: ['ann@example.org'],
    });
  });
});

describe('pure parsers', () => {
  it('refuses a truncated (507) listing', () => {
    const body = multistatus(
      '<d:response><d:href>/c/</d:href><d:status>HTTP/1.1 507 Insufficient Storage</d:status></d:response>',
    );
    expect(() => parseResources(body, 'https://x.example/c/')).toThrow('truncated');
  });

  it('skips non-calendar resources and the collection itself', () => {
    const body = multistatus(
      response('/c/', '<d:resourcetype><d:collection/></d:resourcetype>'),
      response('/c/sub/', '<d:resourcetype><d:collection/></d:resourcetype>'),
      response('/c/note.txt', '<d:getcontenttype>text/plain</d:getcontenttype>'),
      response(
        '/c/a.ics',
        '<d:getcontenttype>text/calendar; component=vevent</d:getcontenttype><d:getetag>"a"</d:getetag>',
      ),
    );
    expect(parseResources(body, 'https://x.example/c/').map((r) => r.url)).toEqual([
      'https://x.example/c/a.ics',
    ]);
    expect(parseCalendars(body, 'https://x.example/c/')).toEqual([]);
  });

  it('compares hrefs however they are spelled', () => {
    expect(hrefKey('https://x.example/cal/ann%40x/%7Be%7D.ics')).toBe(
      hrefKey('https://x.example/cal/ann@x/{e}.ics'),
    );
  });
});
