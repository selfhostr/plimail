import { describe, expect, it } from 'vitest';
import { editedQuote, frameContent, frameDocument, quoteImagesOf, quoteText } from './quoteEdit.ts';

const bodyOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;
const PROXY = `/api/mail/messages/m1/image?u=${encodeURIComponent('https://cdn.test/a.png?x=1&y=2')}&w=0&s=sig`;

describe('frameContent', () => {
  it('shows an inline picture and an allowed remote one with this server’s addresses, and gives both back', () => {
    const html =
      '<p>A<img src="cid:logo@x" alt="logo"></p><img src="https://cdn.test/a.png?x=1&amp;y=2" srcset="https://cdn.test/b.png 2x">';
    const served = `<p>A<img src="/api/mail/inline/abc?s=1"></p><img src="${PROXY.replace(/&/g, '&amp;')}">`;
    const body = bodyOf(frameContent(html, quoteImagesOf(html, served)));
    expect([...body.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual([
      '/api/mail/inline/abc?s=1',
      PROXY,
    ]);
    expect(body.innerHTML).not.toContain('srcset');
    const { quotedBodyHtml } = editedQuote(body);
    expect(quotedBodyHtml).toContain('<img src="cid:logo@x" alt="logo">');
    expect(quotedBodyHtml).toContain('src="https://cdn.test/a.png?x=1&amp;y=2"');
    expect(quotedBodyHtml).not.toContain('/api/mail/');
    expect(quotedBodyHtml).not.toContain('data-plimail');
  });

  it('never loads a remote picture that was not allowed, and still sends it', () => {
    const body = bodyOf(frameContent('<p>A<img src="https://t.test/p.gif"></p>'));
    expect(body.querySelector('img')?.hasAttribute('src')).toBe(false);
    expect(editedQuote(body).quotedBodyHtml).toContain('src="https://t.test/p.gif"');
  });

  it('shows no inline picture rather than a wrong one', () => {
    const html = '<img src="cid:a"><img src="cid:b">';
    expect(quoteImagesOf(html, '<img src="/api/mail/inline/b?s=1">')).toEqual({});
    // A blocked remote picture keeps its place there, under a drawing of the server's.
    expect(
      quoteImagesOf(
        '<img src="https://t.test/p.png"><img src="cid:b">',
        '<img src="data:image/svg+xml,x"><img src="/api/mail/inline/b?s=1">',
      ),
    ).toEqual({ 'cid:b': '/api/mail/inline/b?s=1' });
    const body = bodyOf(frameContent(html, { 'cid:a': 'https://elsewhere.test/a.png' }));
    expect([...body.querySelectorAll('img')].some((i) => i.hasAttribute('src'))).toBe(false);
  });

  it('holds nothing that cannot be seen: hidden text, comments, style sheets', () => {
    const out = frameContent(
      '<style>.x{display:none}</style><div style="color:red;display:none">SECRET1</div><p hidden>SECRET2</p>' +
        '<!-- SECRET3 --><div style="max-height:0;overflow:hidden">SECRET4</div><i style="opacity:0">SECRET5</i>' +
        '<p style="opacity:0.5;max-height:0.5em">vu</p>',
    );
    expect(out).not.toContain('SECRET');
    expect(out).not.toContain('<style');
    expect(out).toContain('vu');
  });
});

describe('editedQuote', () => {
  it('writes the text part from what is left', () => {
    const body = bodyOf(
      '<br><div>---- Transféré ----<br>De : A</div><br><div><p>Mot de passe : <b>hunter2</b></p><p>Bonne journée</p></div>',
    );
    body.querySelector('b')?.remove();
    const out = editedQuote(body);
    expect(out.quotedBodyHtml).not.toContain('hunter2');
    expect(out.quotedBody).toBe('\n\n---- Transféré ----\nDe : A\n\nMot de passe :\n\nBonne journée');
  });

  it('quotes nothing once everything is removed, but keeps a lone picture', () => {
    expect(editedQuote(bodyOf('<br><div><br></div>'))).toEqual({ quotedBody: '', quotedBodyHtml: '' });
    expect(editedQuote(bodyOf('<img src="cid:a">'))).toEqual({
      quotedBody: '',
      quotedBodyHtml: '<img src="cid:a">',
    });
  });
});

it('quoteText cites a reply, keeps cells, lists and link targets', () => {
  const body = bodyOf(
    '<div>Le 3, A a écrit :</div><blockquote><p>Un</p><p>Deux</p></blockquote>' +
      '<table><tr><td>a</td><td>b</td></tr></table><ul><li>x</li><li><a href="https://e.test/">ici</a></li></ul>',
  );
  expect(quoteText(body)).toBe('Le 3, A a écrit :\n> Un\n>\n> Deux\na b\n\n- x\n- ici (https://e.test/)');
});

it('the frame has a policy of its own and an editable page', () => {
  const doc = frameDocument('<p>x</p>', 'dark', 'Message "d\'origine"', 'https://mail.test');
  const parsed = new DOMParser().parseFromString(doc, 'text/html');
  const policy = parsed.querySelector('meta[http-equiv]')?.getAttribute('content') ?? '';
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain('img-src https://mail.test data:;');
  expect(parsed.body.getAttribute('contenteditable')).toBe('true');
  expect(parsed.body.getAttribute('aria-label')).toBe('Message "d\'origine"');
});
