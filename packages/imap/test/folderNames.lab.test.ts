import { createDb } from '@plimail/core';
import { connect, labUser } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appendMessage,
  deleteFolder,
  ensureFolder,
  type FolderSyncOptions,
  renameFolder,
  type SyncDeps,
  syncFolder,
  syncFolderList,
  type WithClient,
} from '../src/index.ts';

// Folder names and hierarchies as a user can make them, against a real Dovecot (delimiter "/", UTF8=ACCEPT
// negotiated by imapflow, which falls back to modified UTF-7 on a server without it). The mailbox is this
// file's own and every folder a test makes is deleted at its end.
const lease = labUser('foldernames');
const USER = lease.user;
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const withClient: WithClient = async (_account, fn) => {
  const client = await connect({ user: USER });
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
};

const LAB_SPECIAL = ['Drafts', 'Sent', 'Trash', 'Junk', 'Archive'];

const fast: FolderSyncOptions = {
  backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 },
};

const mail = (id: string, subject: string) =>
  Buffer.from(
    `Message-ID: <${id}@lab.test>\r\nFrom: Other <other@lab.test>\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`,
  );

// Each is one folder name segment: "/" is the server's hierarchy delimiter here, so it cannot sit inside one,
// and this Dovecot (maildir++) refuses "." in a name (the unit tests cover dotted names).
const AWKWARD = [
  'A&B',
  'Tom & Jerry &- &amp;',
  '  spaced   out  ',
  'He said "hi"',
  "O'Brien",
  'Café ☕',
  '日本語メール',
  '🎉 Party 🎉',
  '100% [draft] {x} (y)',
  'back\\slash',
  'Envoyés',
];

