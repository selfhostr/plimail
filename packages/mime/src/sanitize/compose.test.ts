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

it('a signature allows fewer tags than a body', () => {
  expect(sanitizeComposeBody('<blockquote>q</blockquote><h4>h</h4>')).toBe(
    '<blockquote>q</blockquote><h4>h</h4>',
  );
  expect(sanitizeSignature('<blockquote>q</blockquote><h4>h</h4>')).toBe('qh');
});
