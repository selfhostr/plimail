import { describe, expect, it } from 'vitest';
import { contactLookup, operatorChoices, recentChoices, replaceLast, splitLast } from './suggest.ts';

describe('suggestions', () => {
  it('splits the word being typed', () => {
    expect(splitLast('facture fr')).toEqual({ head: 'facture ', token: 'fr' });
    expect(splitLast('facture ')).toEqual({ head: 'facture ', token: '' });
    expect(splitLast('from:"Jean D')).toEqual({ head: '', token: 'from:"Jean D' });
  });

  it('offers operators for a prefix, not for a finished one or a value', () => {
    expect(operatorChoices('x fr')).toEqual(['from:']);
    expect(operatorChoices('is')).toEqual(['is:unread', 'is:starred']);
    expect(operatorChoices('from:')).toEqual([]);
    expect(operatorChoices('has:attachment')).toEqual([]);
    expect(operatorChoices('')).toEqual([]);
  });

  it('replaces the last word, leaving a colon open for a value', () => {
    expect(replaceLast('x fr', 'from:')).toBe('x from:');
    expect(replaceLast('x is', 'is:unread')).toBe('x is:unread ');
  });

  it('looks contacts up after from:, to: or a bare word of two letters', () => {
    expect(contactLookup('from:ma')).toEqual({ op: 'from', term: 'ma' });
    expect(contactLookup('x to:"Jean D')).toEqual({ op: 'to', term: 'Jean D' });
    expect(contactLookup('from:m')).toBeNull();
    expect(contactLookup('jean')).toEqual({ op: 'from', term: 'jean' });
    expect(contactLookup('subject:abc')).toBeNull();
    expect(contactLookup('-abc')).toBeNull();
  });

  it('keeps the recent searches that start with what is typed', () => {
    expect(recentChoices('', ['a', 'b'])).toEqual(['a', 'b']);
    expect(recentChoices('fa', ['facture', 'banque', 'fa'])).toEqual(['facture']);
  });
});
