import { emptyContact, parseVCard, serializeVCard } from '@plimail/carddav';
import { describe, expect, it } from 'vitest';
import { applyInput, ContactInputError, PHOTO_MAX_BASE64, photoInput, readDetails } from './contact.ts';
import { exportFilename, IMPORT_MAX_CHARS, splitCards, stableUid } from './vcf.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]).toString('base64');

function vcard(extra: string[], version: '3.0' | '4.0' = '3.0') {
  return serializeVCard({ ...emptyContact('u1', version), formattedName: 'Ann Lee', extra });
}

describe('readDetails', () => {
  it('reads addresses, birthday and note from the other properties', () => {
    const d = readDetails(
      vcard([
        'item1.ADR;TYPE=home,pref:;;Rue du Lac 1\\nApt 2;Lausanne;VD;1007;Switzerland',
        'item1.X-ABLabel:Home',
        'ADR;TYPE=WORK:;;;;;;',
        'BDAY:19800203',
        'NOTE:Met at FOSDEM\\, 2024\\nCall back',
      ]),
    );
    expect(d).toEqual({
      addresses: [
        {
          street: 'Rue du Lac 1\nApt 2',
          city: 'Lausanne',
          region: 'VD',
          postalCode: '1007',
          country: 'Switzerland',
          types: ['home'],
        },
      ],
      birthday: '1980-02-03',
      note: 'Met at FOSDEM, 2024\nCall back',
    });
  });

  it('reads the birthday forms: no year, Apple omitted year, date-time, text', () => {
    const b = (line: string) => readDetails(vcard([line])).birthday;
    expect(b('BDAY:--0203')).toBe('--02-03');
    expect(b('BDAY:--02-03')).toBe('--02-03');
    expect(b('BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-03')).toBe('--02-03');
    expect(b('BDAY:1980-02-03T00:00:00Z')).toBe('1980-02-03');
    expect(b('BDAY;VALUE=text:circa 1800')).toBeNull();
    expect(b('BDAY:1980-13-03')).toBeNull();
    expect(readDetails('not a card')).toEqual({ addresses: [], birthday: null, note: null });
  });
});

describe('applyInput, the fields kept in extra', () => {
  const base = parseVCard(
    vcard([
      'item1.ADR;TYPE=home:PO 7;;Rue du Lac 1;Lausanne;;1007;CH',
      'item1.X-ABLabel:Home',
      'item2.ADR:;;Old 9;Bern;;3000;CH',
      'item2.X-ABLabel:Old',
      'X-OTHER-CLIENT:keep me',
      'BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-03',
      'NOTE:old',
    ]),
  );

  it('replaces the addresses: one that stays keeps its group and PO box, an edited one its place', () => {
    const next = applyInput(base, {
      addresses: [
        { street: 'Rue du Lac 1', city: 'Lausanne', postalCode: '1007', country: 'CH' },
        { street: 'Main St 2', city: 'Geneva', types: ['work'] },
      ],
    });
    expect(next.extra).toEqual([
      'item1.ADR;TYPE=home:PO 7;;Rue du Lac 1;Lausanne;;1007;CH',
      'item2.ADR;TYPE=work:;;Main St 2;Geneva;;;',
      'item1.X-ABLabel:Home',
      'item2.X-ABLabel:Old',
      'X-OTHER-CLIENT:keep me',
      'BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-03',
      'NOTE:old',
    ]);
  });

  it('drops the labels of an address that goes', () => {
    const next = applyInput(base, {
      addresses: [{ street: 'Rue du Lac 1', city: 'Lausanne', postalCode: '1007', country: 'CH' }],
    });
    expect(next.extra).toEqual([
      'item1.ADR;TYPE=home:PO 7;;Rue du Lac 1;Lausanne;;1007;CH',
      'item1.X-ABLabel:Home',
      'X-OTHER-CLIENT:keep me',
      'BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-03',
      'NOTE:old',
    ]);
  });

  it('keeps an unchanged birthday as written, sets and clears birthday and note', () => {
    expect(applyInput(base, { birthday: '--02-03', note: 'old' }).extra).toEqual(base.extra);
    const set = applyInput(base, { birthday: '1980-02-03', note: 'a;b\nc' });
    expect(set.extra).toContain('BDAY:1980-02-03');
    expect(set.extra).toContain('NOTE:a\\;b\\nc');
    expect(readDetails(serializeVCard(set))).toMatchObject({ birthday: '1980-02-03', note: 'a;b\nc' });
    const cleared = applyInput(base, { birthday: null, note: '' });
    expect(cleared.extra.some((l) => /^(BDAY|NOTE)/.test(l))).toBe(false);
    expect(cleared.extra).toContain('X-OTHER-CLIENT:keep me');
  });

  it('writes the basic date form in vCard 4.0', () => {
    const v4 = parseVCard(vcard([], '4.0'));
    expect(applyInput(v4, { birthday: '1980-02-03' }).extra).toEqual(['BDAY:19800203']);
    expect(applyInput(v4, { birthday: '--02-03' }).extra).toEqual(['BDAY:--0203']);
  });

  it('sets and removes the photo', () => {
    const withPhoto = applyInput(base, { photo: `data:image/png;base64,${PNG}` });
    expect(withPhoto.photo).toEqual({ kind: 'inline', mediaType: 'image/png', base64: PNG });
    expect(applyInput(withPhoto, { photo: null }).photo).toBeNull();
  });
});

