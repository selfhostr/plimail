import { describe, expect, it } from 'vitest';
import {
  ancestorsOf,
  folderCount,
  folderCountUnconfirmed,
  folderLabel,
  folderRole,
  folderTree,
  isPromotionsFolder,
  sidebarFolders,
} from './folders.ts';

const f = (
  path: string,
  special_use: string | null,
  extra: { no_select?: boolean; unread?: number } = {},
) => ({
  path,
  name: path.split('/').at(-1) ?? path,
  special_use,
  no_select: extra.no_select ?? false,
  unread_count: extra.unread ?? 0,
});

describe('folders', () => {
  it('recognises INBOX by path and the others by special-use, case-insensitively', () => {
    expect(folderRole(f('Inbox', null))).toBe('inbox');
    expect(folderRole(f('Gesendet', '\\Sent'))).toBe('sent');
    expect(folderRole(f('Spam', '\\JUNK'))).toBe('junk');
    expect(folderRole(f('Projets', null))).toBe('other');
  });

  it('names special folders in French and keeps the server name of the others', () => {
    expect(folderLabel(f('INBOX', '\\Inbox'))).toBe('Réception');
    expect(folderLabel(f('[Gmail]/Corbeille', '\\Trash'))).toBe('Corbeille');
    expect(folderLabel(f('Projets/2026', null))).toBe('2026');
  });

  it('orders special folders first, then the others by path, and drops non-selectable ones', () => {
    const list = [
      f('Zeta', null),
      f('Trash', '\\Trash'),
      f('[Gmail]', null, { no_select: true }),
      f('Alpha', null),
      f('INBOX', '\\Inbox'),
      f('Sent', '\\Sent'),
      f('Old Sent', '\\Sent'),
      f('Archive', '\\Archive'),
      f('Drafts', '\\Drafts'),
    ];
    expect(sidebarFolders(list).map((x) => x.path)).toEqual([
      'INBOX',
      'Sent',
      'Drafts',
      'Archive',
      'Trash',
      'Alpha',
      'Old Sent',
      'Zeta',
    ]);
  });

  it('puts a Promotions folder, in any case and also under INBOX, right after the special ones', () => {
    const list = [f('Alpha', null), f('Trash', '\\Trash'), f('promotions', null), f('INBOX', null)];
    expect(sidebarFolders(list).map((x) => x.path)).toEqual(['INBOX', 'Trash', 'promotions', 'Alpha']);
    expect(isPromotionsFolder(f('INBOX.Promotions', null))).toBe(true);
    expect(isPromotionsFolder(f('Work/Promotions', null))).toBe(false);
    expect(isPromotionsFolder(f('Promotions', '\\Junk'))).toBe(false);
  });

  it('counts unread mail on inbox-like folders only', () => {
    expect(folderCount(f('INBOX', '\\Inbox', { unread: 3 }))).toBe(3);
    expect(folderCount(f('Projets', null, { unread: 2 }))).toBe(2);
    expect(folderCount(f('Drafts', '\\Drafts', { unread: 4 }))).toBeNull();
    expect(folderCount(f('INBOX', '\\Inbox', { unread: 0 }))).toBeNull();
  });

  it('marks a count the server has not confirmed lately as unconfirmed, never as the current number', () => {
    expect(folderCountUnconfirmed({ counts_stale: true })).toMatch(/serveur/);
    expect(folderCountUnconfirmed({ counts_stale: false })).toBeUndefined();
  });
});

describe('folderTree', () => {
  const g = (
    path: string,
    delimiter: string | null,
    extra: { no_select?: boolean; special_use?: string } = {},
  ) => ({
    path,
    name: path,
    delimiter,
    special_use: extra.special_use ?? null,
    no_select: extra.no_select ?? false,
  });
  const shape = (rows: { folder: { path: string }; depth: number; expandable: boolean }[]) =>
    rows.map((r) => `${r.depth}${r.expandable ? '+' : ' '}${r.folder.path}`);

  it('nests by the delimiter the server reports and keeps specials on top', () => {
    const list = [
      g('Projets/Rénovation', '/'),
      g('Projets', '/'),
      g('Projets/Copropriété', '/'),
      g('Sent', '/', { special_use: '\\Sent' }),
      g('INBOX', '/', { special_use: '\\Inbox' }),
    ];
    expect(shape(folderTree(list, new Set()))).toEqual([
      '0 INBOX',
      '0 Sent',
      '0+Projets',
      '1 Projets/Copropriété',
      '1 Projets/Rénovation',
    ]);
  });

  it('works with a dot delimiter and hides the children of a collapsed folder', () => {
    const list = [g('Projets', '.'), g('Projets.Copro', '.'), g('Projets.Copro.2026', '.')];
    expect(shape(folderTree(list, new Set(['Projets'])))).toEqual(['0+Projets']);
    expect(shape(folderTree(list, new Set()))).toEqual([
      '0+Projets',
      '1+Projets.Copro',
      '2 Projets.Copro.2026',
    ]);
  });

  it('hides everything under a folded folder, at every level', () => {
    const list = [g('A', '/'), g('A/b', '/'), g('A/b/c', '/'), g('A/b/d', '/'), g('A/e', '/')];
    expect(shape(folderTree(list, new Set(['A'])))).toEqual(['0+A']);
    expect(shape(folderTree(list, new Set(['A/b'])))).toEqual(['0+A', '1+A/b', '1 A/e']);
    // Unfolding A shows A/b as it was left: still folded.
    expect(shape(folderTree(list, new Set(['A', 'A/b'])))).toEqual(['0+A']);
  });

  it('keeps an unselectable parent as a row only when something selectable is under it', () => {
    const list = [g('Vide', '/', { no_select: true }), g('A', '/', { no_select: true }), g('A/b', '/')];
    expect(shape(folderTree(list, new Set()))).toEqual(['0+A', '1 A/b']);
  });

  it('does not nest when the server reports no delimiter', () => {
    expect(shape(folderTree([g('A', null), g('A/b', null)], new Set()))).toEqual(['0 A', '0 A/b']);
  });

  it('gives each row its parent, the key of its group of siblings', () => {
    const list = [g('INBOX', '/', { special_use: '\\Inbox' }), g('A', '/'), g('A/b', '/'), g('A/b/c', '/')];
    expect(folderTree(list, new Set()).map((r) => [r.folder.path, r.parent])).toEqual([
      ['INBOX', null],
      ['A', null],
      ['A/b', 'A'],
      ['A/b/c', 'A/b'],
    ]);
  });

  it('puts the siblings the user ordered first, in that order, specials included, the others after as before', () => {
    const list = [
      g('INBOX', '/', { special_use: '\\Inbox' }),
      g('Sent', '/', { special_use: '\\Sent' }),
      g('Archive', '/', { special_use: '\\Archive' }),
      g('Archive/2025', '/'),
      g('Archive/2026', '/'),
      g('Archive/2024', '/'),
      g('Zeta', '/'),
      g('Alpha', '/'),
    ];
    const order = ['Zeta', 'Archive', 'INBOX', 'Archive/2026', 'Archive/2024', 'Gone'];
    expect(shape(folderTree(list, new Set(), order))).toEqual([
      '0 Zeta',
      '0+Archive',
      '1 Archive/2026',
      '1 Archive/2024',
      '1 Archive/2025',
      '0 INBOX',
      '0 Sent',
      '0 Alpha',
    ]);
  });

  it('lists the ancestors of the current folder', () => {
    const list = [g('A', '/'), g('A/b', '/'), g('A/b/c', '/')];
    expect([...ancestorsOf('A/b/c', list)].sort()).toEqual(['A', 'A/b']);
  });
});
