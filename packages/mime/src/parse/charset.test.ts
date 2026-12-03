// INV-13 (specs/invariants.md): a declared charset is used when it is supported; an unknown or bogus
// label is read as UTF-8 when the bytes are valid UTF-8, else as windows-1252. A corpus of mixed
// cases, built byte by byte, with exact expected strings.
import { describe, expect, it } from 'vitest';
import { c1ToWindows1252, isWindows1252Label, trimPartialUtf8 } from './charset.ts';
import { parseMessage } from './parse.ts';

const latin1 = (s: string) => Buffer.from(s, 'latin1');
const utf8 = (s: string) => Buffer.from(s, 'utf8');
const crlf = (...lines: (string | Buffer)[]) =>
  new Uint8Array(Buffer.concat(lines.flatMap((l) => [Buffer.isBuffer(l) ? l : latin1(l), latin1('\r\n')])));
const b64 = (b: Buffer) => b.toString('base64');

const message = (subject: string | Buffer, contentType: string, cte: string, body: Buffer) =>
  crlf(
    'From: Alice <alice@example.test>',
    'To: bob@example.test',
    Buffer.concat([latin1('Subject: '), Buffer.isBuffer(subject) ? subject : latin1(subject)]),
    'MIME-Version: 1.0',
    `Content-Type: ${contentType}`,
    `Content-Transfer-Encoding: ${cte}`,
    '',
    body,
  );

describe('INV-13 encoded-words', () => {
  const subjectOf = async (subject: string) =>
    (await parseMessage(message(subject, 'text/plain; charset=utf-8', '7bit', latin1('x')))).headers.subject;

  it.each([
    ['unknown label, UTF-8 bytes (B)', `=?x-bogus?B?${b64(utf8('Grüße aus Zürich'))}?=`, 'Grüße aus Zürich'],
    ['unknown label, UTF-8 bytes (Q)', '=?unknown-8bit?Q?caf=C3=A9_cr=C3=A8me?=', 'café crème'],
    ['unknown label, Latin-1 bytes', '=?x-unknown?Q?Gr=FC=DFe?=', 'Grüße'],
    ['unknown label, windows-1252 bytes', '=?utf8x?Q?=93quoted=94_=80?=', '“quoted” €'],
    ['typo label, UTF-8 split across two words', '=?utf-88?Q?caf=C3?= =?utf-88?Q?=A9?=', 'café'],
    ['unknown label with a language tag', '=?x-bogus*fr?Q?=C3=A9t=C3=A9?=', 'été'],
    [
      'unknown label next to a UTF-8 word',
      `=?x-bogus?Q?Hyv=E4=E4?= =?utf-8?B?${b64(utf8('päivää'))}?=`,
      'Hyvääpäivää',
    ],
    ['us-ascii carrying UTF-8 is read as UTF-8', '=?us-ascii?Q?caf=C3=A9?=', 'café'],
    ['us-ascii carrying Latin-1 falls back to windows-1252', '=?us-ascii?Q?caf=E9?=', 'café'],
    ['supported ISO-8859-1 is its own charset', '=?iso-8859-1?Q?Hyv=E4=E4_p=E4iv=E4=E4?=', 'Hyvää päivää'],
    ['supported ISO-8859-15 is its own charset', '=?iso-8859-15?Q?=A4uro?=', '€uro'],
    [
      'supported KOI8-R is its own charset',
      `=?koi8-r?B?${b64(latin1('\xf0\xd2\xc9\xd7\xc5\xd4'))}?=`,
      'Привет',
    ],
    // C3 A9 is "Ã©" in windows-1252: a supported charset is not second-guessed by UTF-8.
    ['supported windows-1252 is never read as UTF-8', '=?windows-1252?Q?=C3=A9?=', 'Ã©'],
  ])('%s', async (_name, subject, expected) => {
    expect(await subjectOf(subject)).toBe(expected);
  });

  it('reads an unknown-charset display name the same way', async () => {
    const parsed = await parseMessage(
      crlf(
        'From: =?x-typo?Q?J=C3=BCrg?= <jurg@example.test>',
        'Cc: =?x-typo?Q?Fran=E7oise?= <f@example.test>',
        '',
        'x',
      ),
    );
    expect(parsed.headers.from).toEqual([{ name: 'Jürg', email: 'jurg@example.test' }]);
    expect(parsed.headers.cc).toEqual([{ name: 'Françoise', email: 'f@example.test' }]);
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/charset "x-typo" is unknown/));
  });

  it('decodes raw 8-bit header lines one by one: a Latin-1 name does not spoil a UTF-8 subject', async () => {
    const parsed = await parseMessage(
      crlf(
        Buffer.concat([latin1('From: '), latin1('Jos\xe9 <jose@example.test>')]),
        Buffer.concat([latin1('Subject: '), utf8('Ünïcödé ✓')]),
        '',
        'x',
      ),
    );
    expect(parsed.headers.subject).toBe('Ünïcödé ✓');
    expect(parsed.headers.from).toEqual([{ name: 'José', email: 'jose@example.test' }]);
  });
});

