import { describe, expect, it } from 'vitest';
import { snippetFromBody } from './snippet.ts';

describe('snippetFromBody', () => {
  it('reads visible HTML text and skips head, style and script', () => {
    const html =
      '<html><head><title>t</title><style>p{color:red}</style></head><body><p>Hello</p><script>x()</script><p>world&nbsp;&amp; co</p></body></html>';
    expect(snippetFromBody(null, html)).toBe('Hello world & co');
  });

  it('puts a space between block elements', () => {
    expect(snippetFromBody(null, '<div>one</div><div>two</div>')).toBe('one two');
  });

  it('drops links, image placeholders and Markdown link targets from plain text', () => {
    const text = '[image: Banner] Visit [our site](https://x.test/a) or https://y.test/b now';
    expect(snippetFromBody(text, null)).toBe('Visit our site or now');
  });

  it('decodes named entities and replaces unknown ones with a space', () => {
    expect(snippetFromBody('Great offer&hellip; &foo;ok &#8212;', null)).toBe('Great offer… ok —');
  });

  it('survives an absurd numeric entity', () => {
    expect(snippetFromBody('a &#99999999; b', null)).toBe('a b');
  });

  it('reads HTML that was sent as text/plain', () => {
    expect(snippetFromBody('<!DOCTYPE html><html><body><b>Real</b> text</body></html>', null)).toBe(
      'Real text',
    );
  });

  it('falls back to the HTML when the text is only image placeholders', () => {
    expect(snippetFromBody('[image: logo]', '<p>From the html</p>')).toBe('From the html');
  });

  it('drops preheader filler, ##markers## and divider runs', () => {
    expect(snippetFromBody(null, '<p>​‌ Hi ##NAME## ======= there</p>')).toBe('Hi there');
  });

  it('caps at 200 characters', () => {
    expect(snippetFromBody('word '.repeat(100), null)).toHaveLength(200);
  });

  it('is empty without a body', () => {
    expect(snippetFromBody(null, null)).toBe('');
  });
});

describe('snippetFromBody characters', () => {
  it('reads &#128; to &#159; as windows-1252 in a text part, as the HTML side does', () => {
    expect(snippetFromBody('J&#146;ai &#x93;ok&#x94;', null)).toBe('J’ai “ok”');
    expect(snippetFromBody(null, '<p>J&#146;ai</p>')).toBe('J’ai');
  });

  it('strips C0 and C1 controls and keeps whitespace collapsed', () => {
    expect(snippetFromBody('a\u0000b\u0008c\u001bd\u0085e\u009ff\tg\r\nh', null)).toBe('abcdef g h');
  });

  it('never ends on half a surrogate pair', () => {
    const s = snippetFromBody(`${'a'.repeat(199)}\u{1f600}tail`, null);
    expect(s).toBe('a'.repeat(199));
  });
});
