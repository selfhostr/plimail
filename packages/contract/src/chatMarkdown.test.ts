import { describe, expect, it } from 'vitest';
import { plainText } from './chatMarkdown.ts';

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