describe('INV-13 body parts', () => {
  it.each([
    [
      'unknown label, UTF-8, 8bit',
      'text/plain; charset="x-made-up"',
      '8bit',
      utf8('Ünïcödé ✓\r\n'),
      'Ünïcödé ✓',
    ],
    [
      'unknown label, Latin-1, 8bit',
      'text/plain; charset=x-made-up',
      '8bit',
      latin1('Caf\xe9 \xe0 la carte\r\n'),
      'Café à la carte',
    ],
    [
      'unknown label, UTF-8, base64',
      'text/plain; charset=unknown-8bit',
      'base64',
      latin1(`${b64(utf8('Grüße, 日本'))}\r\n`),
      'Grüße, 日本',
    ],
    [
      'unknown label, windows-1252, base64',
      'text/plain; charset=unknown-8bit',
      'base64',
      latin1(`${b64(latin1('\x93hi\x94 \x80'))}\r\n`),
      '“hi” €',
    ],
    [
      'unknown label, UTF-8, quoted-printable with a soft break',
      'text/plain;\r\n\tcharset=utf-88',
      'quoted-printable',
      latin1('caf=C3=\r\n=A9 cr=C3=A8me\r\n'),
      'café crème',
    ],
    [
      'unknown label, Latin-1, quoted-printable',
      'text/plain; charset="x-typo"',
      'quoted-printable',
      latin1('Fran=E7oise\r\n'),
      'Françoise',
    ],
    [
      'supported ISO-8859-2 is its own charset',
      'text/plain; charset=iso-8859-2',
      '8bit',
      latin1('\xb1\xb6\r\n'),
      'ąś',
    ],
    [
      'supported windows-1252 is never read as UTF-8',
      'text/plain; charset=windows-1252',
      '8bit',
      latin1('\xc3\xa9\r\n'),
      'Ã©',
    ],
    [
      'us-ascii carrying UTF-8 is read as UTF-8',
      'text/plain; charset=us-ascii',
      '8bit',
      utf8('Ünïcödé\r\n'),
      'Ünïcödé',
    ],
  ])('%s', async (_name, contentType, cte, body, expected) => {
    const parsed = await parseMessage(message('s', contentType, cte, body));
    expect(parsed.text?.trim()).toBe(expected);
  });

  it('chooses per part, and says which', async () => {
    const raw = crlf(
      'From: a@example.test',
      'Subject: alt',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain; charset=x-made-up',
      'Content-Transfer-Encoding: 8bit',
      '',
      utf8('Grüße'),
      '--b',
      'Content-Type: text/html; charset=x-made-up',
      'Content-Transfer-Encoding: 8bit',
      '',
      latin1('<p>Gr\xfc\xdfe</p>'),
      '--b--',
    );
    const parsed = await parseMessage(raw);
    expect(parsed.text?.trim()).toBe('Grüße');
    expect(parsed.html).toContain('<p>Grüße</p>');
    expect(parsed.warnings).toContain('part 1: charset "x-made-up" is unknown; read as UTF-8');
    expect(parsed.warnings).toContain(
      'part 2: charset "x-made-up" is unknown; read as windows-1252 (not valid UTF-8)',
    );
  });

  it('leaves the attachments of a message with an unknown body charset byte for byte', async () => {
    const pdf = latin1('%PDF-1.4 \xff\xfe\x00 binary');
    const raw = crlf(
      'From: a@example.test',
      'Subject: att',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="m"',
      '',
      '--m',
      'Content-Type: text/plain; charset=x-bogus',
      '',
      utf8('Ünïcödé'),
      '--m',
      'Content-Type: application/pdf; name="a.pdf"',
      'Content-Disposition: attachment; filename="a.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      b64(pdf),
      '--m--',
    );
    const parsed = await parseMessage(raw);
    expect(parsed.text?.trim()).toBe('Ünïcödé');
    expect(parsed.attachments.map((a) => [a.partId, a.filename, a.size])).toEqual([
      ['2', 'a.pdf', pdf.length],
    ]);
  });
});

describe('windows-1252 repair helpers', () => {
  it('knows the labels WHATWG reads as windows-1252', () => {
    for (const label of ['iso-8859-1', 'ISO-8859-1', ' latin1 ', 'us-ascii', 'windows-1252', 'cp1252', 'l1'])
      expect(isWindows1252Label(label), label).toBe(true);
    for (const label of ['utf-8', 'iso-8859-15', 'koi8-r', 'x-made-up', '', null, undefined])
      expect(isWindows1252Label(label), String(label)).toBe(false);
  });

  it('reads C1 controls again as windows-1252', () => {
    expect(c1ToWindows1252('J\u0092ai \u0093ok\u0094 \u0080 \u0085')).toBe('J’ai “ok” € …');
    // the five bytes windows-1252 leaves undefined stay what they were
    expect(c1ToWindows1252('\u0081\u008d\u008f\u0090\u009d')).toBe('\u0081\u008d\u008f\u0090\u009d');
    expect(c1ToWindows1252('café ’')).toBe('café ’');
  });

  it('drops a UTF-8 character cut at the end, and only that', () => {
    const s = utf8('J’ai \u{1f600}');
    const dec = (b: Uint8Array) => Buffer.from(b).toString('utf8');
    for (let cut = 1; cut <= 4; cut++)
      expect(dec(trimPartialUtf8(s.subarray(0, s.length - cut)))).toBe('J’ai ');
    expect(dec(trimPartialUtf8(s))).toBe('J’ai \u{1f600}');
    const quote = utf8('J’');
    expect(dec(trimPartialUtf8(quote.subarray(0, 2)))).toBe('J');
    expect(dec(trimPartialUtf8(quote.subarray(0, 3)))).toBe('J');
    expect(dec(trimPartialUtf8(quote))).toBe('J’');
    // a stray byte that is not the start of a cut character is kept (it decodes as it did before)
    expect(trimPartialUtf8(latin1('caf\xe9 ok'))).toHaveLength(7);
    expect(trimPartialUtf8(new Uint8Array())).toHaveLength(0);
  });
});
