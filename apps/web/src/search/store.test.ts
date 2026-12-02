import { beforeEach, describe, expect, it } from 'vitest';
import {
  deleteSearch,
  forgetRecent,
  rememberSearch,
  renameSearch,
  resetSearchStore,
  saveSearch,
} from './store.ts';

const read = () =>
  JSON.parse(localStorage.getItem('plimail.search') ?? '{}') as {
    saved: { id: string; name: string; q: string }[];
    recent: string[];
  };

beforeEach(() => resetSearchStore());

describe('search store', () => {
  it('saves, renames and deletes, and persists each step', () => {
    const a = saveSearch('  Factures ', ' has:attachment facture ');
    expect(read().saved).toEqual([{ id: a.id, name: 'Factures', q: 'has:attachment facture' }]);
    renameSearch(a.id, 'Factures 2026');
    expect(read().saved[0]?.name).toBe('Factures 2026');
    renameSearch(a.id, '   ');
    expect(read().saved[0]?.name).toBe('Factures 2026');
    deleteSearch(a.id);
    expect(read().saved).toEqual([]);
  });

  it('remembers recent searches once each, newest first, eight at most', () => {
    for (const q of ['a1', 'b1', 'a1', '', '  ']) rememberSearch(q);
    expect(read().recent).toEqual(['a1', 'b1']);
    for (let i = 0; i < 10; i++) rememberSearch(`q${i}`);
    expect(read().recent).toHaveLength(8);
    expect(read().recent[0]).toBe('q9');
    forgetRecent();
    expect(read().recent).toEqual([]);
  });
});
