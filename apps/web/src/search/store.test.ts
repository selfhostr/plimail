import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { forgetRecent, rememberSearch, resetSearchStore, useRecentSearches } from './store.ts';

const read = () => JSON.parse(localStorage.getItem('plimail.searches.u1') ?? '[]') as string[];

beforeEach(() => {
  localStorage.clear();
  resetSearchStore();
});

describe('recent searches', () => {
  it('remembers each once, newest first, eight at most, and persists', () => {
    for (const q of ['a1', 'b1', 'a1', '', '  ']) rememberSearch('u1', q);
    expect(read()).toEqual(['a1', 'b1']);
    for (let i = 0; i < 10; i++) rememberSearch('u1', `q${i}`);
    expect(read()).toHaveLength(8);
    expect(read()[0]).toBe('q9');
    forgetRecent('u1');
    expect(read()).toEqual([]);
  });

  it('is one list per user: the next one of this browser has none of it', () => {
    rememberSearch('u1', 'salaire');
    const { result, rerender } = renderHook(({ user }) => useRecentSearches(user), {
      initialProps: { user: 'u1' },
    });
    expect(result.current).toEqual(['salaire']);
    rerender({ user: 'u2' });
    expect(result.current).toEqual([]);
    rememberSearch(undefined, 'personne');
    expect(Object.keys(localStorage)).toEqual(['plimail.searches.u1']);
  });
});
