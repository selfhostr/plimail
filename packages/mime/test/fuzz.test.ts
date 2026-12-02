// Property tests on hostile and broken mail: whatever the bytes, parsing and sanitizing never throw,
// stay fast, and the visible text is not lost without a warning. FUZZ_RUNS=5000 digs deeper; a
// failure prints its seed and the shrunk input, which belongs in test/fixtures once fixed.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type ParsedMessage, parseHeadersOnly, parseMessage } from '../src/parse/index.ts';
import { sanitizeEmail } from '../src/sanitize/index.ts';
import { corpusFiles, readCorpus } from './compare.ts';
import { cpuTimed } from './cpuTime.ts';

const numRuns = Number(process.env.FUZZ_RUNS ?? 150);
const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
const bytesAsText = (b: Uint8Array) => Buffer.from(b).toString('latin1');

// Small inputs: anything over this is a loop gone wrong, not a slow machine.
const SMALL_INPUT_MS = 2000;

async function check(raw: Uint8Array): Promise<ParsedMessage> {
  const { value: parsed, ms } = await cpuTimed(async () => {
    const headers = parseHeadersOnly(raw);
    expect(typeof headers.subject).toBe('string');
    const parsed = await parseMessage(raw);
    if (parsed.html) sanitizeEmail(parsed.html, { onWarning: () => {} });
    return parsed;
  });
  expect(Array.isArray(parsed.warnings)).toBe(true);
  for (const w of parsed.warnings) expect(typeof w).toBe('string');
  expect(parsed.text === null || typeof parsed.text === 'string').toBe(true);
  expect(parsed.html === null || typeof parsed.html === 'string').toBe(true);
  expect(ms).toBeLessThan(SMALL_INPUT_MS);
  return parsed;
}

// --- pieces of hostile mail -------------------------------------------------------------------

const rawBytes = (maxLength: number) => fc.uint8Array({ maxLength }).map(bytesAsText);
const eightBit = fc
  .array(fc.integer({ min: 0x80, max: 0xff }), { maxLength: 20 })
  .map((a) => String.fromCharCode(...a));
const charset = fc.constantFrom(
  'utf-8',
  'UTF-8',
  'iso-8859-1',
  'windows-1252',
  'koi8-r',
  'shift_jis',
  'gb2312',
  'utf-7',
  'utf-16',
  'x-bogus',
  'utf-8*fr',
  '',
  '"',
);
const encodedWord = fc
  .tuple(
    charset,
    fc.constantFrom('b', 'B', 'q', 'Q', 'x'),
    fc.oneof(fc.base64String({ maxLength: 40 }), rawBytes(20), fc.string({ maxLength: 20 }), eightBit),
  )
  .map(([cs, mode, payload]) => `=?${cs}?${mode}?${payload}?=`);
const headerValue = fc
  .array(
    fc.oneof(
      encodedWord,
      eightBit,
      rawBytes(30),
      fc.string({ maxLength: 30 }),
      fc.constantFrom('=?utf-8?q?unterminated', '=?', '?=', '<', '"', '(', ',', '@', '\u0000'),
    ),
    { maxLength: 6 },
  )
  .map((a) => a.join(' '));
const extraHeaders = fc
  .array(
    fc.tuple(
      fc.constantFrom(
        'Subject',
        'From',
        'To',
        'Cc',
        'Reply-To',
        'Date',
        'Message-ID',
        'X-Junk',
        'List-Unsubscribe',
      ),
      headerValue,
    ),
    { maxLength: 5 },
  )
  .map((hs) => hs.map(([n, v]) => `${n}: ${v}\n`).join(''));

const marker = fc.nat(999_999).map((n) => `VISIBLE_${n}_x`);
const body = fc.oneof(
  marker,
  rawBytes(200),
  fc.base64String({ maxLength: 200 }),
  fc.constantFrom(
    '=ZZ=\n=',
    '=\n=\n',
    'not base64!!',
    '-----BEGIN PGP MESSAGE-----\ngarbage',
    'eJ8+IgAA!!',
    '\u0000\u0000',
  ),
  fc.tuple(marker, rawBytes(50)).map(([m, b]) => `${m}\n${b}`),
);
const leafType = fc.constantFrom(
  'text/plain',
  'text/html',
  'text/calendar; method=REQUEST',
  'application/octet-stream',
  'application/ms-tnef',
  'application/pkcs7-signature',
  'application/pkcs7-mime; smime-type=enveloped-data',
  'application/pgp-encrypted',
  'application/pgp-signature',
  'image/png',
  'text',
  '',
  ';;;',
);
const cte = fc.constantFrom(
  null,
  '7bit',
  '8bit',
  'binary',
  'base64',
  'quoted-printable',
  'x-uuencode',
  'BASE64',
);
const disposition = fc.constantFrom(
  null,
  'inline',
  'attachment',
  'attachment; filename=""',
  'attachment; filename="a.pdf"',
  "attachment; filename*=utf-8''%E2%80%AEgpj.exe",
);

