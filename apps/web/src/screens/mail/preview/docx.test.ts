import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { docxHead, MAX_ELEMENTS } from './docx.ts';
import { docxHtml, loadPreview } from './load.ts';
import { firstPageThumbnail, textLines } from './thumbnail.ts';
import { listZip, MAX_UNZIPPED, readZipEntry, unfoldZip } from './zip.ts';
import { makeZip } from './zipFixture.ts';

// The build browsers get: the one of Node takes a Buffer or a path, not an ArrayBuffer.
vi.mock('mammoth', async () => {
  const browser = 'mammoth/mammoth.browser.js';
  const { default: mammoth } = await import(/* @vite-ignore */ browser);
  return { ...mammoth, default: mammoth };
});

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const files = (body: string): Record<string, string> => ({
  '[Content_Types].xml':
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
  '_rels/.rels':
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  'word/document.xml': `<?xml version="1.0"?><w:document ${NS}><w:body>${body}</w:body></w:document>`,
});
const docx = (body: string) => makeZip(files(body), { deflate: deflateRawSync });
const p = (text: string) => `<w:p><w:pPr><w:pStyle w:val="a"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const labels = {} as Parameters<typeof loadPreview>[2];

describe('a Word document', () => {
  const body =
    p('Contrat &amp; annexe') +
    '<w:p/>' +
    '<w:p><w:r><w:t xml:space="preserve">Entre </w:t></w:r><w:r><w:t>nous</w:t><w:tab/><w:t>et</w:t><w:br/><w:t>vous</w:t></w:r></w:p>' +
    '<w:p><w:del><w:r><w:delText>supprimé</w:delText></w:r></w:del></w:p>' +
    p('Fin');

  it('shows on its tile the lines mammoth reads', async () => {
    const zip = docx(body);
    const mammoth = await import('mammoth');
    const { value } = await mammoth.extractRawText({ arrayBuffer: zip.slice().buffer as ArrayBuffer });
    const lines = textLines(await docxHead(zip));
    expect(lines).toEqual(['Contrat & annexe', 'Entre nous et', 'vous', 'Fin']);
    // mammoth's raw text has no line breaks inside a paragraph.
    expect(lines.join(' ').replace(/\s+/g, '')).toBe(value.replace(/\s+/g, ''));
    expect(await firstPageThumbnail('docx', zip.slice().buffer as ArrayBuffer, 176)).toEqual({
      kind: 'text',
      lines,
    });
  });

  it('is converted for the preview', async () => {
    expect(await docxHtml(docx(body))).toContain('Contrat &amp; annexe');
  });

  it('a small file with millions of elements: the tile stays quick, the preview is refused', async () => {
    const zip = docx(p('Bonjour') + '<w:p/>'.repeat(4_000_000));
    expect(zip.length).toBeLessThan(100_000);
    const started = performance.now();
    expect(await firstPageThumbnail('docx', zip.slice().buffer as ArrayBuffer, 176)).toEqual({
      kind: 'text',
      lines: ['Bonjour'],
    });
    await expect(loadPreview('docx', zip, labels)).rejects.toThrow('too large');
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('counts the elements whatever the size', async () => {
    await expect(docxHtml(docx('<w:p/>'.repeat(MAX_ELEMENTS)))).rejects.toThrow('too large');
  });

  it('reads the tile of unclosed tags in one pass', async () => {
    const started = performance.now();
    for (const tag of ['<w:p ', '<w:t>', '<w:p>', '<mc:Choice>']) await docxHead(docx(tag.repeat(200_000)));
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

describe('unfoldZip', () => {
  it('gives the same files, stored', async () => {
    const content = { 'a.txt': 'alpha', 'dir/é.xml': '<x/>', empty: '' };
    const out = await unfoldZip(makeZip(content, { deflate: deflateRawSync }));
    const entries = listZip(out);
    expect(entries.map((e) => [e.name, e.method])).toEqual(Object.keys(content).map((n) => [n, 0]));
    for (const e of entries)
      expect(new TextDecoder().decode(await readZipEntry(out, e, 100))).toBe(
        content[e.name as keyof typeof content],
      );
  });

  it('stops at the total, whatever the headers claim', async () => {
    const zip = makeZip({ a: 'x'.repeat(600), b: 'x'.repeat(600) }, { deflate: deflateRawSync });
    expect((await unfoldZip(zip, 1200)).length).toBeGreaterThan(1200);
    await expect(unfoldZip(zip, 1199)).rejects.toThrow('too large');
    // Sizes of 1 byte in the directory: what counts is what comes out.
    const v = new DataView(zip.buffer);
    for (let i = 0; i + 46 < zip.length; i++)
      if (v.getUint32(i, true) === 0x02014b50) v.setUint32(i + 24, 1, true);
    await expect(unfoldZip(zip, 1199)).rejects.toThrow('too large');
    expect(MAX_UNZIPPED).toBeGreaterThan(25 * 1024 * 1024);
  });
});
