import type { ImapFlow } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { deleteFolder, ensureFolder, ensureFolderPath, renameFolder } from './folders.ts';

type Listed = { path: string; delimiter: string | undefined };

/** Just enough of imapflow for the folder commands; it records what was sent. */
function fake(listed: Listed[], onCreate?: (segments: string[]) => never) {
  const calls: string[] = [];
  const client = {
    async list() {
      return listed;
    },
    async mailboxCreate(path: string | string[]) {
      const segments = Array.isArray(path) ? path : [path];
      calls.push(`create ${JSON.stringify(segments)}`);
      onCreate?.(segments);
      return { path: segments.join(listed[0]?.delimiter ?? ''), created: true };
    },
    async mailboxRename(from: string, to: string) {
      calls.push(`rename ${from} ${to}`);
      return { newPath: to };
    },
    async mailboxDelete(path: string) {
      calls.push(`delete ${path}`);
    },
  };
  return { calls, withClient: async <T>(_a: string, fn: (c: ImapFlow) => Promise<T>) => fn(client as never) };
}

const exists = (): never => {
  throw Object.assign(new Error('Command failed'), { serverResponseCode: 'ALREADYEXISTS' });
};

describe('ensureFolder names', () => {
  it('refuses a segment that holds the delimiter: it would make a different hierarchy', async () => {
    const { calls, withClient } = fake([{ path: 'INBOX', delimiter: '.' }]);
    await expect(ensureFolder(withClient, 'a', 'v1.2')).rejects.toMatchObject({ code: 'bad_name' });
    await expect(ensureFolder(withClient, 'a', ['Clients', 'v1.2'])).rejects.toMatchObject({
      code: 'bad_name',
    });
    expect(calls).toEqual([]);
  });

  it('accepts a dot, an ampersand, quotes, emoji and CJK where the delimiter is a slash', async () => {
    const names = ['v1.2', 'A&B', 'say "hi"', '🎉', '日本語'];
    for (const name of names) {
      const { withClient } = fake([{ path: 'INBOX', delimiter: '/' }]);
      expect((await ensureFolder(withClient, 'a', name)).path).toBe(name);
    }
    const { withClient } = fake([{ path: 'INBOX', delimiter: '/' }]);
    await expect(ensureFolder(withClient, 'a', 'a/b')).rejects.toMatchObject({ code: 'bad_name' });
  });

  it('refuses empty segments and control characters', async () => {
    const { calls, withClient } = fake([{ path: 'INBOX', delimiter: '/' }]);
    await expect(ensureFolder(withClient, 'a', '')).rejects.toMatchObject({ code: 'bad_name' });
    await expect(ensureFolder(withClient, 'a', ['a', ''])).rejects.toMatchObject({ code: 'bad_name' });
    await expect(ensureFolder(withClient, 'a', 'a\r\nb')).rejects.toMatchObject({ code: 'bad_name' });
    await expect(ensureFolder(withClient, 'a', [])).rejects.toMatchObject({ code: 'bad_name' });
    expect(calls).toEqual([]);
  });

  it('on a server with no delimiter (NIL) makes a flat folder and refuses a nested one', async () => {
    const { calls, withClient } = fake([{ path: 'INBOX', delimiter: undefined }]);
    expect((await ensureFolder(withClient, 'a', 'Flat/ok.name')).path).toBe('Flat/ok.name');
    await expect(ensureFolder(withClient, 'a', ['A', 'B'])).rejects.toMatchObject({ code: 'no_hierarchy' });
    expect(calls).toEqual(['create ["Flat/ok.name"]']);
  });

  it('answers an existing folder with the path the server uses, the exact spelling first', async () => {
    const listed = [
      { path: 'INBOX', delimiter: '/' },
      { path: 'Cases', delimiter: '/' },
      { path: 'cases', delimiter: '/' },
    ];
    expect(await ensureFolder(fake(listed, exists).withClient, 'a', 'cases')).toEqual({
      path: 'cases',
      created: false,
    });
    expect(await ensureFolder(fake(listed, exists).withClient, 'a', 'Cases')).toEqual({
      path: 'Cases',
      created: false,
    });
    const insensitive = [
      { path: 'INBOX', delimiter: '.' },
      { path: 'Work.Plans', delimiter: '.' },
    ];
    expect(await ensureFolder(fake(insensitive, exists).withClient, 'a', ['work', 'plans'])).toEqual({
      path: 'Work.Plans',
      created: false,
    });
  });
});