// ASCII bytes labelled UTF-16 decode, as the label says, to other characters (VISIBLE_0_x comes out
// as CJK): that is reading the label, not losing text. A part labelled UTF-16 writes its marker in
// UTF-16 instead, and the check below leaves it out, as the plain text property does: whether it
// comes back depends on byte alignment, which a junk header line that postal-mime reads as the
// first body line shifts by one.
const utf16 = (s: string) => Buffer.from(s, 'utf16le').toString('latin1');
const MARKER = /VISIBLE_\d+_x/g;

const leaf = fc
  .record({ type: leafType, charset, cte, disposition, extra: extraHeaders, body })
  .map(
    (p) =>
      `Content-Type: ${p.type}${p.charset ? `; charset=${p.charset}` : ''}\n` +
      (p.cte ? `Content-Transfer-Encoding: ${p.cte}\n` : '') +
      (p.disposition ? `Content-Disposition: ${p.disposition}\n` : '') +
      `${p.extra}\n${p.charset === 'utf-16' ? p.body.replace(MARKER, utf16) : p.body}`,
  );

const boundary = fc.oneof(
  fc.constantFrom('b', 'b-inner', '=_x', '"quoted"'),
  fc.stringMatching(/^[A-Za-z0-9'()+_,./:=?-]{1,40}$/),
);

const { part } = fc.letrec<{ part: string; multipart: string; message: string }>((tie) => ({
  part: fc.oneof({ depthSize: 'small', withCrossShrink: true }, leaf, tie('multipart'), tie('message')),
  multipart: fc
    .record({
      sub: fc.constantFrom('mixed', 'alternative', 'related', 'signed', 'encrypted', 'report'),
      boundary,
      preamble: fc.oneof(fc.constant(''), rawBytes(20)),
      children: fc.array(tie('part'), { maxLength: 4 }),
      close: fc.boolean(),
      declared: fc.boolean(),
    })
    .map((m) => {
      const b = m.boundary.replace(/^"|"$/g, '');
      const children = m.children.map((c) => `--${b}\n${c}\n`).join('');
      return (
        `Content-Type: multipart/${m.sub}${m.declared ? `; boundary=${m.boundary}` : ''}\n\n` +
        `${m.preamble}\n${children}${m.close ? `--${b}--\n` : ''}`
      );
    }),
  message: fc
    .tuple(extraHeaders, tie('part'), fc.constantFrom(null, 'base64', '7bit'))
    .map(
      ([h, inner, enc]) =>
        `Content-Type: message/rfc822\n${enc ? `Content-Transfer-Encoding: ${enc}\n` : ''}\n${h}${inner}`,
    ),
}));

// Every line ending the same way (CR alone included), or each one picked at random. A bare CR among
// LF line ends is not a line end, for postal-mime or any other parser: it is left out of the mix.
const lineEndings = fc.oneof(
  fc.constantFrom(['\r\n'], ['\n'], ['\r']).map((a) => [...a]),
  fc.array(fc.constantFrom('\r\n', '\n', '\r\r\n'), { minLength: 1, maxLength: 7 }),
);
const withEndings = (s: string, ends: string[]) => {
  let i = 0;
  return s.replace(/\n/g, () => ends[i++ % ends.length] ?? '\n');
};

const message = fc
  .tuple(extraHeaders, part, lineEndings)
  .map(([h, p, ends]) => latin1(withEndings(`From: a@example.test\n${h}${p}`, ends)));

// --- properties -------------------------------------------------------------------------------

describe('fuzz: never throws, stays fast', () => {
  it('arbitrary bytes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 4000 }), async (raw) => {
        await check(raw);
      }),
      { numRuns },
    );
  });

  it('generated hostile MIME trees', async () => {
    await fc.assert(
      fc.asyncProperty(message, async (raw) => {
        const parsed = await check(raw);
        // Visible text is not lost in silence: a message that carried a marker shows something,
        // or lists an attachment, or says why it could not.
        if (/VISIBLE_\d+_x/.test(bytesAsText(raw)))
          expect(
            /VISIBLE_\d+_x/.test(`${parsed.text ?? ''}${parsed.html ?? ''}`) ||
              parsed.attachments.length > 0 ||
              parsed.calendars.length > 0 ||
              parsed.warnings.length > 0,
          ).toBe(true);
      }),
      { numRuns },
    );
  });

  it('mutated corpus messages', async () => {
    const mutation = fc.oneof(
      fc.record({ op: fc.constant('flip' as const), at: fc.nat(), byte: fc.integer({ min: 0, max: 255 }) }),
      fc.record({ op: fc.constant('cut' as const), at: fc.nat(), len: fc.nat(200) }),
      fc.record({
        op: fc.constant('dup' as const),
        at: fc.nat(),
        len: fc.nat(200),
        times: fc.integer({ min: 1, max: 50 }),
      }),
      fc.record({
        op: fc.constant('insert' as const),
        at: fc.nat(),
        text: fc.constantFrom('\u0000', '\r', '\n--', '=?', '<div>', '\n\n', '=\n'),
      }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...corpusFiles),
        fc.array(mutation, { maxLength: 8 }),
        async (file, muts) => {
          let s = bytesAsText(readCorpus(file));
          for (const m of muts) {
            const at = s.length ? m.at % s.length : 0;
            if (m.op === 'flip') s = s.slice(0, at) + String.fromCharCode(m.byte) + s.slice(at + 1);
            else if (m.op === 'cut') s = s.slice(0, at) + s.slice(at + m.len);
            else if (m.op === 'dup')
              s = s.slice(0, at) + s.slice(at, at + m.len).repeat(m.times) + s.slice(at);
            else s = s.slice(0, at) + m.text + s.slice(at);
          }
          await check(latin1(s));
        },
      ),
      { numRuns },
    );
  });

  it('a plain text body always comes back, whatever the headers and line endings', async () => {
    await fc.assert(
      fc.asyncProperty(
        extraHeaders,
        marker,
        charset.filter((c) => c !== 'utf-16'),
        lineEndings,
        async (h, m, cs, ends) => {
          const raw = latin1(
            withEndings(`${h}Content-Type: text/plain; charset=${cs || 'utf-8'}\n\n${m}\n`, ends),
          );
          const parsed = await check(raw);
          expect(parsed.text ?? '').toContain(m);
        },
      ),
      { numRuns },
    );
  });

  it('every text part of a well-formed multipart/mixed comes back', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(marker, { minLength: 1, maxLength: 5 }), boundary, async (markers, b) => {
        const bare = b.replace(/^"|"$/g, '');
        const parts = markers.map((m) => `--${bare}\r\nContent-Type: text/plain\r\n\r\n${m}\r\n`).join('');
        const raw = latin1(`Content-Type: multipart/mixed; boundary=${b}\r\n\r\n${parts}--${bare}--\r\n`);
        const parsed = await check(raw);
        for (const m of markers) expect(parsed.text ?? '').toContain(m);
      }),
      { numRuns },
    );
  });
});

