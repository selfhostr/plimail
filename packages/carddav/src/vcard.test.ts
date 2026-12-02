import { describe, expect, it } from 'vitest';
import {
  type Contact,
  emptyContact,
  foldLine,
  parseVCard,
  serializeVCard,
  VCardParseError,
} from './vcard.ts';

const V3 = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'PRODID:-//Apple Inc.//iOS 18//EN',
  'UID:abc-123',
  'N:Dupont;Jos\u00e9;Marie;Dr.;Jr.',
  'FN:Dr. Jos\u00e9 Dupont\\, Jr.',
  'ORG:Acme\\; Co;R&D;Lab',
  'item1.EMAIL;TYPE=INTERNET,WORK,pref:jose@acme.test',
  'item1.X-ABLabel:Bureau',
  'EMAIL;TYPE=HOME:jose@home.test',
  'TEL;TYPE=CELL:+41 79 123 45 67',
  'TEL;TYPE=WORK;TYPE=VOICE:+41 22 000 00 00',
  'BDAY:1980-02-03',
  'ADR;TYPE=HOME:;;Rue du Lac 1;Gen\u00e8ve;;1200;CH',
  'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ',
  ' SkZJRg==',
  'CATEGORIES:Amis,Travail\\, projets',
  'END:VCARD',
  '',
].join('\r\n');

const V4 = [
  'BEGIN:VCARD',
  'VERSION:4.0',
  'UID:urn:uuid:4fbe8971-0bc3-424c-9c26-36c3e1eff6b1',
  'FN:Ann Lee',
  'EMAIL;TYPE=work;PREF=1:ann@work.test',
  'EMAIL:ann@home.test',
  'TEL;VALUE=uri;TYPE=cell:tel:+1-555-555-5555',
  'PHOTO:data:image/png;base64,iVBORw0KGgo=',
  'CATEGORIES:VIP',
  'END:VCARD',
].join('\n');

describe('parseVCard', () => {
  it('reads a 3.0 card: folded lines, structured and escaped values, groups, types and pref', () => {
    const c = parseVCard(V3);
    expect(c.version).toBe('3.0');
    expect(c.uid).toBe('abc-123');
    expect(c.formattedName).toBe('Dr. Jos\u00e9 Dupont, Jr.');
    expect(c.name).toEqual({
      family: 'Dupont',
      given: 'Jos\u00e9',
      additional: 'Marie',
      prefixes: 'Dr.',
      suffixes: 'Jr.',
    });
    expect(c.organization).toEqual({ name: 'Acme; Co', units: ['R&D', 'Lab'] });
    expect(c.emails).toEqual([
      { value: 'jose@acme.test', types: ['work'], pref: true, group: 'item1' },
      { value: 'jose@home.test', types: ['home'], pref: false },
    ]);
    expect(c.phones).toEqual([
      { value: '+41 79 123 45 67', types: ['cell'], pref: false },
      { value: '+41 22 000 00 00', types: ['work', 'voice'], pref: false },
    ]);
    expect(c.photo).toEqual({ kind: 'inline', mediaType: 'image/jpeg', base64: '/9j/4AAQSkZJRg==' });
    expect(c.categories).toEqual(['Amis', 'Travail, projets']);
    expect(c.extra).toEqual([
      'PRODID:-//Apple Inc.//iOS 18//EN',
      'item1.X-ABLabel:Bureau',
      'BDAY:1980-02-03',
      'ADR;TYPE=HOME:;;Rue du Lac 1;Gen\u00e8ve;;1200;CH',
    ]);
  });

  it('reads a 4.0 card: PREF=1, tel: URIs, data: URI photos', () => {
    const c = parseVCard(V4);
    expect(c.version).toBe('4.0');
    expect(c.name).toBeNull();
    expect(c.emails[0]).toEqual({ value: 'ann@work.test', types: ['work'], pref: true });
    expect(c.emails[1]?.pref).toBe(false);
    expect(c.phones).toEqual([{ value: '+1-555-555-5555', types: ['cell'], pref: false }]);
    expect(c.photo).toEqual({ kind: 'inline', mediaType: 'image/png', base64: 'iVBORw0KGgo=' });
  });

  it('reads photo links in both versions', () => {
    const v3 = parseVCard('BEGIN:VCARD\nVERSION:3.0\nFN:A\nPHOTO;VALUE=uri:https://x.test/a.jpg\nEND:VCARD');
    expect(v3.photo).toEqual({ kind: 'uri', uri: 'https://x.test/a.jpg' });
    const v4 = parseVCard('BEGIN:VCARD\nVERSION:4.0\nFN:A\nPHOTO:https://x.test/b.jpg\nEND:VCARD');
    expect(v4.photo).toEqual({ kind: 'uri', uri: 'https://x.test/b.jpg' });
  });

  it('reads a data URI escaped like text, as Radicale stores it', () => {
    const c = parseVCard(
      'BEGIN:VCARD\nVERSION:4.0\nFN:A\nPHOTO:data:image/png\\;base64\\,iVBORw0KGgo=\nEND:VCARD',
    );
    expect(c.photo).toEqual({ kind: 'inline', mediaType: 'image/png', base64: 'iVBORw0KGgo=' });
  });

  it('keeps a second FN, ORG or PHOTO rather than dropping it', () => {
    const c = parseVCard('BEGIN:VCARD\nVERSION:4.0\nFN:A\nFN;LANGUAGE=fr:B\nEND:VCARD');
    expect(c.formattedName).toBe('A');
    expect(c.extra).toEqual(['FN;LANGUAGE=fr:B']);
  });

  it('refuses text that holds no card', () => {
    expect(() => parseVCard('hello')).toThrow(VCardParseError);
    expect(() => parseVCard('BEGIN:VCARD\nFN:x')).toThrow(VCardParseError);
  });
});