describe.skipIf(!url)('folder names and hierarchies on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const deps: SyncDeps = { db, withClient, log: silent, emit: () => {} };
  let accountId = '';
  let reader: ImapFlow;
  const made = new Set<string>();

  const serverPaths = async () => (await reader.list()).map((m) => m.path);
  const cachedFolders = async () =>
    (await db.selectFrom('folders').select('path').where('account_id', '=', accountId).execute()).map(
      (r) => r.path,
    );
  const cachedSubjects = async (path: string) =>
    (
      await db
        .selectFrom('messages')
        .select('subject')
        .where('account_id', '=', accountId)
        .where('folder', '=', path)
        .execute()
    )
      .map((r) => r.subject)
      .sort();
  async function make(name: string | string[]): Promise<string> {
    const { path } = await ensureFolder(withClient, accountId, name);
    made.add(path);
    return path;
  }

  beforeAll(async () => {
    reader = await connect({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('foldernames-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'fn', 'fn@lab.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });

  afterAll(async () => {
    await reader?.logout().catch(() => {});
    await lease.dispose();
    await pool.end();
  });

  it('creates, lists, syncs and fills folders whose names are awkward', async () => {
    for (const [i, name] of AWKWARD.entries()) {
      const path = await make(name).catch((e) => {
        throw new Error(`${name}: ${e.responseText ?? e.message}`);
      });
      expect(path, name).toBe(name);
      await appendMessage(withClient, accountId, path, mail(`awk${i}`, `mail ${i}`));
    }
    const list = await syncFolderList(deps, accountId);
    expect(list).not.toBeNull();
    expect(await serverPaths()).toEqual(expect.arrayContaining(AWKWARD));
    expect(await cachedFolders()).toEqual(expect.arrayContaining(AWKWARD));
    for (const [i, name] of AWKWARD.entries()) {
      const res = await syncFolder(deps, accountId, name, fast);
      expect(res, name).toMatchObject({ complete: true });
      expect(await cachedSubjects(name), name).toEqual([`mail ${i}`]);
    }
  });

  it('keeps two folders whose names differ only by case apart', async () => {
    const upper = await make('Cases');
    const lower = await make('cases');
    expect([upper, lower]).toEqual(['Cases', 'cases']);
    await appendMessage(withClient, accountId, upper, mail('case-u', 'upper'));
    await appendMessage(withClient, accountId, lower, mail('case-l', 'lower'));
    await syncFolderList(deps, accountId);
    await syncFolder(deps, accountId, upper, fast);
    await syncFolder(deps, accountId, lower, fast);
    expect(await cachedSubjects(upper)).toEqual(['upper']);
    expect(await cachedSubjects(lower)).toEqual(['lower']);
    // ensuring the name again answers with the folder that has exactly that name
    expect((await ensureFolder(withClient, accountId, 'cases')).path).toBe('cases');
    expect((await ensureFolder(withClient, accountId, 'Cases')).path).toBe('Cases');
  });

  it('handles a very deep hierarchy', async () => {
    const segments = Array.from({ length: 14 }, (_, i) => `level${i} é`);
    const leaf = await make(segments);
    expect(leaf).toBe(segments.join('/'));
    await appendMessage(withClient, accountId, leaf, mail('deep', 'deep'));
    await syncFolderList(deps, accountId);
    expect(await cachedFolders()).toContain(leaf);
    await syncFolder(deps, accountId, leaf, fast);
    expect(await cachedSubjects(leaf)).toEqual(['deep']);
  });

  it('renames a parent with children: old paths go, new paths come, nothing is mixed', async () => {
    const child = await make(['Parent ü', 'Kid', 'Grandkid']);
    const parent = 'Parent ü';
    await appendMessage(withClient, accountId, child, mail('kid', 'kid mail'));
    await syncFolderList(deps, accountId);
    await syncFolder(deps, accountId, child, fast);
    expect(await cachedSubjects(child)).toEqual(['kid mail']);

    const newName = await renameFolder(withClient, accountId, parent, 'Renamed 日本');
    expect(newName).toBe('Renamed 日本');
    made.delete(child);
    made.add('Renamed 日本/Kid/Grandkid');
    const list = await syncFolderList(deps, accountId);
    expect(list?.pruned).toEqual(expect.arrayContaining([child, parent, 'Parent ü/Kid']));
    const paths = await cachedFolders();
    expect(paths).toEqual(expect.arrayContaining(['Renamed 日本', 'Renamed 日本/Kid/Grandkid']));
    expect(paths).not.toContain(child);
    expect(await cachedSubjects(child)).toEqual([]);
    await syncFolder(deps, accountId, 'Renamed 日本/Kid/Grandkid', fast);
    expect(await cachedSubjects('Renamed 日本/Kid/Grandkid')).toEqual(['kid mail']);
  });

  it('a folder deleted and made again under the same name does not mix old and new mail', async () => {
    const path = await make('Phoenix');
    await appendMessage(withClient, accountId, path, mail('old1', 'old one'));
    await appendMessage(withClient, accountId, path, mail('old2', 'old two'));
    await syncFolderList(deps, accountId);
    await syncFolder(deps, accountId, path, fast);
    expect(await cachedSubjects(path)).toEqual(['old one', 'old two']);
    const before = await db
      .selectFrom('folders')
      .select('uid_validity')
      .where('account_id', '=', accountId)
      .where('path', '=', path)
      .executeTakeFirstOrThrow();

    // gone and back between two syncs, with no folder list in between: only UIDVALIDITY tells
    await deleteFolder(withClient, accountId, path);
    await new Promise((r) => setTimeout(r, 1100)); // Dovecot derives UIDVALIDITY from the creation time
    await make('Phoenix');
    await appendMessage(withClient, accountId, path, mail('new1', 'new one'));
    const res = await syncFolder(deps, accountId, path, fast);
    expect(res).toMatchObject({ complete: true });
    expect(await cachedSubjects(path)).toEqual(['new one']);
    const after = await db
      .selectFrom('folders')
      .select('uid_validity')
      .where('account_id', '=', accountId)
      .where('path', '=', path)
      .executeTakeFirstOrThrow();
    expect(after.uid_validity).not.toBe(before.uid_validity);

    // and once more through the folder list: a list that no longer has it drops the cache
    await deleteFolder(withClient, accountId, path);
    const list = await syncFolderList(deps, accountId);
    expect(list?.pruned).toContain(path);
    expect(await cachedSubjects(path)).toEqual([]);
    made.delete(path);
  });

  it('every folder this file made is deleted', async () => {
    for (const path of [...made].sort((a, b) => b.length - a.length))
      await deleteFolder(withClient, accountId, path);
    const left = (await serverPaths()).filter((p) => p !== 'INBOX');
    expect(left.filter((p) => !LAB_SPECIAL.includes(p))).toEqual([]);
  });
});
