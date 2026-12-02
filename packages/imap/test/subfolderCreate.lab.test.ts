import { connect, labUser } from '@plimail/lab';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureFolderPath, renameFolder, type WithClient } from '../src/index.ts';

// A subfolder made the way the API asks for it: `POST /api/mail/folders` with `parentPath` sends the
// engine "<parentPath>/<name>", and the server's delimiter decides where the levels split. The lab's Dovecot
// uses "/"; a Dovecot with "." as its separator (the classic maildir++ setup) is tested when
// PLIMAIL_LAB_DOT_IMAP_PORT names one, e.g. the lab's dovecot.conf with `separator = .` run on its own port.
const dotPort = process.env.PLIMAIL_LAB_DOT_IMAP_PORT ? Number(process.env.PLIMAIL_LAB_DOT_IMAP_PORT) : null;

const servers = [
  { name: 'Dovecot, delimiter "/"', delimiter: '/', port: undefined as number | undefined },
  ...(dotPort ? [{ name: 'Dovecot, delimiter "."', delimiter: '.', port: dotPort }] : []),
];

describe.each(servers)('subfolders on $name', ({ delimiter, port }) => {
  const lease = labUser('subfolder');
  const withClient: WithClient = async (_account, fn) => {
    const client = await connect({ user: lease.user, port });
    try {
      return await fn(client);
    } finally {
      await client.logout().catch(() => {});
    }
  };
  const listed = () => withClient('a', async (client) => (await client.list()).map((m) => m.path).sort());

  afterAll(async () => {
    await withClient('a', async (client) => {
      for (const box of (await client.list()).sort((a, b) => b.path.length - a.path.length)) {
        if (box.path !== 'INBOX' && box.path.startsWith(`INBOX${delimiter}`))
          await client.mailboxDelete(box.path).catch(() => {});
      }
    });
    if (port === undefined) await lease.dispose();
  });

  it('creates a folder inside INBOX, then one inside that, from "/"-joined API paths', async () => {
    const d = delimiter;
    expect(await ensureFolderPath(withClient, 'a', 'INBOX/Projects')).toEqual({
      path: `INBOX${d}Projects`,
      created: true,
    });
    // the front sends the parent as the server lists it, so on a "." server it holds dots
    expect(await ensureFolderPath(withClient, 'a', `INBOX${d}Projects/2026`)).toEqual({
      path: `INBOX${d}Projects${d}2026`,
      created: true,
    });
    expect(await ensureFolderPath(withClient, 'a', 'INBOX/Projects')).toEqual({
      path: `INBOX${d}Projects`,
      created: false,
    });
    expect(await listed()).toEqual(
      expect.arrayContaining([`INBOX${d}Projects`, `INBOX${d}Projects${d}2026`]),
    );
  });

  it('renames a subfolder by its last level, the subtree following', async () => {
    const d = delimiter;
    await ensureFolderPath(withClient, 'a', 'INBOX/Old/Child');
    expect(await renameFolder(withClient, 'a', `INBOX${d}Old`, `INBOX${d}New`)).toBe(`INBOX${d}New`);
    const paths = await listed();
    expect(paths).toEqual(expect.arrayContaining([`INBOX${d}New`, `INBOX${d}New${d}Child`]));
    expect(paths).not.toContain(`INBOX${d}Old`);
  });
});
