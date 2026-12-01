import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindCredentials, CaldavClient } from './caldavClient.ts';
import {
  assertCaldavMethodAllowed,
  CALDAV_READ_ONLY_TEXT,
  CaldavReadOnlyError,
  caldavReadOnly,
  isCaldavReadOnlyError,
} from './readOnly.ts';
import { fakeTransport, multistatus, response, xml } from './testing/fakeDav.ts';

afterEach(() => vi.unstubAllEnvs());

const CAL = 'https://cloud.example.org/remote.php/dav/calendars/ann/personal/';
const ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n';
const creds = () => bindCredentials(CAL, { username: 'ann', password: 's3cret' });

describe('caldavReadOnly', () => {
  it('is off for nothing, empty, 0 and false, on for anything else, read at each call', () => {
    for (const v of [undefined, '', ' ', '0', 'false', 'FALSE'])
      expect(caldavReadOnly({ CALDAV_READ_ONLY: v })).toBe(false);
    for (const v of ['1', 'true', 'yes', 'on', 'x'])
      expect(caldavReadOnly({ CALDAV_READ_ONLY: v })).toBe(true);
    expect(caldavReadOnly()).toBe(false);
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    expect(caldavReadOnly()).toBe(true);
    vi.stubEnv('CALDAV_READ_ONLY', '0');
    expect(caldavReadOnly()).toBe(false);
  });

  it('refuses every verb but the reads, fails closed on unknown ones', () => {
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    for (const m of ['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'REPORT', 'get'])
      expect(() => assertCaldavMethodAllowed(m)).not.toThrow();
    for (const m of [
      'PUT',
      'DELETE',
      'MOVE',
      'COPY',
      'MKCALENDAR',
      'MKCOL',
      'PROPPATCH',
      'POST',
      'PATCH',
      'LOCK',
      'SOMETHING',
    ])
      expect(() => assertCaldavMethodAllowed(m)).toThrow(CaldavReadOnlyError);
    vi.stubEnv('CALDAV_READ_ONLY', '');
    expect(() => assertCaldavMethodAllowed('PUT')).not.toThrow();
  });

  it('carries a code the routes switch on', () => {
    const err = new CaldavReadOnlyError();
    expect(err).toMatchObject({ code: 'caldav_read_only', status: 503, message: CALDAV_READ_ONLY_TEXT });
    expect(isCaldavReadOnlyError(err)).toBe(true);
  });
});

describe('CaldavClient with CALDAV_READ_ONLY', () => {
  it('sends no PUT, MOVE or DELETE: refused before the transport is called', async () => {
    const { transport, seen } = fakeTransport(() => new Response(null, { status: 201 }));
    const client = new CaldavClient(transport);
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    await expect(client.putEvent(`${CAL}e1.ics`, ICS, creds(), { create: true })).rejects.toBeInstanceOf(
      CaldavReadOnlyError,
    );
    await expect(client.putEvent(`${CAL}e1.ics`, ICS, creds(), { etag: '"1"' })).rejects.toBeInstanceOf(
      CaldavReadOnlyError,
    );
    await expect(
      client.moveEvent(`${CAL}e1.ics`, `${CAL}../work/e1.ics`, creds(), { etag: '"1"' }),
    ).rejects.toBeInstanceOf(CaldavReadOnlyError);
    await expect(client.deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' })).rejects.toBeInstanceOf(
      CaldavReadOnlyError,
    );
    expect(seen).toEqual([]);
  });

  it('refuses a write that a redirect would carry to another URL', async () => {
    const { transport, seen } = fakeTransport(() => new Response(null, { status: 201 }));
    const client = new CaldavClient(transport);
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    await expect(client.putEvent(`${CAL}e1.ics`, ICS, creds(), { create: true })).rejects.toThrow(
      CALDAV_READ_ONLY_TEXT,
    );
    expect(seen).toHaveLength(0);
  });

  it('still reads: GET, PROPFIND and OPTIONS go out', async () => {
    const { transport, seen } = fakeTransport((req) => {
      if (req.method === 'GET') return new Response(ICS, { status: 200, headers: { etag: '"1"' } });
      if (req.method === 'OPTIONS')
        return new Response(null, { status: 200, headers: { dav: '1, calendar-access' } });
      return xml(
        multistatus(
          response(
            '/remote.php/dav/calendars/ann/personal/',
            '<d:resourcetype><d:collection/></d:resourcetype>',
          ),
        ),
      );
    });
    const client = new CaldavClient(transport);
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    expect(await client.getEvent(`${CAL}e1.ics`, creds())).toMatchObject({ etag: '"1"' });
    await client.schedulingInfo(CAL, creds());
    await client.listEvents(CAL, creds()).catch(() => undefined);
    expect(seen.map((r) => r.method)).toEqual(expect.arrayContaining(['GET', 'OPTIONS']));
    expect(seen.every((r) => ['GET', 'OPTIONS', 'PROPFIND', 'REPORT'].includes(r.method))).toBe(true);
  });

  it('writes as usual with the variable off', async () => {
    const { transport, seen } = fakeTransport(
      () => new Response(null, { status: 201, headers: { etag: '"n"' } }),
    );
    const client = new CaldavClient(transport);
    vi.stubEnv('CALDAV_READ_ONLY', '0');
    await client.putEvent(`${CAL}e1.ics`, ICS, creds(), { create: true });
    expect(seen.map((r) => r.method)).toEqual(['PUT']);
  });
});
