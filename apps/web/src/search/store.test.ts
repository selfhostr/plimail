import { beforeEach, describe, expect, it } from 'vitest';
import { forgetRecent, rememberSearch, resetSearchStore } from './store.ts';

const read = () => JSON.parse(localStorage.getItem('plimail.search.recent') ?? '[]') as string[];

beforeEach(() => resetSearchStore());

describe('recent searches', () => {
  it('remembers each once, newest first, eight at most, and persists', () => {
    for (const q of ['a1', 'b1', 'a1', '', '  ']) rememberSearch(q);
    expect(read()).toEqual(['a1', 'b1']);
    for (let i = 0; i < 10; i++) rememberSearch(`q${i}`);
    expect(read()).toHaveLength(8);
    expect(read()[0]).toBe('q9');
    forgetRecent();
    expect(read()).toEqual([]);
  });
});
