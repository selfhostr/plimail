// Local URLs (./localUrls.ts): a relative reference would load from Plimail itself, e.g. this
// message's image proxy (`image?u=…`) with images blocked, so it never survives.
import { describe, expect, it } from 'vitest';
import { splitDarkScheme } from './darkScheme.ts';
import { sanitizeEmail } from './email.ts';
import { dropLocalCssUrls, dropLocalImageRefs, keptUrl } from './localUrls.ts';
import { blockRemoteImages, remoteImageRefs } from './remoteImages.ts';

const PROXY = 'image?u=https%3A%2F%2Fevil.example%2Fx.jpg%3Fr%3Dvictim';
const clean = (html: string) => sanitizeEmail(html, { onWarning: () => {} });

describe('sanitizeEmail drops local image and CSS URLs', () => {
  it('in <img src>, keeping the image tag', () => {
    const out = clean(`<p><img src="https://evil.example/x.jpg?r=victim"><img src="${PROXY}" alt="a"></p>`);
    expect(out).not.toContain('image?u=');
    expect(out).toContain('<img alt="a"');
    // With images blocked nothing is left that loads: the only reference is the remote one.
    expect(blockRemoteImages(out)).not.toMatch(/evil\.example|image\?u=/);
  });

  it('in srcset, background and every spelling of a relative path', () => {
    for (const ref of [
      PROXY,
      '/api/mail/messages/x/attachments/2',
      '../x',
      '/\\evil.example/x',
      '#x',
      'x.png',
    ]) {
      const out = clean(
        `<table background="${ref}"><tr><td><img src="https://a.example/i.png" srcset="${ref} 2x"></td></tr></table>`,
      );
      expect(out, ref).not.toContain(ref.replace(/&/g, '&amp;'));
      expect(out).not.toContain('srcset');
      expect(out).not.toContain('background=');
    }
  });

  it('in inline styles', () => {
    const out = clean(`<span style="color:red;background:url(${PROXY})">x</span>`);
    expect(out).not.toContain('image?u=');
    expect(out).toContain('color:red');
  });

  it('in <style> text, @import and image-set() included', () => {
    const out = clean(
      `<style>p{background:url('${PROXY}')} @import "a.css"; div{background-image:image-set("${PROXY}" 1x)}</style><p>x</p>`,
    );
    expect(out).not.toContain('image?u=');
    expect(out).not.toContain('a.css');
  });

  it('in the dark-scheme CSS', () => {
    const stored = clean(
      `<style>@media (prefers-color-scheme: dark){p{background:url(${PROXY})}}</style><p>x</p>`,
    );
    const { darkCss } = splitDarkScheme(stored);
    expect(darkCss).toContain('background:url()');
    expect(darkCss).not.toContain('image?u=');
  });

  it('drops CSS that loads a local URL only once its escapes are decoded', () => {
    const out = clean(
      `<span style="background:\\75rl(${PROXY})">x</span><style>p{background:u\\72l(${PROXY})}</style>`,
    );
    expect(out).not.toContain('image?u=');
    expect(out).toContain('<span>x</span>');
  });

  it('writes a protocol-relative image as https and keeps cid:, data: and absolute ones', () => {
    const out = clean(
      '<img src="//cdn.example/a.png"><img src="cid:logo"><img src="data:image/png;base64,AAAA"><span style="background:url(//cdn.example/b.png)">x</span>',
    );
    expect(out).toContain('src="https://cdn.example/a.png"');
    expect(out).toContain('src="cid:logo"');
    expect(out).toContain('src="data:image/png;base64,AAAA"');
    expect(out).toContain('url(https://cdn.example/b.png)');
  });

  it("keeps the composer's signature image path in a draft", () => {
    const path = '/api/signature-images/0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(clean(`<img src="${path}">`)).toContain(`src="${path}"`);
    expect(clean(`<img src="${path}/../../mail/messages/x/image">`)).not.toContain('src=');
  });
});

describe('dropLocalImageRefs (bodies stored before)', () => {
  it('removes local references everywhere, the dark-scheme style included', () => {
    const stored = `<p><img src="${PROXY}" srcset="${PROXY} 2x" style="background:url(${PROXY})"><img src="https://a.example/i.png"></p><style>p{background:url(${PROXY})}</style><style data-mf-dark-scheme media="not all">@media (min-width: 0px){p{background:url("${PROXY}")}}</style>`;
    const out = dropLocalImageRefs(stored);
    expect(out).not.toContain('image?u=');
    expect(out).toContain('<img src="https://a.example/i.png">');
    expect(splitDarkScheme(out).darkCss).toContain('url()');
  });

  it('leaves protocol-relative references for blocking and proxying, and a clean body as is', () => {
    const stored = '<p><img src="//cdn.example/a.png"><span style="background:url(cid:x)">y</span></p>';
    expect(dropLocalImageRefs(stored)).toBe(stored);
    expect([...remoteImageRefs(stored).values()]).toEqual(['https://cdn.example/a.png']);
  });
});

describe('keptUrl and dropLocalCssUrls', () => {
  it('fails closed on spellings it does not recognize', () => {
    expect(keptUrl('https://a.example/x', 'store')).toBe('https://a.example/x');
    expect(keptUrl('HTTP://a.example/x', 'serve')).toBe('HTTP://a.example/x');
    expect(keptUrl('', 'store')).toBe('');
    for (const v of [
      'image?u=x',
      'https:image',
      'https:\\\\a.example',
      '\u0001//a.example',
      'h\ttps://a',
      'javascript:x',
    ]) {
      expect(keptUrl(v, 'store'), JSON.stringify(v)).toBeNull();
    }
  });

  it('drops a url( or @import left open at the end of the text', () => {
    for (const css of [
      `.x{background:url(${PROXY}`,
      `.x{background:url( ${PROXY}  `,
      `.x{background:url("${PROXY}`,
      `.x{background:url('${PROXY}`,
      '.x{background:url(attachments/2',
      `@import url(${PROXY}`,
      `@import "${PROXY}`,
      `.x{background:url(\\69mage?u=x`,
    ]) {
      for (const pass of ['store', 'serve'] as const) {
        const out = dropLocalCssUrls(css, pass);
        expect(out, css).not.toMatch(/image\?u=|attachments|69mage/);
      }
    }
    const out = clean(`<style>.x{background:url(${PROXY}</style><p class="x">x</p>`);
    expect(out).not.toContain('image?u=');
    expect(clean(`<p style="background:url(${PROXY}">x</p>`)).not.toContain('image?u=');
    expect(dropLocalImageRefs(`<style>.x{background:url(${PROXY}</style>`)).not.toContain('image?u=');
  });

  it('keeps a remote url( left open, and reads many blanks in linear time', () => {
    expect(dropLocalCssUrls('.x{background:url(https://a.example/x.png', 'serve')).toBe(
      '.x{background:url(https://a.example/x.png',
    );
    const css = `.x{background:url(${' '.repeat(100_000)}x;@import${' '.repeat(100_000)}x`;
    const t = performance.now();
    dropLocalCssUrls(css, 'store');
    expect(performance.now() - t).toBeLessThan(100);
  });

  it('leaves CSS without URLs untouched', () => {
    const css = 'p{color:#111;font-family:"Segoe UI",sans-serif;content:"\\201C"}';
    expect(dropLocalCssUrls(css, 'store')).toBe(css);
  });
});