describe('photoInput', () => {
  it('takes a raster image whose first bytes match its type', () => {
    expect(photoInput(`data:image/jpeg;base64,${JPEG}`).mediaType).toBe('image/jpeg');
  });
  it.each([
    ['an SVG', `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`],
    ['HTML', `data:text/html;base64,${Buffer.from('<b>').toString('base64')}`],
    ['a PNG that is not one', `data:image/png;base64,${Buffer.from('<svg onload=x>').toString('base64')}`],
    ['a JPEG declared as PNG', `data:image/png;base64,${JPEG}`],
    ['a link', 'https://example.org/a.png'],
    ['too large', `data:image/png;base64,${PNG}${'A'.repeat(PHOTO_MAX_BASE64)}`],
  ])('refuses %s', (_what, uri) => {
    expect(() => photoInput(uri)).toThrow(ContactInputError);
  });
});

describe('vcf helpers', () => {
  it('splits a file into cards', () => {
    const one = vcard([]);
    expect(splitCards(`${one}\r\n${one.toLowerCase()}garbage`)).toHaveLength(2);
    expect(splitCards('hello')).toEqual([]);
  });
  it('splits as the line rule says, whatever the line breaks and nesting', () => {
    // The regular expression it replaces, quadratic on unclosed cards, as the reference on small files.
    const rule = (vcf: string) =>
      Array.from(vcf.matchAll(/^BEGIN:VCARD[ \t]*\r?$[\s\S]*?^END:VCARD[ \t]*\r?$/gim), (m) => m[0]);
    const pieces = [
      'BEGIN:VCARD',
      'begin:vcard \t',
      'END:VCARD',
      'end:VCARD\t',
      'FN:A',
      'X',
      '',
      ' BEGIN:VCARD',
    ];
    const breaks = ['\n', '\r\n', '\r', '\u2028', '\r\r'];
    let seed = 7;
    const pick = <T>(a: T[]): T => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return a[seed % a.length] as T;
    };
    for (let n = 0; n < 2000; n++) {
      let vcf = '';
      for (let i = pick([0, 1, 3, 6, 10]); i > 0; i--) vcf += pick(pieces) + pick(breaks);
      if (pick([true, false])) vcf += pick(pieces);
      expect(splitCards(vcf), JSON.stringify(vcf)).toEqual(rule(vcf));
    }
  });
  it('reads a 5 MB file of unclosed cards in linear time', () => {
    const trap = 'BEGIN:VCARD\n'.repeat(Math.floor(IMPORT_MAX_CHARS / 12));
    const started = performance.now();
    expect(splitCards(trap)).toEqual([]);
    expect(splitCards(`${trap}END:VCARD`)).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(1000);
  });
  it('stops after the most cards it was asked for', () => {
    const many = `${vcard([])}\r\n`.repeat(50);
    expect(splitCards(many, 3)).toHaveLength(3);
  });
  it('makes a safe file name', () => {
    expect(exportFilename('Amis / Été')).toEqual({ ascii: 'Amis Ete.vcf', utf8: 'Amis Été.vcf' });
    expect(exportFilename('Köln 日本').ascii).toBe('Koln _.vcf');
    expect(exportFilename('"\r\n..')).toEqual({ ascii: 'contacts.vcf', utf8: 'contacts.vcf' });
  });
});

describe('a write that sends back what the detail showed keeps the card', () => {
  const base = (extra: string[], photo?: string) =>
    parseVCard(vcard(extra).replace('END:VCARD', `${photo ? `${photo}\r\n` : ''}END:VCARD`));

  it('photo: null keeps a photo the detail could not show; the shown photo is not checked again', () => {
    const remote = base([], 'PHOTO;VALUE=uri:https://lh3.googleusercontent.com/a.jpg');
    expect(applyInput(remote, { photo: null }).photo).toEqual(remote.photo);
    // Declared JPEG, PNG bytes: shown as is, sent back as is, kept.
    const odd = base([], `PHOTO;ENCODING=b;TYPE=JPEG:${PNG}`);
    expect(applyInput(odd, { photo: `data:image/jpeg;base64,${PNG}` }).photo).toEqual(odd.photo);
    const shown = base([], `PHOTO;ENCODING=b;TYPE=PNG:${PNG}`);
    expect(applyInput(shown, { photo: null }).photo).toBeNull();
  });

  it('birthday: null keeps a birthday the detail could not read, removes a readable one', () => {
    for (const line of ['BDAY;VALUE=text:vers 1960', 'BDAY:1985']) {
      expect(applyInput(base([line]), { birthday: null }).extra).toContain(line);
    }
    expect(applyInput(base(['BDAY:19800203']), { birthday: null }).extra).not.toContain('BDAY:19800203');
  });

  it('addresses: a PO box only is kept; an edited address keeps its PO box, extended part, group and label', () => {
    const card = base([
      'ADR:Case postale 12;;;;;;',
      'item1.ADR;TYPE=home:;App. 4B;Rue du Lac 1;Lausanne;VD;1007;Switzerland',
      'item1.X-ABLabel:Home',
    ]);
    const extra = applyInput(card, {
      addresses: [
        {
          street: 'Rue du Lac 1',
          city: 'Lausanne',
          region: 'VD',
          postalCode: '1006',
          country: 'Switzerland',
        },
      ],
    }).extra;
    expect(extra).toContain('ADR:Case postale 12;;;;;;');
    expect(extra).toContain('item1.ADR;TYPE=home:;App. 4B;Rue du Lac 1;Lausanne;VD;1006;Switzerland');
    expect(extra).toContain('item1.X-ABLabel:Home');
  });
});

describe('stableUid', () => {
  it('is the same for the same card and book, whatever the line endings, and differs by book', () => {
    const a = 'BEGIN:VCARD\r\nFN:A\r\nEND:VCARD\r\n';
    expect(stableUid('b1', a)).toBe(stableUid('b1', a.replaceAll('\r\n', '\n')));
    expect(stableUid('b1', a)).not.toBe(stableUid('b2', a));
    expect(stableUid('b1', a)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
