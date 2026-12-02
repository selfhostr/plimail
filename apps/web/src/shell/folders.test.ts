import { describe, expect, it } from 'vitest';
import { folderCount, folderLabel, folderRole, sidebarFolders } from './folders.ts';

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

  it('counts unread mail on inbox-like folders only', () => {
    expect(folderCount(f('INBOX', '\\Inbox', { unread: 3 }))).toBe(3);
    expect(folderCount(f('Projets', null, { unread: 2 }))).toBe(2);
    expect(folderCount(f('Drafts', '\\Drafts', { unread: 4 }))).toBeNull();
    expect(folderCount(f('INBOX', '\\Inbox', { unread: 0 }))).toBeNull();
  });
});
