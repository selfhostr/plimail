import { describe, expect, it } from 'vitest';
import { cutWords, namePost, plainLine } from './postTitle.ts';

const post = (body: string, extra: Partial<Parameters<typeof namePost>[0]> = {}) =>
  namePost({ title: null, cardTitle: null, body, firstFile: null, ...extra });

describe('plainLine', () => {
  it('drops marks, signs and link targets', () => {
    expect(plainLine('## **Verdict** : [le site](https://x.example/a?b=1) `ok`')).toBe(
      'Verdict : le site ok',
    );
    expect(plainLine('- une _puce_ et ~~rien~~')).toBe('une puce et rien');
    expect(plainLine('> 1. cité')).toBe('cité');
    expect(plainLine('snake_case_name stays')).toBe('snake_case_name stays');
    expect(plainLine('---')).toBe('');
  });
});

describe('cutWords', () => {
  it('cuts on a word with an ellipsis, not in a word', () => {
    const r = cutWords('alpha beta gamma delta', 12);
    expect(r.text).toBe('alpha beta…');
    expect(r.rest).toBe('gamma delta');
    expect(cutWords('short', 80)).toEqual({ text: 'short', rest: '' });
  });
});

describe('namePost', () => {
  it('prefers the real title, then the card title, then the first line', () => {
    expect(post('body', { title: 'Real', cardTitle: 'Card' })).toMatchObject({
      heading: 'Real',
      fromBody: false,
    });
    expect(post('body', { cardTitle: 'Card' })).toMatchObject({ heading: 'Card', fromBody: false });
    expect(post('\n\n**Veille du 21 déc.**\nRien de neuf. Stable.')).toEqual({
      heading: 'Veille du 21 déc.',
      fromBody: true,
      bodyStart: '\n\n**Veille du 21 déc.**\n'.length,
      preview: 'Rien de neuf. Stable.',
    });
  });
  it('never says untitled when there is text; a file-only post is named by its file', () => {
    expect(post('```\ncode\n```\nreal line').heading).toBe('real line');
    expect(post('', { firstFile: 'rapport.pdf' })).toMatchObject({ heading: 'rapport.pdf', preview: '' });
    expect(post('').heading).toBeNull();
  });
  it('a long first line is cut on a word and its rest goes to the preview', () => {
    const line = 'mot '.repeat(40).trim();
    const r = post(`${line}\nsuite`);
    expect(r.heading?.endsWith('…')).toBe(true);
    expect([...(r.heading ?? '')].length).toBeLessThanOrEqual(81);
    expect(r.preview.endsWith('suite') || r.preview.endsWith('…')).toBe(true);
  });
  it('the preview does not repeat the title', () => {
    expect(post('Titre: la suite', { title: 'Titre' }).preview).toBe('la suite');
  });
});
