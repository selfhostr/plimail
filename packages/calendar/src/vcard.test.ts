import { describe, expect, it } from 'vitest';
import {
  decodePhoto,
  foldVCardLine,
  generateGroupVCard,
  generateVCard,
  parseVCard,
  photoContentType,
  unescapeVCardText,
} from './vcard.ts';

// What Apple Contacts sends over CardDAV: vCard 3.0, grouped properties, folded base64 photo.
const APPLE = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'PRODID:-//Apple Inc.//macOS 15.3//EN',
  'N:Lee;Ann;;;',
  'FN:Ann Lee',
  'ORG:Acme\\, Inc.;Garage',
  'item1.EMAIL;type=INTERNET;type=WORK;type=pref:Ann.Lee@Example.ORG',
  'item1.X-ABLabel:_$!<Work>!$_',
  'EMAIL;type=INTERNET;type=HOME:ann@home.example',
  'TEL;type=CELL;type=VOICE;type=pref:+41 79 123 45 67',
  'NOTE:Met at the fair\\nCall back in May; ask for quote',
  'PHOTO;ENCODING=b;TYPE=PNG:iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQV',
  ' R42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'CATEGORIES:Clients,Garage\\, Bern',
  'UID:8C5B4E0A-1D2F-4E3A-9B8C-7D6E5F4A3B2C',
  'END:VCARD',
  '',
].join('\r\n');

describe('parseVCard', () => {
  it('reads an Apple card: groups, types, escapes, folded photo, categories', () => {
    expect(parseVCard(APPLE)).toEqual({
      uid: '8C5B4E0A-1D2F-4E3A-9B8C-7D6E5F4A3B2C',
      displayName: 'Ann Lee',
      firstName: 'Ann',
      lastName: 'Lee',
      emails: [
        { value: 'ann.lee@example.org', type: 'work', primary: true },
        { value: 'ann@home.example', type: 'home', primary: false },
      ],
      phones: [{ value: '+41 79 123 45 67', type: 'cell' }],
      organization: 'Acme, Inc.',
      notes: 'Met at the fair\nCall back in May; ask for quote',
      photoData:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      kind: 'individual',
      members: [],
      categories: ['Clients', 'Garage, Bern'],
    });
  });

  it('reads vCard 4.0: data URI photo with an unsafe type, quoted params, mailto', () => {
    const card = parseVCard(
      [
        'BEGIN:VCARD',
        'VERSION:4.0',
        'FN:Bob',
        'EMAIL;TYPE="work,voice";PREF=1:mailto:bob@example.net',
        'PHOTO:data:image/svg+xml;base64,PHN2Zy8+',
        'END:VCARD',
      ].join('\n'),
    );
    expect(card.emails).toEqual([{ value: 'bob@example.net', type: 'work', primary: true }]);
    expect(card.photoData).toBe('data:image/jpeg;base64,PHN2Zy8+');
    expect(card.firstName).toBeNull();
  });

  it('drops a remote photo and reads vCard 2.1 bare types', () => {
    const card = parseVCard(
      'BEGIN:VCARD\nVERSION:2.1\nTEL;WORK;VOICE:+1 555 0100\nPHOTO;VALUE=uri:https://tracker.example/p.jpg\nEND:VCARD',
    );
    expect(card.photoData).toBeNull();
    expect(card.phones).toEqual([{ value: '+1 555 0100', type: 'work' }]);
  });

  it('reads a group card, RFC 6350 and Apple spellings', () => {
    expect(
      parseVCard(
        'BEGIN:VCARD\nVERSION:4.0\nKIND:group\nFN:Team\nMEMBER:urn:uuid:a1\nMEMBER:uid:b2\nEND:VCARD',
      ),
    ).toMatchObject({ kind: 'group', members: ['a1', 'b2'] });
    expect(
      parseVCard(
        'BEGIN:VCARD\nX-ADDRESSBOOKSERVER-KIND:group\nX-ADDRESSBOOKSERVER-MEMBER:urn:uuid:c3\nEND:VCARD',
      ),
    ).toMatchObject({ kind: 'group', members: ['c3'] });
  });

  it('survives garbage', () => {
    expect(parseVCard('no colon here\n:empty name\n')).toMatchObject({ uid: null, emails: [] });
    expect(parseVCard(null).kind).toBe('individual');
  });
});

