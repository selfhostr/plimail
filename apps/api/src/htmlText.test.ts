import { describe, expect, it } from 'vitest';
import { htmlToText } from './ai/mailText.ts';
import { htmlTokens, tidyLines } from './htmlText.ts';
import { composeHtmlToText } from './send/html.ts';

const timed = (f: () => unknown): number => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

describe('htmlTokens', () => {
  it('tells text from tags and drops comments and raw-text elements', () => {
    const tokens = [
      ...htmlTokens('a<B class="x">b</b ><!-- c -->d<style>p{}</STYLE >e<>f< g', new Set(['style'])),
    ];
    expect(tokens).toEqual([
      { kind: 'text', text: 'a' },
      { kind: 'tag', name: 'b', closing: false, attrs: ' class="x"' },
      { kind: 'text', text: 'b' },
      { kind: 'tag', name: 'b', closing: true, attrs: ' ' },
      { kind: 'text', text: 'd' },
      { kind: 'text', text: 'e' },
      { kind: 'text', text: '<>' },
      { kind: 'text', text: 'f' },
      { kind: 'text', text: '< g' },
    ]);
  });
  it('drops the rest after an unclosed comment or raw-text element', () => {
    expect([...htmlTokens('a<!-- b<p>c', new Set())]).toEqual([{ kind: 'text', text: 'a' }]);
    expect([...htmlTokens('a<script>b</scriptx>c', new Set(['script']))]).toEqual([
      { kind: 'text', text: 'a' },
    ]);
  });
  it('tidies lines', () => {
    expect(tidyLines('  a \t\n\n\n\nb  \n', ' \t')).toBe('a\n\nb');
  });
});

describe('html to text', () => {
  it('renders compose HTML with link targets', () => {
    expect(
      composeHtmlToText(
        '<p>Hi <a href="https://e.org/?a=1&amp;b=2">site</a></p><ul><li>one</li></ul><a href="https://x.org">https://x.org</a>',
      ),
    ).toBe('Hi site (https://e.org/?a=1&b=2)\n\n- one\n\nhttps://x.org');
  });
  it('renders a mail body', () => {
    expect(htmlToText('<style>x</style><div>a<br/>b</div><ol><li>c</li></ol>&#233;')).toBe('a\nb\n- c\né');
  });
  it.each([
    ['unclosed style elements', '<style>'],
    ['style tags without end', '<style '],
    ['unclosed comments', '<!--'],
    ['tags without end', '<a'],
    ['unclosed links', '<a href="https://x">'],
    ['list items without end', '<li'],
    ['blanks without line break', ' \t'],
  ])('stays linear on many %s', (_what, unit) => {
    const html = unit.repeat(50_000);
    expect(timed(() => composeHtmlToText(html))).toBeLessThan(100);
    expect(timed(() => htmlToText(html))).toBeLessThan(100);
  });
});
