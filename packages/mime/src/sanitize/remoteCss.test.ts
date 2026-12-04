// Remote URLs of <style> text: parked at store time (inert), then blocked or proxied at serve time
// like remote <img>, so a newsletter's background images are counted for the banner and shown once
// images are allowed, and nothing loads from the sender before that.
import { describe, expect, it } from 'vitest';
import { parkRemoteUrl } from './css.ts';
import {
  blockRemoteImages,
  dropLocalImageRefs,
  hasRemoteImages,
  proxyRemoteImages,
  remoteImageRefs,
  sanitizeEmail,
  splitDarkScheme,
} from './index.ts';

const store = (html: string) => sanitizeEmail(html, { onWarning: () => {} });
const proxy = (html: string) => proxyRemoteImages(html, (raw) => `/proxy?u=${encodeURIComponent(raw)}`);
// What a stored or served body shows to anyone reading it as text, parked values set aside.
const PARKED_VALUE = /data:,plimail-remote,[A-Za-z0-9%._~-]*/g;
const plain = (html: string) => html.replace(PARKED_VALUE, '').replace(/\/proxy\?u=[^)"'\s]*/g, '');

describe('<style> remote URLs at store time', () => {
  it('parks them inert instead of emptying them, so serve time can block or show them', () => {
    const stored = store(
      '<style>.hero{background:url(https://cdn.example/hero.jpg) no-repeat}.b{background-image:url( "http://cdn.example/b.png" )}.c{background:url(//cdn.example/c.png)}</style><div class="hero">x</div>',
    );
    expect(stored).not.toMatch(/url\(\s*["']?\s*(?:https?:)?\/\//i);
    expect(plain(stored)).not.toContain('cdn.example');
    expect(stored).toContain(`url(${parkRemoteUrl('https://cdn.example/hero.jpg')}) no-repeat`);
    expect(stored).toContain(`url("${parkRemoteUrl('https://cdn.example/b.png')}" )`);
    expect(stored).toContain(`url(${parkRemoteUrl('//cdn.example/c.png')})`);

    expect(hasRemoteImages(stored)).toBe(true);
    const blocked = blockRemoteImages(stored);
    expect(blocked).not.toContain('plimail-remote');
    expect(blocked).toContain('.hero{background:url(data:,) no-repeat}');

    expect([...remoteImageRefs(stored).values()].sort()).toEqual([
      'https://cdn.example/b.png',
      'https://cdn.example/c.png',
      'https://cdn.example/hero.jpg',
    ]);
    const shown = proxy(stored);
    expect(shown).not.toContain('plimail-remote,http');
    expect(shown).toContain(
      `.hero{background:url(/proxy?u=${encodeURIComponent(parkRemoteUrl('https://cdn.example/hero.jpg'))}) no-repeat}`,
    );
    // The reference in the proxy URL is one the proxy knows, and loads the URL as written.
    expect(remoteImageRefs(stored).get(parkRemoteUrl('https://cdn.example/hero.jpg'))).toBe(
      'https://cdn.example/hero.jpg',
    );
  });

  it('parks image-set(), @font-face, cursor and dark-scheme URLs too, and drops remote @import', () => {
    const stored = store(
      `<style>@import url(https://cdn.example/a.css);@import "${parkRemoteUrl('https://cdn.example/b.css')}";` +
        `@font-face{font-family:x;src:url(https://fonts.example/x.woff2) format("woff2")}` +
        `.a{background-image:image-set("https://cdn.example/a1.png" 1x, url(https://cdn.example/a2.png) 2x)}` +
        `.b{cursor:url(https://cdn.example/c.cur),auto}` +
        `@media (prefers-color-scheme: dark){.d{background:url('https://cdn.example/dark.png')}}</style><p>x</p>`,
    );
    expect(stored).not.toContain('@import');
    expect(plain(stored)).not.toMatch(/example/);
    const { darkCss } = splitDarkScheme(stored);
    expect(darkCss).toContain(`url('${parkRemoteUrl('https://cdn.example/dark.png')}')`);

    const refs = [...remoteImageRefs(stored).values()].sort();
    expect(refs).toEqual([
      'https://cdn.example/a1.png',
      'https://cdn.example/a2.png',
      'https://cdn.example/c.cur',
      'https://cdn.example/dark.png',
      'https://fonts.example/x.woff2',
    ]);
    const blocked = blockRemoteImages(stored);
    expect(blocked).not.toContain('plimail-remote');
    expect(splitDarkScheme(blocked).darkCss).toContain('url(data:,)');
    const shown = proxy(stored);
    expect(plain(shown)).not.toMatch(/example|plimail-remote/);
  });

  it('keeps a body without remote CSS byte for byte, and leaves data:, cid: and relative ones alone', () => {
    const css = '.a{color:red}.b{background:url(cid:x)}.c{background:url(data:image/png;base64,AA)}';
    const stored = store(`<style>${css}</style><p>x</p>`);
    expect(stored).toBe(`<style>${css}</style><p>x</p>`);
    expect(hasRemoteImages(stored)).toBe(false);
  });

  it('a parked value a sender writes himself is only the remote URL it holds: blocked, or proxied', () => {
    const forged = parkRemoteUrl('https://evil.example/p.png');
    for (const html of [
      `<style>p{background:url(${forged})}</style><p>x</p>`,
      `<p style="background:url(${forged})">x</p>`,
    ]) {
      const stored = store(html);
      expect(hasRemoteImages(stored), html).toBe(true);
      expect(blockRemoteImages(stored), html).not.toContain('plimail-remote');
      expect(plain(proxy(stored)), html).not.toContain('evil');
    }
    // One holding anything but an absolute http(s) URL is an inert data: URL, never a reference.
    for (const content of [
      'javascript%3Aalert(1)',
      'relative%2Fx.png',
      '%E0%A4%A',
      'image%3Fu%3Dhttps%3A%2F%2Fx',
    ]) {
      const inert = `<style>p{background:url(data:,plimail-remote,${content})}</style><p>x</p>`;
      expect(remoteImageRefs(store(inert)).size, content).toBe(0);
      expect(hasRemoteImages(store(inert)), content).toBe(false);
    }
  });
});

describe('<style> remote URLs hidden behind CSS escapes', () => {
  // Every one of these loads https://evil.example/… in a browser that reads the CSS as written.
  const VECTORS = [
    'p{background:\\75 rl(https://evil.example/a.png)}',
    'p{background:\\75rl(https://evil.example/a.png)}',
    'p{background:u\\72l(https://evil.example/a.png)}',
    'p{background:U\\52L(https://evil.example/a.png)}',
    'p{background:url(\\68ttps://evil.example/a.png)}',
    'p{background:url("https\\3a//evil.example/a.png")}',
    'p{background:url(https:\\/\\/evil.example/a.png)}',
    'p{background:url(https:\\\\evil.example\\a.png)}',
    'p{background:url(/**/https://evil.example/a.png)}',
    'p{background:url(\nhttps://evil.example/a.png\n)}',
    'p{background-image:image-set("\\68ttps://evil.example/a.png" 1x)}',
    'p{background-image:-webkit-image-set("https:/\\2f evil.example/a.png" 1x)}',
    'p{cursor:\\75rl(https://evil.example/c.cur),auto}',
    '@font-face{font-family:x;src:\\75rl(https://evil.example/f.woff2)}',
    '@\\69mport "https://evil.example/a.css";',
    '@import/**/"https://evil.example/a.css";',
    '@import url(\\68ttps://evil.example/a.css);',
    'p{background:url(https://evil.example/a.png',
    'p{background:\\75rl(https://evil.example/a.png',
  ];

  it.each(VECTORS)('loads nothing remote, stored or served: %s', (css) => {
    for (const html of [
      `<style>${css}</style><p>x</p>`,
      `<p style='${css.replace(/^p\{|\}$/g, '')}'>x</p>`,
    ]) {
      const stored = store(html);
      // Escaped spellings are emptied for good at store time, never parked.
      if (html.startsWith('<style>') && !/^p\{background:url\((?:https|\n)/.test(css)) {
        expect(stored, html).not.toContain('plimail-remote');
      }
      for (const served of [
        blockRemoteImages(dropLocalImageRefs(stored)),
        proxy(dropLocalImageRefs(stored)),
        splitDarkScheme(blockRemoteImages(stored)).html ?? '',
      ]) {
        expect(plain(served), html).not.toMatch(/evil/);
      }
      expect(plain(blockRemoteImages(stored)), html).not.toMatch(/evil/);
    }
  });
});
