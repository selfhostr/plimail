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
