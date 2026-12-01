import { describe, expect, it } from 'vitest';
import { folderEntry, withInbox } from './folderList.ts';

describe('folder list', () => {
  it('marks \\Noselect and \\NonExistent folders as not selectable', () => {
    const base = { path: 'A', name: 'A', delimiter: '/', specialUse: undefined };
    expect(folderEntry({ ...base, flags: new Set(['\\Noselect']) }).noSelect).toBe(true);
    expect(folderEntry({ ...base, flags: new Set(['\\NonExistent']) }).noSelect).toBe(true);
    expect(folderEntry({ ...base, flags: new Set(['\\HasChildren']), specialUse: '\\Sent' })).toEqual({
      path: 'A',
      name: 'A',
      delimiter: '/',
      specialUse: '\\Sent',
      noSelect: false,
    });
  });

  it('adds INBOX when the LIST left it out, with the server delimiter', () => {
    const listed = [{ path: 'Work', name: 'Work', delimiter: '.', specialUse: null, noSelect: false }];
    expect(withInbox(listed).map((f) => [f.path, f.delimiter])).toEqual([
      ['Work', '.'],
      ['INBOX', '.'],
    ]);
    expect(withInbox([]).map((f) => [f.path, f.delimiter])).toEqual([['INBOX', '/']]);
    expect(withInbox([{ ...listed[0], path: 'INBOX', name: 'INBOX' } as never])).toHaveLength(1);
  });
});
