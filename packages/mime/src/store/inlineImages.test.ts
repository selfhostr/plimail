import { randomBytes as random } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sanitizeEmail } from '../sanitize/index.ts';
import {
  compactHtml,
  expandInlineImages,
  extractInlineImages,
  inlineHashesOf,
  MIN_INLINE_CHARS,
  MISSING_IMAGE,
} from './inlineImages.ts';

/** Random bytes that never start as `//` in base64, which stays in the body. */
const randomBytes = (n: number) => Buffer.concat([Buffer.from([0x89]), random(n - 1)]);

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

  it('takes out only a URI that stands alone, whatever the quotes around it', () => {
    const u = uri(randomBytes(5000));
    const alone = [
      `<img src="${u}">`,
      `<img src='${u}'>`,
      `<td background="${u}">`,
      `<div style="background:url(${u})">`,
      `<div style="background:url(&quot;${u}&quot;)">`,
      `<style>.a{background:url( '${u}' )}</style>`,
      `<img srcset="${u} 1x, ${u} 2x">`,
      `<img srcset="https://x.example/a.png 1x,${u} 2x">`,
      `<img src=" ${u} ">`,
      `<div style='background:url("${u}")'>`,
      `<div style='background:url(&#39;${u}&#39;)'>`,
      `<div style="background:url(https://x.example/a.png), URL( ${u} )">`,
      `<div style="background:url('https://x.example/a.png), url(${u})">`,
    ];
    for (const html of alone) {
      expect(back(html).images, html.slice(0, 40)).toHaveLength(1);
      expect(back(html).stored).not.toContain('base64');
      expect(back(html).again.html).toBe(html);
    }
    // Inside another URL, or followed by what would make it another token (`url(` would hide from the blocker).
    const inside = [
      `<img src="https://x.example/?u=${u}">`,
      `<img src="x${u}">`,
      `<img src="https://x.example/?u=(${u})">`,
      `<img src="https://x.example/ ${u}">`,
      `<img src="https://x.example/?u='${u}'">`,
      `<img srcset="https://x.example/?u=(${u}) 2x, https://x.example/,${u} 3x">`,
      `<td background="https://x.example/?u=url(${u})">`,
      `<div style="background:url('https://x.example/?u=url(${u})')">`,
      `<div style="background:url(&quot;https://x.example/?a&amp;u=url(${u})&quot;)">`,
      `<style>.a{background:url("https://x.example/?u= ${u} ")}</style>`,
      `<style>.a{background:url(https://x.example/${u})}</style>`,
      `<a href="https://x.example/?u= ${u} ">x</a>`,
      `<p> ${u} </p><p title="${u}">x</p>`,
      `<!-- <img src="${u}"> -->`,
      `<style><!-- .a{background:url(${u})} --></style>`,
      `<style>a{b: ${u.replace(/=+$/, '')}url(https://x.example/a.png)}</style>`,
      `<img srcset="${uri(Buffer.concat([Buffer.from([0xff, 0xff]), random(5000)]))} 1x">`,
    ];
    for (const html of inside) expect(back(html).stored, html.slice(0, 40)).toBe(html);
  });

  it('stores a reference its sender wrote as text, and gives it back as written', () => {
    const { html: stored, images } = extractInlineImages(`<img src="${uri(randomBytes(5000))}">`);
    const known = new Map(images.map((i) => [i.hash, i]));
    const [hash] = images.map((i) => i.hash);
    for (const text of [`plimail-inline:${hash}`, `plimail-inline:~${hash}`, `plimail-inline:~~${hash}`]) {
      const kept = compactHtml(`<p>${text}</p>${stored}`);
      expect(inlineHashesOf(kept.html)).toEqual([]);
      expect(expandInlineImages(kept.html, known).html).toBe(`<p>${text}</p>${stored}`);
    }
    // On a body stored already, the references are ours and stay.
    expect(extractInlineImages(stored)).toEqual({ html: stored, images: [] });
  });

  it('no URL of a received mail gets past the sanitizer as a reference', () => {
    const ref = `plimail-inline:${'a'.repeat(64)}`;
    const css = (url: string) => `background-image:${url}`;
    const urls = [
      `url(${ref})`,
      `url('${ref}')`,
      `u\\72l(${ref})`,
      `u\\72l("${ref}")`,
      `url(plimail-inl\\69ne:${'a'.repeat(64)})`,
      `image-set('${ref}' 1x)`,
    ];
    const received = [
      `<img src="${ref}">`,
      `<img src=" ${ref} ">`,
      `<img src="PLIMAIL-inline:${'a'.repeat(64)}">`,
      `<img src="plimail-inline&#58;${'a'.repeat(64)}">`,
      `<img src="https://x.example/a.png" srcset="${ref} 2x">`,
      `<table background="${ref}"><tr><td background="${ref}">x</td></tr></table>`,
      `<a href="${ref}">x</a>`,
      ...urls.map((u) => `<p style="${css(u.replace(/"/g, '&quot;'))}">x</p>`),
      ...urls.map((u) => `<style>.a{${css(u)}}</style>`),
      `<style>@import "${ref}";</style>`,
    ];
    for (const html of received) {
      const clean = sanitizeEmail(html, { onWarning: () => {} });
      expect(clean.toLowerCase(), html).not.toContain('plimail-inline');
      expect(clean, html).not.toContain('a'.repeat(64));
    }
  });

  it('gives a client nothing of a reference whose image is gone', () => {
    const { html } = extractInlineImages(`<img src="${uri(randomBytes(5000))}">`);
    expect(expandInlineImages(html, new Map(), MISSING_IMAGE).html).toBe('<img src="data:,">');
  });

  it('gives the bytes of an image when asked', () => {
    const bytes = randomBytes(5000);
    const [image] = extractInlineImages(`<img src="${uri(bytes)}">`).images;
    expect(image?.uri).toBe(uri(bytes));
    expect(image?.content.equals(bytes)).toBe(true);
  });

  it('stays linear on hostile CSS', () => {
    const image = uri(randomBytes(3000));
    for (const bad of ['url(', 'url("', "url('", 'url(&quot;', 'url(     ', `url(${' '.repeat(50)}"`]) {
      const css = `${bad.repeat(Math.ceil(400_000 / bad.length))}${' '.repeat(100_000)}`;
      const start = process.cpuUsage().user;
      extractInlineImages(`<style>${css}</style><img src="${image}">`);
      expect((process.cpuUsage().user - start) / 1000, bad).toBeLessThan(2000);
    }
  });

  it('takes a very large image out and back', () => {
    const html = `<img src="${uri(Buffer.alloc(30_000_000, 'image'))}">`;
    const { stored, again } = back(html);
    expect(stored.length).toBeLessThan(200);
    expect(again.html === html).toBe(true);
  });
});