describe('serializeVCard', () => {
  it('escapes a lone CR, so a value cannot add a property', () => {
    const c: Contact = {
      ...emptyContact('u1'),
      formattedName: 'Ann\rEMAIL:attacker@evil.test',
      organization: { name: 'Acme\r\nTEL:1', units: [] },
      categories: ['a\rb'],
    };
    const out = serializeVCard(c);
    expect(out.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    const back = parseVCard(out);
    expect(back.emails).toEqual([]);
    expect(back.phones).toEqual([]);
    expect(back.formattedName).toBe('Ann\nEMAIL:attacker@evil.test');
    expect(back.organization?.name).toBe('Acme\nTEL:1');
  });

  it('round-trips a 3.0 card without losing what it does not model', () => {
    const c = parseVCard(V3);
    const out = serializeVCard(c);
    expect(out).toContain('item1.EMAIL;TYPE=work,pref:jose@acme.test\r\n');
    expect(out).toContain('PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRg==');
    expect(out).toContain('BDAY:1980-02-03');
    expect(parseVCard(out)).toEqual(c);
  });

  it('round-trips a 4.0 card in 4.0 syntax', () => {
    const c = parseVCard(V4);
    const out = serializeVCard(c);
    expect(out).toContain('EMAIL;TYPE=work;PREF=1:ann@work.test');
    expect(out).toContain('PHOTO:data:image/png;base64\\,iVBORw0KGgo=');
    expect(out).not.toMatch(/^N:/m);
    expect(parseVCard(out)).toEqual(c);
  });

  it('writes the same contact as 3.0 or 4.0', () => {
    const c: Contact = {
      ...emptyContact('u1', '3.0'),
      formattedName: 'Zo\u00e9',
      emails: [{ value: 'zoe@x.test', types: ['home'], pref: true }],
      photo: { kind: 'uri', uri: 'https://x.test/z.png' },
    };
    const v3 = serializeVCard(c);
    expect(v3).toMatch(/^N:;;;;\r$/m);
    expect(v3).toContain('EMAIL;TYPE=home,pref:zoe@x.test');
    expect(v3).toContain('PHOTO;VALUE=uri:https://x.test/z.png');
    const v4 = serializeVCard({ ...c, version: '4.0' });
    expect(v4).toContain('VERSION:4.0');
    expect(v4).toContain('EMAIL;TYPE=home;PREF=1:zoe@x.test');
    expect(v4).toContain('PHOTO:https://x.test/z.png');
  });

  it('escapes text and falls back to a name when FN is empty', () => {
    const out = serializeVCard({
      ...emptyContact('u2'),
      name: { family: 'Doe', given: 'Jane', additional: '', prefixes: '', suffixes: '' },
      categories: ['a,b', 'c;d'],
      organization: { name: 'Line1\nLine2', units: [] },
    });
    expect(out).toContain('FN:Jane Doe\r\n');
    expect(out).toContain('CATEGORIES:a\\,b,c\\;d');
    expect(out).toContain('ORG:Line1\\nLine2');
  });

  it('folds at 75 octets without splitting a UTF-8 character', () => {
    const line = `NOTE:${'\u00e9'.repeat(100)}`;
    const folded = foldLine(line);
    for (const part of folded.split('\r\n')) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe(line);
    const card = serializeVCard({ ...emptyContact('u3'), formattedName: 'x'.repeat(200) });
    expect(parseVCard(card).formattedName).toBe('x'.repeat(200));
  });
});
