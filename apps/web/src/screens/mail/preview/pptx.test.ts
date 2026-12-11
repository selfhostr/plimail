import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { pptxSlides, slideParagraphs, unescapeXml } from './pptx.ts';
import { listZip, readZipEntry } from './zip.ts';
import { makeZip } from './zipFixture.ts';

const slide = (...paragraphs: string[]) =>
  `<?xml version="1.0"?><p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree>${paragraphs
    .map(
      (p) =>
        `<p:sp><p:txBody><a:p><a:pPr algn="l"/><a:r><a:rPr lang="fr"/><a:t>${p}</a:t></a:r></a:p></p:txBody></p:sp>`,
    )
    .join('')}</p:spTree></p:cSld></p:sld>`;

const deck = (opts: { reversed?: boolean } = {}) => ({
  'ppt/presentation.xml': `<p:presentation xmlns:r="r"><p:sldIdLst>${
    opts.reversed
      ? '<p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/>'
      : '<p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/>'
  }</p:sldIdLst></p:presentation>`,
  'ppt/_rels/presentation.xml.rels':
    '<Relationships><Relationship Id="rId1" Type="t" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="t" Target="slides/slide2.xml"/></Relationships>',
  'ppt/slides/slide1.xml': slide('Bienvenue', 'Point &amp; contrepoint'),
  'ppt/slides/slide2.xml': slide('Budget', '12 &lt; 15'),
});

describe('slideParagraphs', () => {
  it('joins the runs of a paragraph, breaks on <a:br>, decodes entities', () => {
    const xml =
      '<a:p><a:r><a:t>Caf</a:t></a:r><a:r><a:t xml:space="preserve">é &amp; thé</a:t></a:r></a:p><a:p><a:r><a:t>a</a:t></a:r><a:br/><a:r><a:t>b</a:t></a:r></a:p><a:p/><a:p><a:pPr/></a:p>';
    expect(slideParagraphs(xml)).toEqual(['Café & thé', 'a\nb']);
  });

  it('decodes numeric entities and leaves unknown ones', () => {
    expect(unescapeXml('&#65;&#x42;&nope;&lt;')).toBe('AB&nope;<');
  });
});

describe('pptxSlides', () => {
  it('reads deflated and stored decks, in the order of presentation.xml', async () => {
    for (const zip of [makeZip(deck(), { deflate: deflateRawSync }), makeZip(deck())]) {
      expect(await pptxSlides(zip)).toEqual([
        ['Bienvenue', 'Point & contrepoint'],
        ['Budget', '12 < 15'],
      ]);
    }
    expect((await pptxSlides(makeZip(deck({ reversed: true }), { deflate: deflateRawSync })))[0]).toEqual([
      'Budget',
      '12 < 15',
    ]);
  });

  it('falls back to the file names when the relationships are missing', async () => {
    const files: Record<string, string> = deck();
    delete files['ppt/presentation.xml'];
    expect(await pptxSlides(makeZip(files))).toHaveLength(2);
  });

  it('rejects what is not a deck', async () => {
    await expect(pptxSlides(new TextEncoder().encode('not a zip at all, just text'))).rejects.toThrow();
    await expect(pptxSlides(makeZip({ 'readme.txt': 'x' }))).rejects.toThrow('no slides');
  });

  it('stops a bomb at the cap', async () => {
    const zip = makeZip({ 'a.xml': 'x'.repeat(100_000) }, { deflate: deflateRawSync });
    const [entry] = listZip(zip);
    await expect(readZipEntry(zip, entry as NonNullable<typeof entry>, 1000)).rejects.toThrow('too large');
    expect((await readZipEntry(zip, entry as NonNullable<typeof entry>, 200_000)).length).toBe(100_000);
  });
});
