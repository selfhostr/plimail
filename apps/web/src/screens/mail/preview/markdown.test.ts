import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown.ts';
import { sanitizePreviewHtml } from './sanitize.ts';

describe('renderMarkdown', () => {
  it('renders headings, emphasis, lists, code and rules', () => {
    const html = renderMarkdown(
      '# Titre\n\nUn **gras**, un *italique* et `du code`.\n\n- a\n- b\n\n1. un\n2. deux\n\n---\n\n```\n<b>x</b>\n```',
    );
    expect(html).toContain('<h1>Titre</h1>');
    expect(html).toContain('<strong>gras</strong>');
    expect(html).toContain('<em>italique</em>');
    expect(html).toContain('<code>du code</code>');
    expect(html).toContain('<ul><li>a</li><li>b</li></ul>');
    expect(html).toContain('<ol><li>un</li><li>deux</li></ol>');
    expect(html).toContain('<hr>');
    expect(html).toContain('<pre><code>&lt;b&gt;x&lt;/b&gt;</code></pre>');
  });

  it('shows raw HTML as text', () => {
    const html = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
  });

  it('leaves no live script link once sanitized', () => {
    const out = sanitizePreviewHtml(
      renderMarkdown('[ok](https://example.com) [bad](javascript:alert(1)) [data](data:text/html,x)'),
    );
    expect(out).toContain('href="https://example.com"');
    expect(out).not.toMatch(/javascript:|data:text/);
  });
});
