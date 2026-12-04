import { describe, expect, it } from 'vitest';
import { currentParent, moveCheck, movedPath, subfolderCount } from './folderMove.ts';

const f = (path: string, special_use: string | null = null, delimiter: string | null = '/') => ({
  path,
  delimiter,
  special_use,
});

const list = [
  f('INBOX', '\\Inbox'),
  f('Trash', '\\Trash'),
  f('Work'),
  f('Work/Clients'),
  f('Work/Clients/2026'),
  f('Workshop'),
  f('Old'),
  f('Old/Clients'),
];

const at = (path: string) => list.find((x) => x.path === path) ?? f(path);

describe('moveCheck', () => {
  it('lets a folder go under another one or to the top, with its last level', () => {
    expect(moveCheck(list, at('Work/Clients/2026'), 'Workshop')).toBe('ok');
    expect(movedPath(list, at('Work/Clients/2026'), 'Workshop')).toBe('Workshop/2026');
    expect(moveCheck(list, at('Work/Clients/2026'), null)).toBe('ok');
    expect(movedPath(list, at('Work/Clients/2026'), null)).toBe('2026');
    // INBOX can hold subfolders.
    expect(moveCheck(list, at('Workshop'), 'INBOX')).toBe('ok');
  });

  it('refuses special folders, a move into itself or its subtree, a taken name, and a no-op', () => {
    expect(moveCheck(list, at('Trash'), 'Work')).toBe('protected');
    expect(moveCheck(list, at('INBOX'), 'Work')).toBe('protected');
    expect(moveCheck(list, at('Work'), 'Work')).toBe('into_itself');
    expect(moveCheck(list, at('Work'), 'Work/Clients/2026')).toBe('into_itself');
    // Only a real subfolder: "Workshop" merely starts with the same letters.
    expect(moveCheck(list, at('Work'), 'Workshop')).toBe('ok');
    expect(moveCheck(list, at('Work/Clients'), 'Old')).toBe('exists');
    expect(moveCheck(list, at('Work/Clients'), 'Work')).toBe('same');
    expect(moveCheck(list, at('Work'), null)).toBe('same');
    expect(moveCheck([f('INBOX', '\\Inbox'), f('X/inbox')], f('X/inbox'), null)).toBe('exists');
  });

  it('knows the top of a server that keeps every folder under INBOX', () => {
    const dotted = [f('INBOX', null, '.'), f('INBOX.Work', null, '.'), f('INBOX.Work.Clients', null, '.')];
    const clients = dotted[2] as ReturnType<typeof f>;
    expect(movedPath(dotted, clients, null)).toBe('INBOX.Clients');
    expect(currentParent(dotted, dotted[1] as ReturnType<typeof f>)).toBe(null);
    expect(currentParent(dotted, clients)).toBe('INBOX.Work');
  });

  it('counts the subfolders at every depth', () => {
    expect(subfolderCount(list, at('Work'))).toBe(2);
    expect(subfolderCount(list, at('Workshop'))).toBe(0);
  });
});
