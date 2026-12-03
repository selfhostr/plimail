import { describe, expect, it } from 'vitest';
import { escapeHtml, paintsItsOwnColors, renderDocument } from './render.ts';

describe('renderDocument', () => {
  it('drops a dark CSS that could close its style tag', () => {
    const doc = renderDocument(
      { html: '<p>x</p>', text: null, darkCss: 'p{color:#eee}</style><p>injected' },
      'dark',
    );
    expect(doc).not.toContain('injected');
    expect(doc.match(/<style>/g)).toHaveLength(1);
  });

  it('keeps the light page for an email with colours of its own and no dark design', () => {
    const black = '<p style="color:#000">Bonjour</p>';
    const doc = renderDocument({ html: black, text: null, darkCss: null }, 'dark');
    expect(doc).toContain('background:#ffffff');
    expect(doc).toContain('<meta name="color-scheme" content="light">');
    // With a dark design of its own, or with nothing painted, the dark page stays.
    expect(renderDocument({ html: black, text: null, darkCss: 'p{color:#eee}' }, 'dark')).toContain(
      'background:transparent',
    );
    expect(renderDocument({ html: '<p>Bonjour</p>', text: null, darkCss: null }, 'dark')).toContain(
      'background:transparent',
    );
    expect(renderDocument({ html: null, text: 'Bonjour', darkCss: null }, 'dark')).toContain(
      'background:transparent',
    );
  });

  it('sees the colours an email paints with attributes and backgrounds too', () => {
    for (const html of [
      '<font color="#222">x</font>',
      '<td bgcolor="#fff">x</td>',
      '<div style="background: #eee">x</div>',
    ]) {
      expect(paintsItsOwnColors(html), html).toBe(true);
    }
    expect(paintsItsOwnColors('<p>x</p><a href="/color/red">y</a>')).toBe(false);
  });

  it('gives an empty body when there is neither HTML nor text', () => {
    expect(renderDocument({ html: null, text: null, darkCss: null }, 'light')).toContain('<body></body>');
  });

  it('escapes every markup character of a text body', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
