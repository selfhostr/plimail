import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCollapsedFolders } from './collapsed.ts';

const stored = () => JSON.parse(localStorage.getItem('plimail.folders.collapsed') ?? '[]');

beforeEach(() => localStorage.clear());

describe('useCollapsedFolders', () => {
  it('keeps the folds of every account: a fold in one tree never undoes a fold made in another', () => {
    // Each open account has its own tree, so its own hook.
    const perso = renderHook(() => useCollapsedFolders());
    const asso = renderHook(() => useCollapsedFolders());
    act(() => perso.result.current.toggle('perso:Projets'));
    act(() => asso.result.current.toggle('asso:Archive'));
    expect(stored().sort()).toEqual(['asso:Archive', 'perso:Projets']);
    expect([...perso.result.current.collapsed].sort()).toEqual(['asso:Archive', 'perso:Projets']);
    act(() => perso.result.current.toggle('perso:Projets'));
    expect(stored()).toEqual(['asso:Archive']);
  });
});