describe('unescape and fold', () => {
  it('unescapes in one pass', () => {
    expect(unescapeVCardText('a\\\\nb\\,c;d\\Ne')).toBe('a\\nb,c;d\ne');
  });

  it('folds at 75 octets without cutting a UTF-8 sequence', () => {
    const line = `NOTE:${'é'.repeat(60)}`;
    const folded = foldVCardLine(line);
    const pieces = folded.replace(/\r\n$/, '').split('\r\n');
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) expect(Buffer.byteLength(p, 'utf8')).toBeLessThanOrEqual(75);
    expect(pieces.map((p, i) => (i ? p.slice(1) : p)).join('')).toBe(line);
  });
});

describe('generateVCard', () => {
  it('writes a vCard 3.0 that reads back to the same contact', () => {
    const contact = {
      uid: 'c0ffee00-0000-4000-8000-000000000001',
      displayName: null,
      firstName: 'Zoé',
      lastName: "O'Neil; Jr",
      emails: [{ value: 'zoe@example.ch', type: 'work' }],
      phones: [{ value: '+41 31 000 00 00', type: null }],
      organization: 'Garage, Bern',
      notes: 'line 1\r\nline 2',
      categories: ['VIP'],
    };
    const card = generateVCard(contact);
    expect(card).toMatch(/^BEGIN:VCARD\r\nVERSION:3\.0\r\n/);
    expect(card).toContain("FN:Zoé O'Neil\\; Jr\r\n");
    expect(card).toContain('TEL;TYPE=VOICE:+41 31 000 00 00\r\n');
    expect(card).not.toContain('PHOTO');
    expect(parseVCard(card)).toMatchObject({
      uid: contact.uid,
      displayName: "Zoé O'Neil; Jr",
      firstName: 'Zoé',
      lastName: "O'Neil; Jr",
      emails: [{ value: 'zoe@example.ch', type: 'work', primary: true }],
      phones: [{ value: '+41 31 000 00 00', type: 'voice' }],
      organization: 'Garage, Bern',
      notes: 'line 1\nline 2',
      categories: ['VIP'],
    });
  });

  it('falls back to the first address for FN, and keeps parameters from breaking the line', () => {
    const card = generateVCard({ uid: 'u', emails: [{ value: 'x@example.org', type: 'wo;rk:\r\n' }] });
    expect(card).toContain('FN:x@example.org\r\n');
    expect(card).toContain('EMAIL;TYPE=WORK:x@example.org\r\n');
  });

  it('writes group cards with urn:uuid members', () => {
    const card = generateGroupVCard({
      uid: 'g1',
      name: 'Team',
      memberUids: ['8c5b4e0a-1d2f-4e3a-9b8c-7d6e5f4a3b2c', 'not-a-uuid'],
    });
    expect(card).toContain('MEMBER:urn:uuid:8c5b4e0a-1d2f-4e3a-9b8c-7d6e5f4a3b2c\r\n');
    expect(card).toContain('MEMBER:uid:not-a-uuid\r\n');
    expect(parseVCard(card).members).toEqual(['8c5b4e0a-1d2f-4e3a-9b8c-7d6e5f4a3b2c', 'not-a-uuid']);
  });
});

describe('photos', () => {
  it('only serves plain raster types', () => {
    expect(photoContentType('IMAGE/PNG ')).toBe('image/png');
    expect(photoContentType('image/svg+xml')).toBe('image/jpeg');
    expect(photoContentType('text/html')).toBe('image/jpeg');
    expect(photoContentType(undefined)).toBe('image/jpeg');
  });

  it('decodes stored photos, bare base64 as JPEG, malformed as null', () => {
    expect(decodePhoto('data:image/png;base64,AAEC')).toEqual({
      type: 'image/png',
      bytes: Buffer.from([0, 1, 2]),
    });
    expect(decodePhoto('data:text/html;base64,AAEC')?.type).toBe('image/jpeg');
    expect(decodePhoto('AAEC')).toEqual({ type: 'image/jpeg', bytes: Buffer.from([0, 1, 2]) });
    expect(decodePhoto('data:image/png,<svg>')).toBeNull();
    expect(decodePhoto(null)).toBeNull();
  });
});