// Shapes that turn a linear parser quadratic. Each is parsed at 1 MB and at 10 MB, and the bound is
// on the ratio of the two CPU times: linear grows about 10x, quadratic about 100x. An absolute limit
// on the 10 MB run only measures the CI runner, which is what made this test flaky.
describe('fuzz: 10 MB inputs stay linear', () => {
  const MB = 1024 * 1024;
  const MAX_RATIO = 35;
  // Below this the 1 MB run is mostly noise (timer, GC), so the ratio is taken against the floor.
  const BASELINE_FLOOR_MS = 50;
  let size = MB;
  const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length));
  const cap = (s: string) => s.slice(0, Math.floor(size * 0.15));
  const shapes: Record<string, () => string> = {
    'one line': () => `Subject: a\r\n\r\n${fill('x')}`,
    'only LF': () => `Subject: a\r\n\r\n${fill('\n')}`,
    'only CR': () => `Subject: a\r\n\r\n${fill('\r')}`,
    NUL: () => `Subject: a\r\n\r\n${fill('\u0000')}`,
    'bad base64': () => `Content-Transfer-Encoding: base64\r\n\r\n${fill('!@#$')}`,
    'bad quoted-printable': () => `Content-Transfer-Encoding: quoted-printable\r\n\r\n${fill('=Z=')}`,
    'soft line breaks': () => `Content-Transfer-Encoding: quoted-printable\r\n\r\n${fill('=\r\n')}`,
    'boundary look-alikes': () => `Content-Type: multipart/mixed; boundary=b\r\n\r\n${fill('--bx\r\n')}`,
    'empty parts': () => `Content-Type: multipart/mixed; boundary=b\r\n\r\n${fill('--b\r\n')}`,
    'unclosed divs': () => `Content-Type: text/html\r\n\r\n${fill('<div>')}`,
    'unclosed attributes': () => `Content-Type: text/html\r\n\r\n${fill('<a href="')}`,
    'comment openers': () => `Content-Type: text/html\r\n\r\n${fill('<!--<p>')}`,
    'encoded words': () => `Subject: ${cap(fill('=?utf-8?q?a?= '))}\r\n\r\nbody`,
    'date parens': () => `Date: ${cap(fill('('))}\r\n\r\nbody`,
    'address commas': () => `To: ${cap(fill('a@b,'))}\r\n\r\nbody`,
    'folded header': () => `Subject: a\r\n${fill(' b\r\n')}\r\nbody`,
  };
  const run = async (name: string, mb: number) => {
    size = mb * MB;
    const raw = latin1(shapes[name]?.() ?? '');
    const before = process.memoryUsage().rss;
    const { ms } = await cpuTimed(async () => {
      parseHeadersOnly(raw);
      const parsed = await parseMessage(raw);
      if (parsed.html) sanitizeEmail(parsed.html, { onWarning: () => {} });
    });
    return { ms, rss: process.memoryUsage().rss - before };
  };
  it.each(Object.keys(shapes))('%s', async (name) => {
    // The lowest of two small runs: the first pays for compiling.
    const small = Math.min((await run(name, 1)).ms, (await run(name, 1)).ms);
    const big = await run(name, 10);
    expect(big.ms).toBeLessThan(Math.max(small, BASELINE_FLOOR_MS) * MAX_RATIO);
    expect(big.rss).toBeLessThan(1024 * 1024 * 1024);
  });
});
