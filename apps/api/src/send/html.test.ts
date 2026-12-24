import { describe, expect, it } from 'vitest';
import { parseListUnsubscribe } from '../mail/folders.ts';
import { composeHtmlToText } from './html.ts';
import { addressesIn } from './special.ts';

describe('composeHtmlToText', () => {
  it('keeps the words, the lines and the links, and drops what is not read', () => {
    expect(
      composeHtmlToText(
        '<html><HEAD><title>T</title><style>p{}</style></HEAD><header>Top</header><p>Hello <b>you</b>\u00a0 </p>' +
          '<ul><li>one</li><li>two</li></ul><script>x("</p>")</script>' +
          '<A class="b" HREF="https://a.example/1">here</A> <a href="https://b.example">https://b.example</a> ' +
          "<a href='https://c.example'></a><abbr>ab</abbr><br/>1 &lt; 2 &amp; 3 < 4",
      ),
    ).toBe(
      'Top\nHello you\n\n- one\n\n- two\n\nhere (https://a.example/1) https://b.example ab\n1 < 2 & 3 < 4',
    );
  });

  it('keeps an element that is never closed, and letters that change length in lower case', () => {
    expect(composeHtmlToText('\u0130\u0130 <a href="https://a.example">x</a> <style>a')).toBe(
      '\u0130\u0130 x (https://a.example) a',
    );
  });
});

// A stranger's HTML and headers, read on the server's only thread: a text that opens something and never closes it, or
// closes it once at the very end.
describe('reads once', () => {
  const TOKENS = [
    ' ',
    '\u00a0',
    '\t ',
    '<',
    '<li',
    '<p ',
    '</p ',
    '<a',
    '<a>',
    '<a href="https://x">',
    '<a href="https://x"',
    '<a href=',
    '<a \thref ',
    '<br ',
    '<script>',
    '<style',
    '<title></titl',
    '</head ',
    '&#',
    '&a',
    '\n',
    '\\"',
    '"',
    '(',
    '<x,',
  ];
  it.each(TOKENS)(
    '%j repeated',
    (token) => {
      const long = token.repeat(Math.ceil(300_000 / token.length));
      for (const text of [
        long,
        `${long}x`,
        `${long}>`,
        `${long}</a>`,
        `<a href="https://x">${long}</a>`,
        `${long}</style>`,
      ]) {
        const start = performance.now();
        composeHtmlToText(text);
        addressesIn(text);
        parseListUnsubscribe(text);
        expect(performance.now() - start, JSON.stringify(text.slice(-12))).toBeLessThan(2_000);
      }
    },
    60_000,
  );
});
