// What the assistant reads of a file (specs/api/ai.md#files), in the real worker: by its bytes and not by its name,
// within bounds, and with a reason whenever it gives nothing.
import pngjs from 'pngjs';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';

import { bombOf, buildZip, docxOf, paragraph, pdfOf } from './fileFixtures.ts';
import { type FileText, fileText } from './fileText.ts';

const MAX = 80_000;
const utf8 = (s: string) => new TextEncoder().encode(s);
const failed = (reason: string) => ({ ok: false, reason });
const textOf = (r: FileText) => (r.ok && r.kind !== 'image' ? r.text : r);

describe('reading a file', () => {
  it('reads a PDF page after page, and counts its pages', async () => {
    const r = await fileText('ann', pdfOf(['Contrat de bail (2027)', 'Loyer : 1200 CHF']), MAX);
    expect(r).toMatchObject({ ok: true, kind: 'pdf', pages: 2, truncated: false });
    expect(textOf(r)).toBe('Contrat de bail (2027)\n\nLoyer : 1200 CHF');
  });

  it('says that a scan has no text, and does not give an empty file', async () => {
    expect(await fileText('ann', pdfOf(['', '']), MAX)).toEqual(failed('no_text'));
    expect(await fileText('ann', new Uint8Array(0), MAX)).toEqual(failed('no_text'));
    expect(await fileText('ann', docxOf('<w:p/>'), MAX)).toEqual(failed('no_text'));
  });

  it('reads a Word document: paragraphs, table cells and entities, not what was struck out', async () => {
    const r = await fileText(
      'ann',
      docxOf(
        `${paragraph('Devis &amp; options')}<w:tbl><w:tr><w:tc>${paragraph('Pose')}</w:tc><w:tc>${paragraph('900 &#8364;')}</w:tc></w:tr></w:tbl><w:p><w:del><w:r><w:delText>secret</w:delText></w:r></w:del></w:p>`,
      ),
      MAX,
    );
    expect(r).toMatchObject({ ok: true, kind: 'docx' });
    expect(textOf(r)).toMatch(/^Devis & options\nPose\s+900 €$/);
  });

  it('reads the sheets of a workbook as rows', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Poste', 'Prix'],
        ['Sol', 1200],
      ]),
      'Budget',
    );
    const file = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
    const r = await fileText('ann', file, MAX);
    expect(r).toMatchObject({ ok: true, kind: 'xlsx', truncated: false });
    expect(textOf(r)).toBe('# Budget\nPoste\tPrix\nSol\t1200');
  });

  it('reads text in UTF-8 or in Latin-1', async () => {
    expect(textOf(await fileText('ann', utf8('# Été\r\nnotes'), MAX))).toBe('# Été\nnotes');
    expect(textOf(await fileText('ann', new Uint8Array([0x63, 0x61, 0x66, 0xe9]), MAX))).toBe('café');
  });

  it('keeps the beginning of a long file, and says so', async () => {
    const r = await fileText('ann', utf8('abcde '.repeat(100)), 50);
    expect(r).toMatchObject({ ok: true, truncated: true });
    expect((textOf(r) as string).length).toBeLessThanOrEqual(50);
  });

  it('scales an image down and writes it again, without what the camera noted', async () => {
    const png = new pngjs.PNG({ width: 2000, height: 1000 });
    png.data.fill(200);
    const r = await fileText('ann', new Uint8Array(pngjs.PNG.sync.write(png)), MAX);
    if (!r.ok || r.kind !== 'image') throw new Error('not an image');
    expect(r.mime).toBe('image/jpeg');
    expect([...r.bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(Buffer.from(r.bytes).includes('Exif')).toBe(false);
  });

  it('goes by the bytes: a program, an unknown archive or an old .doc is refused whatever its name', async () => {
    expect(await fileText('ann', new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0]), MAX)).toEqual(
      failed('unsupported'),
    );
    expect(await fileText('ann', buildZip([{ name: 'a.txt', content: utf8('x') }]), MAX)).toEqual(
      failed('unsupported'),
    );
    const ole = new Uint8Array(600);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(await fileText('ann', ole, MAX)).toEqual(failed('unsupported'));
    ole.set(Buffer.from('EncryptedPackage', 'utf16le'), 100);
    expect(await fileText('ann', ole, MAX)).toEqual(failed('protected'));
  });

  it('stops an archive that unfolds without end, whatever size it claims', async () => {
    const bomb = bombOf('word/document.xml', 80 * 1024 * 1024);
    expect(bomb.length).toBeLessThan(200_000);
    expect(await fileText('ann', bomb, MAX)).toEqual(failed('too_large'));
  });

  it('refuses an archive with two entries of one name', async () => {
    const zip = buildZip([
      { name: 'word/document.xml', content: utf8('<w:p><w:t>seen</w:t></w:p>') },
      { name: 'word/documentX.xm', content: utf8('<w:p><w:t>hidden</w:t></w:p>') },
    ]);
    // Same length: renamed in place, in both headers.
    const twice = Buffer.from(zip).toString('latin1').replaceAll('word/documentX.xm', 'word/document.xml');
    expect(await fileText('ann', new Uint8Array(Buffer.from(twice, 'latin1')), MAX)).toEqual(
      failed('broken'),
    );
  });

  it('ends a file that takes too long, and one that is damaged', async () => {
    expect(await fileText('ann', pdfOf(['x']), MAX, 1)).toEqual(failed('too_large'));
    expect(await fileText('ann', utf8('%PDF-1.7\nnothing'), MAX)).toEqual(failed('broken'));
    expect(await fileText('ann', new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), MAX)).toEqual(failed('broken'));
  });

  it('reads one file of a person at a time, and lets another one through', async () => {
    const order: string[] = [];
    const read = (owner: string, name: string) =>
      fileText(owner, utf8(name), MAX).then((r) => void order.push(r.ok ? name : `${name}: ${r.reason}`));
    // Seven at once: one is read, five wait, and the last is told to come back.
    const mine = Array.from({ length: 7 }, (_, i) => read('ann', `ann${i}`));
    const theirs = read('bob', 'bob0');
    await Promise.all([...mine, theirs]);
    expect(order[0]).toBe('ann6: busy');
    expect(order.filter((x) => x.includes('busy'))).toHaveLength(1);
    // Bob did not wait for the queue of Ann.
    expect(order.indexOf('bob0')).toBeLessThan(4);
  });
});
