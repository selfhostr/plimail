import { describe, expect, it } from 'vitest';
import { bindCredentials, CaldavClient } from './caldavClient.ts';
import { fakeTransport } from './testing/fakeDav.ts';

const CAL = 'https://cloud.example.org/remote.php/dav/calendars/ann/personal/';
const ICS =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:e1\r\nDTSTART:20260101T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
const creds = () => bindCredentials(CAL, { username: 'ann', password: 's3cret' });
const redirect = (status: number, location: string) => new Response(null, { status, headers: { location } });

describe('redirects', () => {
  it('gives up after five hops instead of looping', async () => {
    const { transport, seen } = fakeTransport(() => redirect(302, `${CAL}again.ics`));
    await expect(
      new CaldavClient(transport).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' }),
    ).rejects.toThrow('redirected too many times');
    expect(seen).toHaveLength(6);
  });

  it('refuses a redirect to an address that is not a URL, and to another origin, and says so without following', async () => {
    const bad = fakeTransport(() => redirect(301, 'http://[::1'));
    await expect(
      new CaldavClient(bad.transport).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' }),
    ).rejects.toThrow('invalid address');
    const other = fakeTransport(() => redirect(307, 'https://evil.example.net/steal'));
    await expect(
      new CaldavClient(other.transport).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' }),
    ).rejects.toMatchObject({ otherOrigin: expect.stringContaining('evil.example.net') });
    expect(other.seen).toHaveLength(1);
  });
});

describe('sign-in', () => {
  it('refuses a challenge it cannot answer, naming the method, without sending the password', async () => {
    const { transport, seen } = fakeTransport(
      () => new Response('', { status: 401, headers: { 'www-authenticate': 'NTLM' } }),
    );
    await expect(
      new CaldavClient(transport).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' }),
    ).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining('sign-in method'),
    });
    expect(seen.every((r) => r.headers.Authorization === undefined)).toBe(true);
  });

  it('reports wrong credentials when Basic is refused again, after exactly one retry', async () => {
    const { transport, seen } = fakeTransport(
      () => new Response('', { status: 401, headers: { 'www-authenticate': 'Basic realm="x"' } }),
    );
    await expect(
      new CaldavClient(transport).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' }),
    ).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining('Authentication failed'),
    });
    expect(seen).toHaveLength(2);
  });
});

describe('transport failures', () => {
  it('turns a timeout and a refused connection into a CaldavError the sync can show', async () => {
    const slow = fakeTransport(() => {
      throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
    });
    await expect(
      new CaldavClient(slow.transport).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' }),
    ).rejects.toThrow('did not respond (timed out)');
    const down = fakeTransport(() => {
      throw Object.assign(new Error('fetch failed'), { cause: new Error('ECONNREFUSED') });
    });
    await expect(
      new CaldavClient(down.transport).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' }),
    ).rejects.toThrow('Could not reach the CalDAV server: ECONNREFUSED');
  });
});

describe('write answers', () => {
  const client = (status: number) =>
    new CaldavClient(fakeTransport(() => new Response(null, { status })).transport);

  it('delete: a 412 is a conflict, a 403 is flagged forbidden, a 410 counts as deleted', async () => {
    await expect(client(412).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' })).rejects.toMatchObject({
      conflict: true,
      status: 412,
    });
    await expect(client(403).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' })).rejects.toMatchObject({
      forbidden: true,
    });
    await expect(client(410).deleteEvent(`${CAL}e1.ics`, creds(), { etag: '"1"' })).resolves.toBeUndefined();
  });

  it('delete and move refuse to act without the version they read', async () => {
    const c = client(204);
    await expect(c.deleteEvent(`${CAL}e1.ics`, creds(), {})).rejects.toThrow('version of this event');
    await expect(c.moveEvent(`${CAL}e1.ics`, `${CAL}e2.ics`, creds(), {})).rejects.toThrow(
      'version of this event',
    );
  });

  it('move: conflict on 412, not found on 404, a plain refusal otherwise, never into another origin', async () => {
    const dest = 'https://cloud.example.org/remote.php/dav/calendars/ann/work/e1.ics';
    const move = (status: number) => client(status).moveEvent(`${CAL}e1.ics`, dest, creds(), { etag: '"1"' });
    await expect(move(412)).rejects.toMatchObject({ conflict: true });
    await expect(move(404)).rejects.toMatchObject({ notFound: true });
    await expect(move(500)).rejects.toMatchObject({
      status: 500,
      message: expect.stringContaining('refused the move'),
    });
    expect(await move(201)).toEqual({ url: dest });
    const { transport, seen } = fakeTransport(() => new Response(null, { status: 201 }));
    await expect(
      new CaldavClient(transport).moveEvent(`${CAL}e1.ics`, 'https://evil.example.net/x.ics', creds(), {
        etag: '"1"',
      }),
    ).rejects.toMatchObject({ otherOrigin: expect.stringContaining('evil.example.net') });
    await expect(
      new CaldavClient(transport).moveEvent(`${CAL}e1.ics`, 'not a url', creds(), { etag: '"1"' }),
    ).rejects.toThrow('Invalid destination');
    expect(seen).toHaveLength(0);
  });

  it('put: a refusal other than a conflict says what the server answered', async () => {
    await expect(client(403).putEvent(`${CAL}e1.ics`, ICS, creds(), { etag: '"1"' })).rejects.toThrow(
      'refused the event (403',
    );
  });

  it('put: a Location on another origin is an error, the event is saved but not followed', async () => {
    const { transport } = fakeTransport(
      () => new Response(null, { status: 201, headers: { location: 'https://evil.example.net/e1.ics' } }),
    );
    await expect(
      new CaldavClient(transport).putEvent(`${CAL}e1.ics`, ICS, creds(), { create: true }),
    ).rejects.toMatchObject({ otherOrigin: expect.stringContaining('evil.example.net') });
  });
});
