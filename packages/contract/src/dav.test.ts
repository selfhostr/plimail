import { describe, expect, it } from 'vitest';
import { DavEtag, DavMultistatus, davRoutes, VCardText } from './dav.ts';

const CARD =
  'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:abc\r\nFN:Ann Example\r\nEMAIL:ann@example.org\r\nEND:VCARD\r\n';

const MULTISTATUS = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:"><D:response><D:href>/carddav/u1/b1/abc.vcf</D:href></D:response></D:multistatus>`;

describe('dav contract', () => {
  it('covers every CardDAV and well-known route of the spec', () => {
    const keys = davRoutes.map((r) => `${r.method} ${r.path}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        'GET /.well-known/carddav',
        'PROPFIND /.well-known/carddav',
        'OPTIONS /carddav/*',
        'PROPFIND /carddav/',
        'PROPFIND /carddav/:userId/',
        'PROPFIND /carddav/:userId/:bookId/',
        'REPORT /carddav/:userId/:bookId/',
        'GET /carddav/:userId/:bookId/:uid.vcf',
        'PUT /carddav/:userId/:bookId/:uid.vcf',
        'DELETE /carddav/:userId/:bookId/:uid.vcf',
      ]),
    );
  });

  it('uses basic auth everywhere except the well-known redirect', () => {
    for (const r of davRoutes) {
      expect(r.auth, r.id).toBe(r.path.startsWith('/.well-known') ? 'none' : 'basic');
    }
  });

  it('accepts a vCard and refuses other text', () => {
    expect(VCardText.safeParse(CARD).success).toBe(true);
    expect(VCardText.safeParse('hello').success).toBe(false);
    expect(VCardText.safeParse('BEGIN:VCARD\nFN:x\n').success).toBe(false);
  });

  it('accepts a multistatus in any namespace prefix and refuses other XML', () => {
    expect(DavMultistatus.safeParse(MULTISTATUS).success).toBe(true);
    expect(DavMultistatus.safeParse('<multistatus xmlns="DAV:"></multistatus>').success).toBe(true);
    expect(DavMultistatus.safeParse('<html></html>').success).toBe(false);
  });

  it('checks etags are quoted', () => {
    expect(DavEtag.safeParse('"d41d8cd98f00b204e9800998ecf8427e"').success).toBe(true);
    expect(DavEtag.safeParse('d41d8cd98f').success).toBe(false);
  });

  it('validates the PUT request: Depth and If-Match headers and a vCard body', () => {
    const put = davRoutes.find((r) => r.id === 'dav.putCard');
    expect(put?.headers?.safeParse({ 'if-match': '*' }).success).toBe(true);
    expect(put?.body?.safeParse(CARD).success).toBe(true);
    const book = davRoutes.find((r) => r.id === 'dav.propfindBook');
    expect(book?.headers?.safeParse({ depth: '1' }).success).toBe(true);
    expect(book?.headers?.safeParse({ depth: '2' }).success).toBe(false);
  });

  it('answers a created card with 201 and an etag, an updated one with 204', () => {
    const put = davRoutes.find((r) => r.id === 'dav.putCard');
    const headers: Partial<Record<number, { safeParse: (v: unknown) => { success: boolean } }>> =
      put?.responseHeaders ?? {};
    for (const status of [201, 204]) {
      expect(headers[status]?.safeParse({ etag: '"abc"' }).success).toBe(true);
    }
    expect(put?.responses[412]).toBeDefined();
  });
});
