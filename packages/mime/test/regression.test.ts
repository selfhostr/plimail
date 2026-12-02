// Regressions found by fuzzing (test/fuzz.test.ts). The small cases are kept as messages in
// test/fixtures; the ones that need megabytes are built here.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseHeadersOnly, parseMessage } from '../src/parse/index.ts';
import { sanitizeEmail } from '../src/sanitize/index.ts';
import { cpuTimed as timed } from './cpuTime.ts';

const fixturesDir = new URL('./fixtures/', import.meta.url);
const fixtures = readdirSync(fixturesDir).filter((f) => f.endsWith('.eml'));
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(name, fixturesDir)));
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));

describe('regression corpus', () => {
  it.each(fixtures)('%s parses, keeps its visible text and sanitizes', async (file) => {
    const raw = fixture(file);
    expect(() => parseHeadersOnly(raw)).not.toThrow();
    const parsed = await parseMessage(raw);
    if (readFileSync(new URL(file, fixturesDir), 'latin1').includes('hello visible'))
      expect(`${parsed.text ?? ''}${parsed.html ?? ''}`).toContain('hello visible');
    if (parsed.html) expect(() => sanitizeEmail(parsed.html ?? '', { onWarning: () => {} })).not.toThrow();
  });
});

describe('visible text is never dropped without a warning', () => {
  it.each([
    ['boundary-never-appears.eml', /no part delimited/],
    ['multipart-preamble-only.eml', /no part delimited/],
    ['base64-not-base64.eml', /is not base64/],
  ])('%s shows the body as received', async (file, why) => {
    const parsed = await parseMessage(fixture(file));
    expect(parsed.text).toContain('hello visible');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(why));
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/showing it as received/));
  });

  it.each(['content-type-no-subtype.eml', 'content-type-garbage.eml'])(
    '%s is read as text/plain (RFC 2045 5.2), not as a nameless attachment',
    async (file) => {
      const parsed = await parseMessage(fixture(file));
      expect(parsed.text).toBe('hello visible\r\n');
      expect(parsed.attachments).toEqual([]);
      expect(parsed.warnings).toContainEqual(expect.stringMatching(/not a MIME type/));
    },
  );

  it('keeps an empty multipart empty', async () => {
    const raw = bytes(
      'Content-Type: multipart/alternative; boundary=e\r\n\r\n--e\r\nContent-Type: text/plain\r\n\r\n\r\n--e--\r\n',
    );
    const parsed = await parseMessage(raw);
    expect(parsed.text ?? '').toBe('');
    expect(parsed.warnings).toEqual([]);
  });

  it('keeps a quoted-printable body of soft line breaks empty', async () => {
    const parsed = await parseMessage(bytes('Content-Transfer-Encoding: quoted-printable\r\n\r\n=\r\n=\r\n'));
    expect(parsed.text).toBeNull();
    expect(parsed.warnings).toEqual([]);
  });

  it('decodes base64 with a little junk, and says the junk was skipped', async () => {
    const parsed = await parseMessage(
      bytes(
        'Content-Transfer-Encoding: base64\r\n\r\naGVsbG8gdmlzaWJsZSBhbmQgYSBsb25nZXIgbGluZQ==  \r\n!\r\n',
      ),
    );
    expect(parsed.text).toBe('hello visible and a longer line');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/outside base64; they were skipped/));
  });

  it('reads lines ended by CR alone', async () => {
    const raw = fixture('cr-only-line-endings.eml');
    expect(parseHeadersOnly(raw).subject).toBe('old mac');
    const parsed = await parseMessage(raw);
    expect(parsed.headers.subject).toBe('old mac');
    expect(parsed.text).toContain('hello visible');
    expect(parsed.warnings).toContain('lines end with CR alone; read as CRLF');
  });

  it('says when a multipart never closes', async () => {
    const parsed = await parseMessage(fixture('multipart-unclosed.eml'));
    expect(parsed.text).toContain('hello visible');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/missing its closing boundary/));
  });

  // Fuzz seeds 1514919131, -1386348457, 1026354151, 526734407: a nested multipart reused its parent's
  // boundary, so its closing line closed the parent and the parts after it fell in the epilogue, unseen.
  it('says when text follows the closing boundary', async () => {
    const parsed = await parseMessage(fixture('parts-after-closing-boundary.eml'));
    expect(parsed.text).toContain('hello visible');
    expect(parsed.text).not.toContain('after the close');
    expect(parsed.warnings).toContainEqual(
      expect.stringMatching(/^part 1: multipart\/mixed has text after its closing boundary/),
    );
  });

  // Fuzz seeds -1664232389, 400314402: lines ending in CR CR LF. postal-mime reads a line of CRs as
  // the blank one that ends the headers; the structure walk did not, saw no body, and the check that
  // shows a body which is not the base64 it claims to be never ran.
  it('reads a CR CR LF blank line as the end of the headers, as postal-mime does', async () => {
    const parsed = await parseMessage(fixture('crcrlf-base64-not-base64.eml'));
    expect(parsed.text).toContain('hello visible');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/is not base64/));
  });

  it('numbers the parts of a multipart whose lines end in CR CR LF', async () => {
    const parsed = await parseMessage(fixture('crcrlf-attachment.eml'));
    expect(parsed.headers.subject).toBe('doubled CR');
    expect(parsed.text).toContain('hello visible');
    expect(parsed.attachments.map((a) => [a.partId, a.filename])).toEqual([['2', 'a.pdf']]);
    expect(parsed.warnings).toEqual([]);
  });
});

