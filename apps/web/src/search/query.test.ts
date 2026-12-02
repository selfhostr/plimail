import { describe, expect, it } from 'vitest';
import {
  activeCount,
  buildQuery,
  emptyFilters,
  highlight,
  highlightTerms,
  parseQuery,
  periodOf,
  tokenize,
  withPeriod,
} from './query.ts';

const now = new Date(2026, 11, 2, 15, 0);

describe('parseQuery / buildQuery', () => {
  it('reads every operator the panel has a field for', () => {
    const f = parseQuery(
      'facture from:"Jean Dupont" to:a@b.ch subject:avril has:attachment is:unread is:starred in:Archive after:2026-11-01 before:2026-12-01',
    );
    expect(f).toMatchObject({
      text: 'facture',
      from: 'Jean Dupont',
      to: 'a@b.ch',
      subject: 'avril',
      attachment: true,
      read: 'unread',
      starred: true,
      folder: 'Archive',
      after: '2026-11-01',
      before: '2026-12-01',
      rest: [],
    });
  });

  it('writes them back, quoting what has a space', () => {
    expect(buildQuery({ ...emptyFilters, text: 'x', from: 'Jean Dupont', attachment: true })).toBe(
      'x from:"Jean Dupont" has:attachment',
    );
  });

  it('keeps what the panel cannot express, so editing a field never drops it', () => {
    const f = parseQuery('-from:spam from:a unknown:1 from:b');
    expect(f.from).toBe('a');
    expect(f.rest).toEqual(['-from:spam', 'unknown:1', 'from:b']);
    expect(buildQuery({ ...f, subject: 's' })).toBe('from:a subject:s -from:spam unknown:1 from:b');
  });

  it('round-trips a canonical query', () => {
    const q =
      'bonjour from:a to:b subject:c has:attachment is:read is:starred in:INBOX after:2026-01-01 before:2026-02-01';
    expect(buildQuery(parseQuery(q))).toBe(q);
  });

  it('ignores an unparsable date instead of sending it', () => {
    const f = parseQuery('after:hier');
    expect(f.after).toBe('');
    expect(f.rest).toEqual(['after:hier']);
  });

  it('tokenizes quotes', () => {
    expect(tokenize('a "b c" from:"d e"')).toEqual(['a', '"b c"', 'from:"d e"']);
  });

  it('counts the conditions of the panel', () => {
    expect(activeCount(parseQuery('mots from:a is:unread'))).toBe(2);
  });
});

describe('period', () => {
  it('maps presets to after: and back', () => {
    expect(withPeriod(emptyFilters, '7d', now).after).toBe('2026-11-25');
    expect(withPeriod(emptyFilters, 'today', now).after).toBe('2026-12-02');
    expect(periodOf({ after: '2026-11-02', before: '' }, now)).toBe('30d');
    expect(periodOf({ after: '2026-11-03', before: '' }, now)).toBe('custom');
    expect(periodOf({ after: '2026-11-25', before: '2026-12-01' }, now)).toBe('custom');
    expect(periodOf({ after: '', before: '' }, now)).toBe('any');
  });

  it('clears both bounds for "any"', () => {
    expect(
      withPeriod({ ...emptyFilters, after: '2026-01-01', before: '2026-02-01' }, 'any', now),
    ).toMatchObject({ after: '', before: '' });
  });
});

describe('highlight', () => {
  it('takes the free words and the text operators, not the flags', () => {
    expect(highlightTerms('facture from:"Jean D" -spam has:attachment x')).toEqual(['facture', 'Jean']);
  });

  it('marks matches ignoring case and accents', () => {
    expect(highlight('Étude de Marché', ['etude', 'MARCHE'])).toEqual([
      { text: 'Étude', match: true },
      { text: ' de ', match: false },
      { text: 'Marché', match: true },
    ]);
  });

  it('returns the text whole when nothing matches', () => {
    expect(highlight('rien', ['x1'])).toEqual([{ text: 'rien', match: false }]);
    expect(highlight('rien', [])).toEqual([{ text: 'rien', match: false }]);
  });
});
