import { describe, expect, it } from 'vitest';
import { linksOf, plainText, splitLinks, trimUrl } from './chatMarkdown.ts';

describe('plainText', () => {
  it.each([
    ['**Failles exploitées** sur le _périmètre_ - PHP', 'Failles exploitées sur le périmètre - PHP'],
    ['voir [exemple.com](https://exemple.com/a_(b)) et `npm i`', 'voir exemple.com et npm i'],
    ['[**gras**](https://exemple.com) ~~vieux~~ ***les deux***', 'gras vieux les deux'],
    ['# Titre\n\nTexte\nsuite', 'Titre Texte suite'],
    ['- un\n- deux\n  - trois\n\n1. quatre', 'un deux trois quatre'],
    ['> cité **fort**\n\n---\n\nréponse', 'cité fort réponse'],
    ['```js\nconst a = 1;\n```', 'const a = 1;'],
    ['[piège](javascript:alert(1))', 'piège'],
  ])('takes the marks off %j', (text, plain) => expect(plainText(text)).toBe(plain));

  it('leaves what is no mark as it is written', () => {
    for (const text of ['2 * 3 * 4', 'snake_case_name', 'C# et **', '#support'])
      expect(plainText(text)).toBe(text);
    expect(plainText('  \n ')).toBe('');
  });
});

describe('links of a message', () => {
  it.each([
    ['https://a.ch/x.', 'https://a.ch/x'],
    ['https://a.ch/x),', 'https://a.ch/x'],
    ['https://fr.wikipedia.org/wiki/Mercure_(planète)', 'https://fr.wikipedia.org/wiki/Mercure_(planète)'],
    ['https://a.ch/w_(b)).', 'https://a.ch/w_(b)'],
    ['https://a.ch/?q=1!?', 'https://a.ch/?q=1'],
  ])('trims %j', (raw, url) => expect(trimUrl(raw)).toBe(url));

  it('cuts a plain text around its addresses and loses no character', () => {
    const text = 'Regarde (https://a.ch/x), puis HTTP://b.ch et xhttps://c.ch ; `https://d.ch`';
    const parts = splitLinks(text);
    expect(parts.map((p) => p.text).join('')).toBe(text);
    expect(parts.filter((p) => p.href)).toEqual([
      { text: 'https://a.ch/x', href: 'https://a.ch/x' },
      { text: 'HTTP://b.ch', href: 'http://b.ch/' },
    ]);
  });

  it('leaves out what is in code, and says an address once', () => {
    const text = 'https://a.ch/ `https://b.ch/`\n```\nhttps://c.ch/\n```\nhttps://a.ch https://e.ch/';
    expect(linksOf(text)).toEqual(['https://a.ch/', 'https://e.ch/']);
    expect(linksOf(text, true)).toEqual(['https://a.ch/', 'https://e.ch/']);
    expect(linksOf('```\nhttps://a.ch jamais fermé')).toEqual([]);
  });

  it('reads the links of a post as Markdown', () => {
    const post =
      '# [un](https://a.ch/1)\n\n- **https://a.ch/2**\n\n> [m](mailto:a@b.ch) [j](javascript:x) https://a.ch/3';
    expect(linksOf(post, true)).toEqual(['https://a.ch/1', 'https://a.ch/2', 'https://a.ch/3']);
  });
});

describe('a text of any shape', () => {
  // Twenty times the longest message, except where the length of one line alone used to matter.
  const N = 80_000;
  it.each([
    ['opening marks that nothing closes', ' *a'.repeat(N / 3)],
    ['opening bold marks that nothing closes', ' **a'.repeat(N / 4)],
    ['underscores closed inside a word', `${' _a'.repeat(N / 3)}x_b`],
    ['brackets that open no link', '['.repeat(N)],
    ['brackets before a target that does not close', `${'['.repeat(N / 2)}](${'()'.repeat(N / 4)}`],
    ['a heading with a wide gap', `# a${' '.repeat(N)}b`],
    ['a list item with a wide gap', `-${' '.repeat(N)}\u2028`],
    ['a line of tildes with a backtick', `${'~'.repeat(2000)}\``],
  ])('is read in one pass: %s', (_name, text) => {
    const started = performance.now();
    plainText(text);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('keeps the marks that close, near or far, and the runs', () => {
    expect(plainText('*a _b* c_ **d*e** f*')).toBe('a _b c_ d*e f*');
    expect(plainText('**a *b*** ***c*** ****d****')).toBe('a b c d');
    expect(plainText('[a [b](https://a.ch) [c](x [d](https://b.ch)')).toBe('a [b [c](x d');
    expect(plainText('# titre ##  \n## #\n#  a # b#')).toBe('titre # a # b#');
  });
});
