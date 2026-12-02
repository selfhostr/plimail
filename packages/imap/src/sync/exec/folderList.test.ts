import { describe, expect, it, vi } from 'vitest';
import { folderEntry, syncFolderList, withInbox } from './folderList.ts';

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

describe('syncFolderList timeout (INV-18)', () => {
  it('gives up on a LIST that never answers, closes the connection and answers null', async () => {
    const client = { list: () => new Promise(() => {}), close: vi.fn() };
    const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
    const deps = {
      db: {} as never,
      withClient: async (_id: string, fn: (c: never) => Promise<unknown>) => fn(client as never),
      log,
      emit: vi.fn(),
      folderListTimeoutMs: 20,
    };
    expect(await syncFolderList(deps as never, 'acc')).toBeNull();
    expect(client.close).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalled();
    expect(deps.emit).not.toHaveBeenCalled();
  });
});
