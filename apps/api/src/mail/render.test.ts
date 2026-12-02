import { describe, expect, it } from 'vitest';
import { escapeHtml, renderDocument } from './render.ts';

describe('renderDocument', () => {
  it('drops a dark CSS that could close its style tag', () => {
    const doc = renderDocument(
      { html: '<p>x</p>', text: null, darkCss: 'p{color:#eee}</style><p>injected' },
      'dark',
    );
    expect(doc).not.toContain('injected');
    expect(doc.match(/<style>/g)).toHaveLength(1);
  });

  it('gives an empty body when there is neither HTML nor text', () => {
    expect(renderDocument({ html: null, text: null, darkCss: null }, 'light')).toContain('<body></body>');
  });

  it('escapes every markup character of a text body', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
