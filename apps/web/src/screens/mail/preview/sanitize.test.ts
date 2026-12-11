import { describe, expect, it } from 'vitest';
import { cleanStyle, FRAME_CSP, frameDocument, sanitizePreviewHtml } from './sanitize.ts';

const clean = sanitizePreviewHtml;

describe('sanitizePreviewHtml', () => {
  it('keeps formatting', () => {
    expect(clean('<h1>T</h1><p>a <strong>b</strong> <em>c</em></p><ul><li>x</li></ul>')).toBe(
      '<h1>T</h1><p>a <strong>b</strong> <em>c</em></p><ul><li>x</li></ul>',
    );
    expect(clean('<table><tbody><tr><td colspan="2">x</td></tr></tbody></table>')).toContain(
      '<td colspan="2">x</td>',
    );
  });

  it.each([
    ['<script>alert(1)</script>ok', 'ok'],
    ['<img src=x onerror=alert(1)>', ''],
    ['<img src="x" onerror="alert(1)" alt="a">', ''],
    ['<svg onload=alert(1)><circle/></svg>ok', 'ok'],
    ['<svg><script>alert(1)</script></svg>', ''],
    ['<math><mi xlink:href="javascript:alert(1)">x</mi></math>', ''],
    ['<iframe src="javascript:alert(1)"></iframe>', ''],
    ['<iframe srcdoc="<script>alert(1)</script>"></iframe>', ''],
    ['<object data="x.swf"></object><embed src="x.swf">', ''],
    ['<form action="https://evil.test"><input name=a><button>go</button></form>', ''],
    ['<style>@import "https://evil.test/x.css";</style>ok', 'ok'],
    ['<link rel=stylesheet href="https://evil.test/x.css">ok', 'ok'],
    ['<meta http-equiv="refresh" content="0;url=https://evil.test">ok', 'ok'],
    ['<base href="https://evil.test/">ok', 'ok'],
    ['<video src=x onerror=alert(1)></video><audio src=x></audio>', ''],
    ['<template><img src=x onerror=alert(1)></template>', ''],
    ['<!-- <script>alert(1)</script> -->ok', 'ok'],
  ])('removes %s', (input, expected) => {
    const out = clean(input);
    expect(out).toBe(expected);
  });

  it('drops event handlers and keeps the rest of the element', () => {
    const out = clean('<p onclick="alert(1)" onmouseover=alert(2) title="t">x</p>');
    expect(out).toBe('<p title="t">x</p>');
  });

  it('allows only http, https and mailto links, and makes them safe', () => {
    expect(clean('<a href="https://example.com/a">x</a>')).toBe(
      '<a href="https://example.com/a" target="_blank" rel="noopener noreferrer">x</a>',
    );
    expect(clean('<a href="mailto:a@example.com">x</a>')).toContain('mailto:a@example.com');
    for (const href of [
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'java\tscript:alert(1)',
      'java&#x0A;script:alert(1)',
      '&#106;avascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      '//evil.test/x',
      '/relative',
    ]) {
      const out = clean(`<a href="${href}">x</a>`);
      expect(out, href).toBe('<a>x</a>');
    }
  });

  it('allows only data images as image sources', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    expect(clean(`<img src="${png}" alt="a">`)).toBe(`<img src="${png}" alt="a">`);
    for (const src of [
      'https://evil.test/track.gif',
      'http://evil.test/x.png',
      '//evil.test/x.png',
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'cid:logo@example.com',
      '/api/mail/x',
    ]) {
      expect(clean(`<img src="${src}">`), src).toBe('');
    }
    // srcset and friends are not on the list.
    expect(
      clean(`<img src="${png}" srcset="https://evil.test/a.png 2x" lowsrc="https://evil.test/b.png">`),
    ).toBe(`<img src="${png}">`);
  });

  it('unwraps tags it does not know and keeps their text', () => {
    expect(clean('<custom-tag><b>x</b></custom-tag>y')).toBe('<b>x</b>y');
    expect(clean('<section><article>hello</article></section>')).toBe('hello');
  });

  it('survives mutation-XSS shapes', () => {
    for (const input of [
      '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>',
      '<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">',
      '<noscript><style></noscript><img src=x onerror=alert(1)>',
      '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>',
      '<a href="x" style="background:url(javascript:alert(1))">x</a>',
    ]) {
      const out = clean(input);
      // Parse what comes out: no active element and no event handler attribute is left, wherever they hide.
      const doc = new DOMParser().parseFromString(out, 'text/html');
      expect(
        doc.querySelectorAll('script,style,svg,math,form,img,iframe,object,embed,noscript').length,
        input,
      ).toBe(0);
      for (const el of doc.body.querySelectorAll('*')) {
        for (const a of el.attributes) expect(a.name.startsWith('on'), `${input} -> ${a.name}`).toBe(false);
      }
      expect(out.toLowerCase(), input).not.toMatch(/javascript:/);
      // What comes out is stable: sanitizing it again changes nothing.
      expect(clean(out)).toBe(out);
    }
  });

  it('filters style declarations', () => {
    expect(cleanStyle('color: red; font-weight:bold')).toBe('color:red;font-weight:bold');
    expect(cleanStyle('background-image:url(https://evil.test/x.png);color:#333')).toBe('color:#333');
    expect(cleanStyle('background-color: url(x)')).toBe('');
    expect(cleanStyle('width: expression(alert(1))')).toBe('');
    expect(cleanStyle('color: red\\9')).toBe('');
    expect(cleanStyle('position:fixed;top:0;left:0;z-index:99')).toBe('');
    expect(cleanStyle('--x:1;color:var(--x)')).toBe('');
    expect(clean('<p style="position:fixed;color:red">x</p>')).toBe('<p style="color:red">x</p>');
  });
});

describe('frameDocument', () => {
  it('carries a CSP that blocks everything but data images', () => {
    const doc = frameDocument('<p>x</p>');
    expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">`);
    expect(FRAME_CSP).toBe("default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    expect(doc).toContain('<body><p>x</p></body>');
  });
});