describe('ensureFolderPath, the path the API asks for (parentPath + "/" + name)', () => {
  it('makes a subfolder of INBOX where the delimiter is a slash', async () => {
    const { calls, withClient } = fake([{ path: 'INBOX', delimiter: '/' }]);
    expect(await ensureFolderPath(withClient, 'a', 'INBOX/Projects')).toEqual({
      path: 'INBOX/Projects',
      created: true,
    });
    expect(calls).toEqual(['create ["INBOX","Projects"]']);
  });

  it('joins the levels with the server delimiter where it is a dot, a dotted parent keeping its levels', async () => {
    const { calls, withClient } = fake([{ path: 'INBOX', delimiter: '.' }]);
    expect((await ensureFolderPath(withClient, 'a', 'INBOX/Projects')).path).toBe('INBOX.Projects');
    expect((await ensureFolderPath(withClient, 'a', 'INBOX.Work/2026')).path).toBe('INBOX.Work.2026');
    expect((await ensureFolderPath(withClient, 'a', 'Top')).path).toBe('Top');
    expect(calls).toEqual([
      'create ["INBOX","Projects"]',
      'create ["INBOX","Work","2026"]',
      'create ["Top"]',
    ]);
  });

  it('refuses a nested path on a server with no hierarchy, and empty levels', async () => {
    const flat = fake([{ path: 'INBOX', delimiter: undefined }]);
    await expect(ensureFolderPath(flat.withClient, 'a', 'INBOX/X')).rejects.toMatchObject({
      code: 'no_hierarchy',
    });
    expect((await ensureFolderPath(flat.withClient, 'a', 'ok.name')).path).toBe('ok.name');
    const dotted = fake([{ path: 'INBOX', delimiter: '.' }]);
    await expect(ensureFolderPath(dotted.withClient, 'a', 'INBOX/x.')).rejects.toMatchObject({
      code: 'bad_name',
    });
    expect(dotted.calls).toEqual([]);
  });
});

describe('renameFolder and deleteFolder', () => {
  it('never rename or delete INBOX, whatever its case, and never an empty name', async () => {
    const { calls, withClient } = fake([{ path: 'INBOX', delimiter: '/' }]);
    for (const bad of ['INBOX', 'inbox', 'Inbox']) {
      await expect(renameFolder(withClient, 'a', bad, 'Elsewhere')).rejects.toMatchObject({
        code: 'bad_name',
      });
      await expect(renameFolder(withClient, 'a', 'Elsewhere', bad)).rejects.toMatchObject({
        code: 'bad_name',
      });
      await expect(deleteFolder(withClient, 'a', bad)).rejects.toMatchObject({ code: 'bad_name' });
    }
    await expect(renameFolder(withClient, 'a', '', 'x')).rejects.toMatchObject({ code: 'bad_name' });
    await expect(deleteFolder(withClient, 'a', '')).rejects.toMatchObject({ code: 'bad_name' });
    expect(calls).toEqual([]);
  });

  it('never moves a folder into its own subtree, nor onto a folder the server already lists', async () => {
    const { calls, withClient } = fake([
      { path: 'INBOX', delimiter: '.' },
      { path: 'INBOX.Work', delimiter: '.' },
      { path: 'INBOX.Work.Clients', delimiter: '.' },
      { path: 'INBOX.Old', delimiter: '.' },
      { path: 'INBOX.Old.Clients', delimiter: '.' },
    ]);
    await expect(
      renameFolder(withClient, 'a', 'INBOX.Work', 'INBOX.Work.Clients.Work'),
    ).rejects.toMatchObject({ code: 'into_itself' });
    await expect(
      renameFolder(withClient, 'a', 'INBOX.Work.Clients', 'INBOX.Old.Clients'),
    ).rejects.toMatchObject({ code: 'exists' });
    expect(calls).toEqual([]);
    // A sibling whose name merely starts with the same letters is not a subfolder.
    expect(await renameFolder(withClient, 'a', 'INBOX.Work', 'INBOX.Workshop')).toBe('INBOX.Workshop');
    expect(await renameFolder(withClient, 'a', 'INBOX.Work.Clients', 'INBOX.Old.Clients 2')).toBe(
      'INBOX.Old.Clients 2',
    );
    expect(calls).toEqual([
      'rename INBOX.Work INBOX.Workshop',
      'rename INBOX.Work.Clients INBOX.Old.Clients 2',
    ]);
  });

  it('sends the exact paths for an ordinary rename and delete', async () => {
    const { calls, withClient } = fake([{ path: 'INBOX', delimiter: '/' }]);
    expect(await renameFolder(withClient, 'a', 'Café/Kids', 'Café 2/Kids')).toBe('Café 2/Kids');
    await deleteFolder(withClient, 'a', 'Inbox sub');
    expect(calls).toEqual(['rename Café/Kids Café 2/Kids', 'delete Inbox sub']);
  });
});
