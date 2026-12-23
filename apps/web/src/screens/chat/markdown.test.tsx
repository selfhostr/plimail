import { parseBlocks, parseInline, safeHref } from '@plimail/contract/chat-markdown';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Markdown } from './markdown.tsx';

const html = (text: string) => {
  const { container } = render(<Markdown text={text} />);
  return container.firstElementChild as HTMLElement;
};

describe('markdown: blocks', () => {
  it('renders headings, rules and paragraphs with line breaks', () => {
    const el = html('# One\n## Two\n###### Six\n\nline a\nline b\n\n---');
    expect([...el.querySelectorAll('[data-level]')].map((h) => [h.tagName, h.textContent])).toEqual([
      ['H3', 'One'],
      ['H4', 'Two'],
      ['H6', 'Six'],
    ]);
    expect(el.querySelector('p')?.innerHTML).toBe('line a<br>line b');
    expect(el.querySelector('hr')).toBeTruthy();
  });

  it('renders code blocks verbatim, without reading Markdown or HTML in them', () => {
    const el = html('```ts\nconst a = **b**; <b>x</b>\n  indented\n```\nafter');
    expect(el.querySelector('pre code')?.textContent).toBe('const a = **b**; <b>x</b>\n  indented');
    expect(el.querySelector('pre b, pre strong')).toBeNull();
    expect(el.querySelector('p')?.textContent).toBe('after');
  });

  it('keeps an unclosed fence as a code block to the end', () => {
    expect(parseBlocks('```\na\nb')).toEqual([{ t: 'code', text: 'a\nb', lang: '' }]);
  });

  it('renders lists, ordered lists and nested lists', () => {
    const el = html('- a\n- b\n  - b1\n  - b2\n- c\n\n1. one\n2. two');
    const [ul, ol] = [...el.children] as HTMLElement[];
    expect(ul?.tagName).toBe('UL');
    expect(ul?.children).toHaveLength(3);
    expect(ul?.children[1]?.querySelectorAll('ul > li')).toHaveLength(2);
    expect(ol?.tagName).toBe('OL');
    expect([...(ol?.children ?? [])].map((li) => li.textContent)).toEqual(['one', 'two']);
  });

  it('renders quotes, with Markdown inside', () => {
    const el = html('> quoted **bold**\n> second\n\nout');
    expect(el.querySelector('blockquote strong')?.textContent).toBe('bold');
    expect(el.querySelector('blockquote')?.textContent).toContain('second');
  });
});

describe('markdown: inline', () => {
  it('renders bold, italic, strike and inline code', () => {
    const el = html('**b** *i* _j_ ~~s~~ `c * d`');
    expect(el.querySelector('strong')?.textContent).toBe('b');
    expect([...el.querySelectorAll('em')].map((e) => e.textContent)).toEqual(['i', 'j']);
    expect(el.querySelector('del')?.textContent).toBe('s');
    expect(el.querySelector('code')?.textContent).toBe('c * d');
  });

  it('nests, escapes and leaves loose marks alone', () => {
    const el = html('**bold *and italic***\n\n\\*not italic\\*\n\n2 * 3 * 4 and snake_case_name');
    expect(el.querySelector('strong em')?.textContent).toBe('and italic');
    expect(el.querySelectorAll('p')[1]?.textContent).toBe('*not italic*');
    expect(el.querySelectorAll('p')[2]?.textContent).toBe('2 * 3 * 4 and snake_case_name');
    expect(el.querySelectorAll('em')).toHaveLength(1);
  });

  it('links http, https and mailto, opening safely', () => {
    const el = html('[site](https://example.com/a?b=1) [mail](mailto:a@b.ch) see http://example.org/x.');
    const links = [...el.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      'https://example.com/a?b=1',
      'mailto:a@b.ch',
      'http://example.org/x',
    ]);
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    }
    expect(el.querySelector('p')?.textContent).toBe('site mail see http://example.org/x.');
  });
});

describe('markdown: nothing from the text runs', () => {
  const unsafe = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//evil.example/x',
    '/relative',
    '#frag',
  ];

  it.each(unsafe)('refuses %j as a link', (url) => {
    expect(safeHref(url)).toBeNull();
    const el = html(`[click me](${url.replace(/\s/g, (c) => c)})`);
    expect(el.querySelector('a')).toBeNull();
  });

  it('shows raw HTML as text', () => {
    const attack =
      '<script>window.x=1</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">y</a><iframe src="//e"></iframe>';
    const el = html(attack);
    expect(el.querySelector('script, img, iframe, a')).toBeNull();
    expect(el.textContent).toBe(attack);
    expect(el.innerHTML).toContain('&lt;script&gt;');
  });

  it('shows HTML in headings, quotes, lists, links and code as text too', () => {
    const el = html('# <b>h</b>\n\n> <u>q</u>\n\n- <i>l</i>\n\n[<s>t</s>](https://e.ch)\n\n`<em>c</em>`');
    expect(el.querySelector('b, u, i, s, em')).toBeNull();
    expect(el.textContent).toContain('<b>h</b>');
    expect(el.textContent).toContain('<s>t</s>');
  });

  it('does not let an attribute break out of a link', () => {
    const el = html('[x](https://e.ch/"onmouseover="alert(1))');
    const a = el.querySelector('a');
    expect(a?.getAttributeNames().sort()).toEqual(['class', 'href', 'rel', 'target']);
  });

  it('survives pathological input', () => {
    const t = Date.now();
    parseBlocks(`${'*a '.repeat(2000)}\n${'[x]('.repeat(1000)}\n${'> '.repeat(500)}x\n${'- '.repeat(500)}y`);
    parseInline('**'.repeat(2000) + '`'.repeat(2000));
    expect(Date.now() - t).toBeLessThan(3000);
  });
});
