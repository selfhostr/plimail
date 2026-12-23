import { describe, expect, it } from 'vitest';
import { isLegacyQuoteOf, splitLegacyChatQuote } from './chatReply.ts';

describe('splitLegacyChatQuote', () => {
  it('reads the quote the older apps write, and gives the text back whole', () => {
    const text = '> Théo: Pause café ?\n\nOui, 15 h.\n\nÀ tout de suite';
    const quote = splitLegacyChatQuote(text);
    expect(quote).toEqual({
      authorName: 'Théo',
      excerpt: 'Pause café ?',
      text: 'Oui, 15 h.\n\nÀ tout de suite',
      prefix: '> Théo: Pause café ?\n\n',
    });
    expect(`${quote?.prefix}${quote?.text}`).toBe(text);
    // The original had no text (a file): the name only.
    expect(splitLegacyChatQuote('> Théo: \n\nMerci')).toMatchObject({
      authorName: 'Théo',
      excerpt: '',
      text: 'Merci',
    });
    // A colon in the quoted text stays there.
    expect(splitLegacyChatQuote('> Théo: heure: 15 h\n\nok')).toMatchObject({ excerpt: 'heure: 15 h' });
  });

  it('leaves any other text alone', () => {
    for (const text of [
      'Pause café ?',
      '> une citation\n\nd’un livre',
      '> Théo: sans ligne vide\nensuite',
      '> Théo: rien après',
      'Avant\n> Théo: Pause café ?\n\nOui',
      '>Théo: collé\n\nOui',
      '',
    ])
      expect(splitLegacyChatQuote(text), text).toBeNull();
  });
});

describe('isLegacyQuoteOf', () => {
  it('finds the message a quote was made from: same author, same first line, cut as it was', () => {
    const quote = { authorName: 'Théo', excerpt: 'Pause café ?' };
    expect(isLegacyQuoteOf(quote, { authorName: 'Théo', text: '\nPause café ?\nà 15 h' })).toBe(true);
    expect(isLegacyQuoteOf(quote, { authorName: 'Claire', text: 'Pause café ?' })).toBe(false);
    expect(isLegacyQuoteOf(quote, { authorName: 'Théo', text: 'Pause' })).toBe(false);
    const long = 'x'.repeat(200);
    expect(
      isLegacyQuoteOf({ authorName: 'T', excerpt: `${'x'.repeat(120)}…` }, { authorName: 'T', text: long }),
    ).toBe(true);
  });
});
