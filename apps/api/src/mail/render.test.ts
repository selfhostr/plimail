import { describe, expect, it } from 'vitest';
import { emojiOnlySize, escapeHtml, paintsItsOwnColors, renderDocument } from './render.ts';

describe('renderDocument', () => {
  it('drops a dark CSS that could close its style tag', () => {
    const doc = renderDocument(
      { html: '<p>x</p>', text: null, darkCss: 'p{color:#eee}</style><p>injected' },
      'dark',
    );
    expect(doc).not.toContain('injected');
    expect(doc.match(/<style>/g)).toHaveLength(1);
  });

  const fixtures = {
    plain: '<p>Bonjour</p>',
    inline: '<table bgcolor="#ffffff"><tr><td><p style="color:#000">Bonjour</p></td></tr></table>',
    styled: '<style>p{color:#111 !important;background:#fff !important}</style><p>Bonjour</p>',
  };

  it('always shows an email dark when asked, inverting the ones that impose their colours', () => {
    const invert = 'html{filter:invert(.93) hue-rotate(180deg)}';
    for (const html of [fixtures.inline, fixtures.styled]) {
      const dark = renderDocument({ html, text: null, darkCss: null }, 'dark');
      expect(dark, html).toContain(invert);
      // The inversion starts from the light page (dark text becomes light) but, like every dark page, leaves the
      // canvas to the pane: its colour is the app's own, never a grey made by inverting white.
      expect(dark).toContain('html{color-scheme:dark;background:transparent}');
      expect(dark).toContain('color:#1f2329');
      const light = renderDocument({ html, text: null, darkCss: null }, 'light');
      expect(light, html).not.toContain('filter:invert');
    }
    const plain = renderDocument({ html: fixtures.plain, text: null, darkCss: null }, 'dark');
    expect(plain).toContain('background:transparent');
    expect(plain).not.toContain('filter:invert');
    // Whatever a dark design asks for, the body keeps the pane's background.
    expect(plain).toContain('html,body{background:transparent!important}');
    // With a dark design of its own, the email is not inverted.
    expect(
      renderDocument({ html: fixtures.inline, text: null, darkCss: 'p{color:#eee}' }, 'dark'),
    ).not.toContain('filter:invert');
    expect(renderDocument({ html: null, text: 'Bonjour', darkCss: null }, 'dark')).toContain(
      'background:transparent',
    );
  });

  it('shows a run of blank lines in plain text as one, as Outlook spaces its paragraphs', () => {
    const text = 'Hello,\r\n\r\n \r\n\r\nJe t’en prie.\r\n\r\n \r\n\r\n\t\t\r\nSamir\r\n';
    expect(renderDocument({ html: null, text, darkCss: null }, 'light')).toContain(
      '<div class="plimail-text">Hello,\n\nJe t’en prie.\n\nSamir</div>',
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

describe('a mail of emoji alone', () => {
  const html = (h: string | null, text: string | null = null) => ({ html: h, text, darkCss: null });

  it('is drawn large by count: 1 to 3 huge, 4 to 10 big, by grapheme', () => {
    expect(emojiOnlySize(html(null, '🎉'))).toBe('huge');
    expect(emojiOnlySize(html(null, '👨‍👩‍👧 🇨🇭 👍🏽'))).toBe('huge');
    expect(emojiOnlySize(html(null, '😀😀😀😀'))).toBe('big');
    expect(emojiOnlySize(html(null, '😀'.repeat(11)))).toBeNull();
  });

  it('counts an HTML body made of paragraphs and breaks, and nothing richer', () => {
    expect(emojiOnlySize(html('<p>🎉🎉</p><p><br></p>'))).toBe('huge');
    expect(emojiOnlySize(html('<div>👍&nbsp;👍</div>'))).toBe('huge');
    expect(emojiOnlySize(html('<p>🎉</p><img src="cid:x">'))).toBeNull();
    expect(emojiOnlySize(html('<p>🎉 <a href="https://x.test">x</a></p>'))).toBeNull();
    expect(emojiOnlySize(html('<table><tr><td>🎉</td></tr></table>'))).toBeNull();
    expect(emojiOnlySize(html('<p>🎉 bravo</p>'))).toBeNull();
  });

  it('puts the size in the page, over any size of its own, and leaves other mails alone', () => {
    const big = renderDocument(html('<p style="font-size:11px">🎉</p>'), 'light');
    expect(big).toContain('<body class="plimail-emoji-huge">');
    expect(big).toContain('font-size:48px!important');
    const plain = renderDocument(html('<p>Bonjour 🎉</p>'), 'light');
    expect(plain).not.toContain('plimail-emoji');
  });
});
