import { describe, expect, it } from 'vitest';
import { VisibleText, withoutInvisible, withoutInvisibleIn } from './invisible.ts';

/** `text` as tag characters: a whole message nobody sees. */
const tags = (text: string) => [...text].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
const bits = (text: string) =>
  [...text]
    .flatMap((c) => [...c.charCodeAt(0).toString(2).padStart(8, '0')])
    .map((b) => (b === '1' ? '\u200d' : '\u200c'))
    .join('');

describe('withoutInvisible', () => {
  it('drops a message hidden in a text', () => {
    for (const hidden of [
      tags('code 4417'),
      bits('code 4417'),
      '\u200b\u2060\ufeff\u00ad\u034f',
      '\u202eabc\u202c'.replace('abc', ''),
      '\u{e0101}\u{e01ef}',
      '\ufe00\ufe0e\ufe0f',
      '\u3164\u115f',
    ]) {
      expect(withoutInvisible(`Bonjour${hidden}, merci.`)).toBe('Bonjour, merci.');
    }
    expect(withoutInvisible('a\u2003b\u2009c')).toBe('a b c');
  });

  it('keeps what is written with joiners, accents and no-break spaces', () => {
    for (const text of [
      '👩‍💻 et 👨‍👩‍👧‍👦, ❤️‍🔥 1️⃣ ✌🏽',
      '👩🏽‍🚀',
      'می‌خواهم',
      'क्‍ष',
      'Où ça ? « là » 12 345',
      'e\u0301te\u0301',
      '日本語 한국어 עברית',
    ]) {
      expect(withoutInvisible(text)).toBe(text);
    }
  });

  it('reads the texts of a value', () => {
    expect(withoutInvisibleIn({ q: `a${tags('x')}`, n: 1, l: [`b\u200b`, null] })).toEqual({
      q: 'a',
      n: 1,
      l: ['b', null],
    });
  });

  it('gives the same in pieces, wherever they are cut', () => {
    const text = `Oui 👩‍💻 ❤️ می‌خواهم${tags('secret')} fin\u200d${bits('a')}1️⃣ 2\ufe0f`;
    for (let size = 1; size < 6; size++) {
      const v = new VisibleText();
      let out = '';
      for (let i = 0; i < text.length; i += size) out += v.push(text.slice(i, i + size));
      expect(out + v.end()).toBe(withoutInvisible(text));
    }
  });

  it('is linear', () => {
    const start = process.cpuUsage();
    withoutInvisible(`a${'\u200d'.repeat(1_000_000)}b`);
    const v = new VisibleText();
    for (let i = 0; i < 200_000; i++) v.push('\u200d\u200c');
    expect(v.push('b') + v.end()).toBe('b');
    const { user, system } = process.cpuUsage(start);
    expect((user + system) / 1000).toBeLessThan(4000);
  });
});
