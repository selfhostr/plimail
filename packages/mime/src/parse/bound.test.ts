import { describe, expect, it } from 'vitest';
import { boundHeaderBlock, MAX_FIELD_BYTES, MAX_FIELDS_TOTAL, MAX_LIST_FIELD_BYTES } from './bound.ts';
import { parseHeadersOnly } from './parse.ts';

const block = (text: string) => Buffer.from(text, 'latin1');
const cut = (text: string) => Buffer.from(boundHeaderBlock(block(text))).toString('latin1');

describe('boundHeaderBlock', () => {
  it('gives the same bytes back when nothing is too long', () => {
    const raw = block(`${'X-A: b\r\n'.repeat(2_000)}Subject: hi\r\n there\r\n\r\n`);
    expect(boundHeaderBlock(raw)).toBe(raw);
  });

  it('cuts a long field, folded or not, in its place, and keeps those around it', () => {
    const folded = Array.from({ length: 200 }, () => ` ${'c'.repeat(70)}`).join('\r\n');
    for (const long of ['c'.repeat(20_000), folded.trimStart()]) {
      const out = cut(`Authentication-Results: a\r\nX-Long: ${long}\r\nSubject: hi\r\n\r\n`);
      expect(out).toMatch(/^Authentication-Results: a\r\nX-Long: c+/);
      expect(out.endsWith('\r\nSubject: hi\r\n\r\n')).toBe(true);
      expect(out.length).toBeLessThan(MAX_FIELD_BYTES + 200);
      expect(parseHeadersOnly(boundHeaderBlock(block(out))).subject).toBe('hi');
    }
  });

  it('keeps thousands of recipients', () => {
    const to = Array.from({ length: 4_000 }, (_, i) => `person${i}@example.org`).join(',\r\n ');
    expect(to.length).toBeLessThan(MAX_LIST_FIELD_BYTES);
    expect(parseHeadersOnly(boundHeaderBlock(block(`To: ${to}\r\nSubject: x\r\n\r\n`))).to).toHaveLength(
      4_000,
    );
  });

  it('leaves out what comes after the total, and works with CR alone', () => {
    expect(cut(`${`X-A: ${'b'.repeat(3_000)}\r\n`.repeat(1_000)}\r\n`).length).toBeLessThan(
      MAX_FIELDS_TOTAL + 5_000,
    );
    expect(cut(`X-A: ${'b'.repeat(9_000)}\rSubject: hi\r\r`)).toContain('\rSubject: hi\r\r');
  });

  it('reads no more than so many lines', () => {
    const out = boundHeaderBlock(Buffer.from(`Subject: x\r\n${'X: y\r\n'.repeat(1_000_000)}\r\n`));
    expect(Buffer.from(out).toString('latin1').startsWith('Subject: x\r\nX: y')).toBe(true);
    expect(out.length).toBeLessThan(400_000);
  });
});
