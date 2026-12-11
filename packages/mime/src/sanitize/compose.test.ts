import { describe, expect, it } from 'vitest';
import { sanitizeComposeBody, sanitizeSignature } from './compose.ts';

describe.each([
  ['sanitizeComposeBody', sanitizeComposeBody],
  ['sanitizeSignature', sanitizeSignature],
])('%s', (_name, sanitize) => {
  it('strips script, handlers and <style>', () => {
    expect(
      sanitize(
        '<p onclick="x()">a<script>alert(1)</script></p><style>p{}</style><img src="https://a.example/i.png" onerror="y()">',
      ),
    ).toBe('<p>a</p><img src="https://a.example/i.png" />');
  });

  it('opens links in a new tab, upgrading http and bare domains instead of losing the href', () => {
    expect(sanitize('<a href="http://a.example/">x</a>')).toBe(
      '<a href="https://a.example/" rel="noopener noreferrer" target="_blank">x</a>',
    );
    expect(sanitize('<a href="example.com">x</a>')).toBe(
      '<a href="https://example.com" rel="noopener noreferrer" target="_blank">x</a>',
    );
    expect(sanitize('<a href="tel:+4100">x</a><a href="mailto:a@b.example">y</a>')).toContain(
      'href="tel:+4100"',
    );
    expect(sanitize('<a href="javascript:alert(1)">x</a><a href="/rel">y</a>')).not.toContain('href=');
  });

  it('keeps https and data: images only', () => {
    expect(sanitize('<img src="data:image/png;base64,AA"><img src="http://a.example/i.png">')).toBe(
      '<img src="data:image/png;base64,AA" /><img />',
    );
  });
});

it('a body keeps a cid: image, the part of its own message a quoted original shows; a signature does not', () => {
  expect(sanitizeComposeBody('<img src="cid:logo@example.test" alt="logo">')).toBe(
    '<img src="cid:logo@example.test" alt="logo" />',
  );
  expect(sanitizeSignature('<img src="cid:logo@example.test">')).toBe('<img />');
});

it('a signature allows fewer tags than a body', () => {
  expect(sanitizeComposeBody('<blockquote>q</blockquote><h4>h</h4>')).toBe(
    '<blockquote>q</blockquote><h4>h</h4>',
  );
  expect(sanitizeSignature('<blockquote>q</blockquote><h4>h</h4>')).toBe('qh');
});

it('a signature keeps the styles that dress text and boxes, never one that places or layers them, nor a class', () => {
  expect(
    sanitizeSignature(
      '<p class="toast" style="position:fixed;top:0;left:0;z-index:99;color:#c00;font-size:12px;transform:scale(9)">a</p>',
    ),
  ).toBe('<p style="color:#c00;font-size:12px">a</p>');
  expect(sanitizeSignature('<td style="margin:-400px;padding:4px;border:1px solid #ccc">x</td>')).toContain(
    'style="padding:4px;border:1px solid #ccc"',
  );
  expect(
    sanitizeSignature(
      '<span style="background-color:url(https://t.example/p.gif);width:calc(100vw)">x</span>',
    ),
  ).toBe('<span>x</span>');
  // A composed body keeps what the editor writes (classes of code blocks included).
  expect(sanitizeComposeBody('<p style="position:fixed">a</p>')).toContain('position:fixed');
});
