import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { expandInlineImages, extractInlineImages, inlineHashesOf, MIN_INLINE_CHARS } from './inlineImages.ts';

const uri = (bytes: Buffer, type = 'image/png') => `data:${type};base64,${bytes.toString('base64')}`;
const back = (html: string) => {
  const { html: stored, images } = extractInlineImages(html);
  return { stored, images, again: expandInlineImages(stored, new Map(images.map((i) => [i.hash, i]))) };
};

describe('inline images', () => {
  it('keeps a repeated image once and gives the same body back', () => {
    const [a, b] = [randomBytes(5000), randomBytes(5001)];
    const html = `<p>x</p><img src="${uri(a)}"><div style="background:url(${uri(b)})"></div><img src='${uri(a)}'>`;
    const { stored, images, again } = back(html);
    expect(images).toHaveLength(2);
    expect(stored.length).toBeLessThan(400);
    expect(inlineHashesOf(stored)).toHaveLength(2);
    expect(again).toEqual({ html, missing: [] });
  });

  it('keeps the same bytes under two types apart', () => {
    const a = randomBytes(5000);
    const html = `<img src="${uri(a)}"><img src="${uri(a, 'image/jpeg')}">`;
    expect(back(html).images).toHaveLength(2);
    expect(back(html).again.html).toBe(html);
  });

  it('leaves small images and base64 that would not come back the same', () => {
    const small = `<img src="${uri(randomBytes(MIN_INLINE_CHARS / 2))}">`;
    expect(back(small).stored).toBe(small);
    const full = randomBytes(5000).toString('base64');
    for (const odd of [full.replace(/=+$/, ''), `${full.slice(0, 3000)}\n${full.slice(3000)}`]) {
      const html = `<img src="data:image/png;base64,${odd}">`;
      expect(back(html).again.html).toBe(html);
    }
  });

  it('says which image is missing and leaves its reference', () => {
    const { html } = extractInlineImages(`<img src="${uri(randomBytes(5000))}">`);
    expect(expandInlineImages(html, new Map())).toEqual({ html, missing: inlineHashesOf(html) });
  });
});
