import { randomBytes as random } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sanitizeEmail } from '../sanitize/index.ts';
import {
  checkInlineSize,
  compactHtml,
  expandInlineImages,
  fillInlineImages,
  holdInlineImages,
  INLINE_MARKER,
  InlineImagesTooLarge,
  inlineHashesOf,
  isCompactBody,
  MAX_INLINE_CHARS,
  MIN_INLINE_CHARS,
  MISSING_IMAGE,
  withoutInlineMarker,
} from './inlineImages.ts';

/** Random bytes that never start as `//` in base64, which stays in the body. */
const randomBytes = (n: number) => Buffer.concat([Buffer.from([0x89]), random(n - 1)]);

const uri = (bytes: Buffer, type = 'image/png') => `data:${type};base64,${bytes.toString('base64')}`;
const back = (html: string) => {
  const { html: stored, images } = compactHtml(html);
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
    const { html } = compactHtml(`<img src="${uri(randomBytes(5000))}">`);
    expect(expandInlineImages(html, new Map())).toEqual({
      html: html.slice(INLINE_MARKER.length),
      missing: inlineHashesOf(html),
    });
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
    const image = `<img src="${uri(randomBytes(5000))}">`;
    const { images } = compactHtml(image);
    const known = new Map(images.map((i) => [i.hash, i]));
    const hash = images[0]?.hash;
    for (const text of [`plimail-inline:${hash}`, `plimail-inline:~${hash}`, `plimail-inline:~~${hash}`]) {
      // With an image to take out, the body gets the marker and its text is escaped; else it stays as it is.
      const kept = compactHtml(`<p>${text}</p>${image}`);
      expect(isCompactBody(kept.html)).toBe(true);
      expect(inlineHashesOf(kept.html)).toEqual([hash]);
      expect(expandInlineImages(kept.html, known)).toEqual({ html: `<p>${text}</p>${image}`, missing: [] });
      expect(withoutInlineMarker(kept.html)).toBe(`<p>${text}</p><img src="plimail-inline:${hash}">`);
      const plain = `<p>${text}</p>`;
      expect(compactHtml(plain)).toEqual({ html: plain, images: [] });
      expect(inlineHashesOf(plain)).toEqual([]);
      expect(expandInlineImages(plain, known, MISSING_IMAGE)).toEqual({ html: plain, missing: [] });
      expect(withoutInlineMarker(plain)).toBe(plain);
    }
  });

  it('gives any body back, one that starts with the marker included', () => {
    const image = `<img src="${uri(randomBytes(5000))}">`;
    const hash = compactHtml(image).images[0]?.hash;
    const starts = ['', INLINE_MARKER, INLINE_MARKER.repeat(2), ` ${INLINE_MARKER}`, INLINE_MARKER.slice(1)];
    const texts = ['', `plimail-inline:${hash}`, `plimail-inline:~${hash}`, `&#112;limail-inline:${hash}`];
    for (const start of starts)
      for (const text of texts)
        for (const end of ['', image, INLINE_MARKER]) {
          const whole = `${start}<p>${text}</p>${end}`;
          const { html, images } = compactHtml(whole);
          const known = new Map(compactHtml(image).images.map((i) => [i.hash, i]));
          expect(expandInlineImages(html, known), whole.slice(0, 120)).toEqual({ html: whole, missing: [] });
          expect(inlineHashesOf(html)).toEqual(images.map((i) => i.hash));
          if (images.length === 0 && !start.startsWith(INLINE_MARKER)) expect(html).toBe(whole);
        }
  });

  it('keeps the images in a body that hides a reference behind an entity or an escape', () => {
    const image = `<img src="${uri(randomBytes(5000))}">`;
    const h = 'a'.repeat(64);
    for (const hidden of [
      `plimail-inline&#58;${h}`,
      `plimail-inline&colon;${h}`,
      `plimail-inline:&#126;${h}`,
      `plimail-inl\\69ne:${h}`,
      `plimail-inline\\3a ${h}`,
      `plimail-inline:\\000061${h.slice(1)}`,
    ]) {
      const html = `<p style="--a:${hidden}">x</p>${image}`;
      expect(compactHtml(html), hidden).toEqual({ html, images: [] });
    }
  });

  it('no received mail gets past the sanitizer with the marker', () => {
    const image = `<img src="${uri(randomBytes(5000))}">`;
    const inner = 'plimail-inline:1';
    const forged = [
      `<!--${inner}-->`,
      `<!--${inner}--!>`,
      `<!-- --><!--${inner}-->`,
      `<!--><!--${inner}-->`,
      `<!---><!--${inner}-->`,
      `<!--${inner}-->`.repeat(2),
      `<!--<!--${inner}-->-->`,
      `<!-<!---->-${inner}-->`,
      `<!<!---->--${inner}-->`,
      `<<!---->!--${inner}-->`,
      `<!--\0${inner}-->`,
      `<\0!--${inner}-->`,
      `<!DOCTYPE html><!--${inner}-->`,
      `<html><!--${inner}--><body>`,
      `<style><!--${inner}--></style>`,
      `<style></style><!--${inner}-->`,
      `<title><!--${inner}--></title>`,
      `<textarea><!--${inner}--></textarea>`,
      `<noscript><!--${inner}--></noscript>`,
      `<xmp><!--${inner}--></xmp>`,
      `<svg><![CDATA[<!--${inner}-->]]></svg>`,
      `<![CDATA[<!--${inner}-->]]>`,
      `<script><!--${inner}--></script>`,
      `&lt;!--${inner}--&gt;`,
      `<?xml <!--${inner}-->?>`,
    ];
    for (const start of forged)
      for (const html of [start, start + image, `\uFEFF${start}`, ` \n${start}`]) {
        const clean = sanitizeEmail(html, { onWarning: () => {} });
        expect(clean, start).not.toContain(INLINE_MARKER);
        expect(clean.trimStart().startsWith('<!'), start).toBe(false);
      }
  });

  it('fills in, after the passes, only the references it held, where a URL can stand', () => {
    const u = uri(randomBytes(5000));
    const whole = `<p>plimail-inline:${'a'.repeat(64)}</p><img src="${u}" srcset="${u} 1x,${u} 2x"><i style="background:url(&quot;${u}&quot;),url( ${u} )"></i><i style='background:url(&#39;${u}&#39;)'></i>`;
    const { html, images } = compactHtml(whole);
    const known = new Map(images.map((i) => [i.hash, i]));
    const hash = images[0]?.hash as string;
    const body = holdInlineImages(html);
    expect(body.html).not.toContain(INLINE_MARKER);
    expect(fillInlineImages(body.html, body.held, known, MISSING_IMAGE)).toBe(whole);
    expect(fillInlineImages(body.html, body.held, new Map(), MISSING_IMAGE)).toBe(
      whole.replaceAll(u, MISSING_IMAGE),
    );
    // Another name each time, and the stored one is not it.
    expect(holdInlineImages(html).held).not.toBe(body.held);
    const written = `<style>a{b:url(plimail-inline:${hash}) url(${holdInlineImages(html).held}${hash})}</style>`;
    expect(fillInlineImages(written, body.held, known, MISSING_IMAGE)).toBe(written);
    // Text a deletion brought next to it.
    const ref = body.held + hash;
    for (const [before, after] of [
      ['*', ')'],
      ['/', '"'],
      ['&quo;', '"'],
      ['', '"'],
      ['(', '*'],
      ['"', '/'],
      ['(', 'a'],
    ])
      expect(fillInlineImages(`x${before}${ref}${after}`, body.held, known, MISSING_IMAGE)).toBe(
        `x${before}data:,${after}`,
      );
    const big = new Map([[hash, { uri: 'x'.repeat(MAX_INLINE_CHARS / 2) }]]);
    expect(() => fillInlineImages(`"${ref}" "${ref}" "${ref}"`, body.held, big, '')).toThrow(
      InlineImagesTooLarge,
    );
    // A body without the marker holds nothing of ours.
    expect(holdInlineImages(written).html).toBe(written);
  });

  it('refuses to put back more than a body can have held', () => {
    const { html, images } = compactHtml(`<img src="${uri(randomBytes(3_000_000))}">`);
    const known = new Map(images.map((i) => [i.hash, i]));
    const again = html.slice(INLINE_MARKER.length);
    expect(expandInlineImages(html + again.repeat(15), known).missing).toEqual([]);
    expect(() => expandInlineImages(html + again.repeat(16), known)).toThrow(InlineImagesTooLarge);
    expect(() => checkInlineSize(html, () => MAX_INLINE_CHARS + 1)).toThrow(InlineImagesTooLarge);
    // Not a body with the marker: nothing is put back in it.
    expect(expandInlineImages(again.repeat(17), known).html).toBe(again.repeat(17));
    // A larger body keeps its images, and is always readable.
    const large = `<img src="${uri(randomBytes(5000))}">${'x'.repeat(MAX_INLINE_CHARS)}`;
    expect(compactHtml(large).html === large).toBe(true);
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
    const { html } = compactHtml(`<img src="${uri(randomBytes(5000))}">`);
    expect(expandInlineImages(html, new Map(), MISSING_IMAGE).html).toBe('<img src="data:,">');
  });

  it('gives the bytes of an image when asked', () => {
    const bytes = randomBytes(5000);
    const [image] = compactHtml(`<img src="${uri(bytes)}">`).images;
    expect(image?.uri).toBe(uri(bytes));
    expect(image?.content.equals(bytes)).toBe(true);
  });

  it('stays linear on hostile CSS', () => {
    const image = uri(randomBytes(3000));
    for (const bad of ['url(', 'url("', "url('", 'url(&quot;', 'url(     ', `url(${' '.repeat(50)}"`]) {
      const css = `${bad.repeat(Math.ceil(400_000 / bad.length))}${' '.repeat(100_000)}`;
      const start = process.cpuUsage().user;
      compactHtml(`<style>${css}</style><img src="${image}">`);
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