describe('decoding warnings are exposed', () => {
  it('keeps an encoded-word that is not base64 as written', async () => {
    const parsed = await parseMessage(fixture('ew-invalid-base64.eml'));
    expect(parsed.headers.subject).toBe('=?utf-8?b?!!not base64!!?= tail');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/not valid base64/));
  });

  it('names an unknown encoded-word charset', async () => {
    const parsed = await parseMessage(bytes('Subject: =?x-bogus?q?hello?=\r\n\r\nbody'));
    expect(parsed.headers.subject).toBe('hello');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/charset "x-bogus" is unknown/));
  });

  it('does not warn for charsets postal-mime knows under another name', async () => {
    for (const cs of [
      'utf-8',
      'UTF8',
      'iso-8859-1',
      'us-ascii',
      'cp1252',
      'ks_c_5601-1987',
      'x-sjis',
      'latin1',
    ]) {
      const parsed = await parseMessage(
        bytes(`Subject: =?${cs}?q?hello?=\r\nContent-Type: text/plain; charset=${cs}\r\n\r\nbody`),
      );
      expect([cs, parsed.warnings]).toEqual([cs, []]);
    }
  });

  it('names an unknown body charset', async () => {
    const parsed = await parseMessage(fixture('body-unknown-charset.eml'));
    expect(parsed.text).toContain('hello visible');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/charset "x-no-such-charset" is unknown/));
  });

  it('says when the Date header is not a date', async () => {
    const parsed = await parseMessage(bytes('Date: not a date\r\n\r\nbody'));
    expect(parsed.headers.date).toBeNull();
    expect(parsed.warnings).toContain('Date header could not be parsed');
  });

  it('caps the warning list', async () => {
    const words = Array.from({ length: 100 }, (_, i) => `=?x-bogus-${i}?q?a?=`).join(' ');
    const parsed = await parseMessage(bytes(`Subject: ${words}\r\n\r\nbody`));
    expect(parsed.warnings.length).toBe(21);
    expect(parsed.warnings.at(-1)).toBe('further warnings omitted');
  });

  it('reads a trailing date comment off without a regex', async () => {
    const parsed = await parseMessage(bytes('Date: Tue, 01 Dec 2026 10:00:00 +0100 (CET)\r\n\r\nbody'));
    expect(parsed.headers.date).toBe('2026-12-01T09:00:00.000Z');
  });
});

