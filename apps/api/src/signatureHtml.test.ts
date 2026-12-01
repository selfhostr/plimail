import { describe, expect, it } from 'vitest';
import { sanitizeSignatureHtml } from './signatureHtml.ts';

const ID = '6f1c0d7e-1111-4222-8333-444455556666';

describe('sanitizeSignatureHtml', () => {
  it('drops scripts and keeps the text, upgrades http links and sets rel and target', () => {
    const out = sanitizeSignatureHtml('<script>x()</script><a href="http://a.example">hi</a>');
    expect(out).not.toContain('script');
    expect(out).toContain('href="https://a.example"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('target="_blank"');
  });

  it('keeps https and data images and the uploaded signature image only as a relative src', () => {
    expect(sanitizeSignatureHtml(`<img src="/api/signature-images/${ID}">`)).toContain(
      `src="/api/signature-images/${ID}"`,
    );
    expect(sanitizeSignatureHtml('<img src="data:image/png;base64,AAAA">')).toContain('src="data:image/png');
    expect(sanitizeSignatureHtml('<img src="https://h.example/a.png">')).toContain(
      'src="https://h.example/a.png"',
    );
  });

  it('makes a protocol-relative src https and removes every other relative src', () => {
    expect(sanitizeSignatureHtml('<img src="//h.example/a.png">')).toContain('src="https://h.example/a.png"');
    expect(sanitizeSignatureHtml('<img src="/other.png" alt="x">')).not.toContain('src');
    expect(sanitizeSignatureHtml('<img src="/api/signature-images/not-a-uuid">')).not.toContain('src');
    expect(sanitizeSignatureHtml('<img src="http://h.example/a.png">')).not.toContain('src');
  });

  it('returns an empty string for an empty signature', () => {
    expect(sanitizeSignatureHtml('')).toBe('');
  });
});
