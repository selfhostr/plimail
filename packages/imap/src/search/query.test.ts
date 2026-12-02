import { describe, expect, it } from 'vitest';
import { cleanSearchValue, folderScope, parseSearchQuery } from './query.ts';

describe('parseSearchQuery', () => {
  it('splits operators, quoted values, negations and free words', () => {
    expect(parseSearchQuery('From:"John  Smith" -is:read invoice -spam subject:Q3')).toEqual({
      filters: [
        { key: 'from', value: 'john smith', negate: false },
        { key: 'is', value: 'read', negate: true },
        { key: 'subject', value: 'q3', negate: false },
      ],
      terms: [
        { value: 'invoice', negate: false },
        { value: 'spam', negate: true },
      ],
    });
  });

  it('keeps a quoted phrase whole and drops unbalanced quotes', () => {
    expect(parseSearchQuery('"monthly report" -"draft copy" "open').terms).toEqual([
      { value: 'open', negate: false },
      { value: 'monthly report', negate: false },
      { value: 'draft copy', negate: true },
    ]);
  });

  it('ignores one-character words, a lone dash, and words past the tenth', () => {
    const words = Array.from({ length: 12 }, (_, i) => `w${i}`).join(' ');
    expect(parseSearchQuery(`a - ${words}`).terms.map((t) => t.value)).toEqual(
      Array.from({ length: 9 }, (_, i) => `w${i}`),
    );
    // one Chinese character is one character, a pair is a word
    expect(parseSearchQuery('天 天气').terms).toEqual([{ value: '天气', negate: false }]);
  });

  it('turns control characters into spaces, so no value can carry a line break', () => {
    expect(cleanSearchValue('a\r\nA1 LOGOUT\u0000\tb')).toBe('a A1 LOGOUT b');
    const parsed = parseSearchQuery('subject:"x\r\nA2 DELETE INBOX" "y\nz"');
    expect(parsed.filters[0]?.value).toBe('x a2 delete inbox');
    expect(parsed.terms[0]?.value).toBe('y z');
  });
});

describe('folderScope', () => {
  it('lets in: win over the folder parameter, in:all mean every folder', () => {
    expect(folderScope(parseSearchQuery('x in:sent').filters, 'INBOX')).toEqual({
      scope: 'sent',
      fuzzy: true,
    });
    expect(folderScope(parseSearchQuery('x in:all').filters, 'INBOX')).toEqual({ scope: null, fuzzy: false });
    expect(folderScope([], ' INBOX ')).toEqual({ scope: 'INBOX', fuzzy: false });
    expect(folderScope([], undefined)).toEqual({ scope: null, fuzzy: false });
  });
});