describe('postal-mime limits do not lose the message', () => {
  it('a header block over 2 MB', async () => {
    const raw = bytes(`Subject: big\r\nX-Pad: ${'a'.repeat(3_000_000)}\r\n\r\nhello visible\r\n`);
    const parsed = await parseMessage(raw);
    expect(parsed.headers.subject).toBe('big');
    expect(parsed.text).toContain('hello visible');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/Maximum header size/));
  });

  it('multiparts nested 300 deep', async () => {
    let s = 'Subject: deep\r\n';
    for (let i = 0; i < 300; i++) s += `Content-Type: multipart/mixed; boundary=b${i}\r\n\r\n--b${i}\r\n`;
    const parsed = await parseMessage(bytes(`${s}Content-Type: text/plain\r\n\r\nhello visible\r\n`));
    expect(parsed.text).toContain('hello visible');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/nesting depth/));
  });

  it('20 000 parts', async () => {
    const part = '--b\r\nContent-Type: application/octet-stream\r\n\r\nx\r\n';
    const raw = bytes(
      `Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhello visible\r\n${part.repeat(20_000)}--b--\r\n`,
    );
    const parsed = await parseMessage(raw);
    expect(parsed.text).toContain('hello visible');
    expect(parsed.warnings).toContainEqual(expect.stringMatching(/part count/));
  });
});

describe('time stays linear', () => {
  it('a Date header of 200 000 "("', async () => {
    const raw = bytes(`Date: ${'('.repeat(200_000)}x\r\n\r\nbody`);
    const { value, ms } = await timed(() => parseMessage(raw));
    expect(value.headers.date).toBeNull();
    expect(ms).toBeLessThan(2000);
    expect((await timed(() => parseHeadersOnly(raw))).ms).toBeLessThan(2000);
  });

  it('HTML of 200 000 unclosed <div>', async () => {
    const html = '<div>'.repeat(200_000);
    const warnings: string[] = [];
    const { value, ms } = await timed(() =>
      sanitizeEmail(`${html}hello visible`, { onWarning: (w) => warnings.push(w) }),
    );
    expect(ms).toBeLessThan(3000);
    expect(value).toContain('hello visible');
    expect(warnings).toContainEqual(expect.stringMatching(/keeping the text only/));
  });

  it('HTML of 60 000 flat tags past the size cap keeps its markup', async () => {
    const html = '<p>line</p>'.repeat(60_000);
    const { value, ms } = await timed(() => sanitizeEmail(html, { onWarning: () => {} }));
    expect(ms).toBeLessThan(5000);
    expect(value.startsWith('<p>line</p><p>line</p>')).toBe(true);
  });

  it('a text-only fallback drops script, style, title, textarea, noscript and comments with their content', () => {
    const hidden = [
      '<script>SCRIPTTEXT</script>',
      '<STYLE type=x>STYLETEXT</STYLE >',
      '<title>TITLETEXT</title>',
      '<textarea>AREATEXT</textarea>',
      '<noscript>NOSCRIPTTEXT</noscript>',
      '<!-- COMMENTTEXT <b> -->',
    ].join('');
    const html = `${'<div>'.repeat(30_000)}before ${hidden} after<!-- unclosed COMMENTTAIL`;
    const out = sanitizeEmail(html, { onWarning: () => {} });
    expect(out).toContain('before');
    expect(out).toContain('after');
    expect(out).not.toMatch(
      /SCRIPTTEXT|STYLETEXT|TITLETEXT|AREATEXT|NOSCRIPTTEXT|COMMENTTEXT|COMMENTTAIL|-->/,
    );
  });

  it('a text-only fallback stays linear on 10 MB of unclosed <style>', async () => {
    const html = `${'<div>'.repeat(30_000)}hello visible<style>${'a{b:c}'.repeat(1_800_000)}`;
    expect(html.length).toBeGreaterThan(10_000_000);
    const { value, ms } = await timed(() => sanitizeEmail(html, { onWarning: () => {} }));
    expect(ms).toBeLessThan(5000);
    expect(value).toContain('hello visible');
    expect(value).not.toContain('a{b:c}');
  });

  it('a text-only fallback cannot re-form a tag', async () => {
    const html = `${'<div>'.repeat(30_000)}<<b>script>alert(1)<</b>/script><img src=x onerror=alert(1)`;
    const out = sanitizeEmail(html, { onWarning: () => {} });
    expect(out).not.toMatch(/<script|<img|onerror="/i);
  });
});
