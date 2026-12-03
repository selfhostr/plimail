import { applyCoreMigrations, createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine } from '../src/index.ts';

// A folder the user left out of the sync (`folder_sync_exclusions`, PUT /api/accounts/:id/synced-folders):
// the walk of a new account, an on-demand sync and the STATUS scheduler leave it alone, its folder row stays,
// and it is synced again once taken back in. A mailbox user of its own, two folders of its own.
const lease = labUser('syncsel');
const USER = lease.user;
const KEY = '0123456789abcdef'.repeat(4);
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

const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test`;
const mail = (subject: string) =>
  `Message-ID: <${unique()}>\r\nFrom: other@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nhello ${subject}\r\n`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!url)('folders left out of the sync, on Dovecot and Postgres', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const keep = `Keep-${Date.now()}`;
  const skip = `Skip-${Date.now()}`;
  let accountId = '';
  let other: OtherClient;
  let engine: ImapMailEngine;

  const rowsIn = async (folder: string): Promise<number> =>
    (
      await pool.query('SELECT count(*)::int AS n FROM messages WHERE account_id = $1 AND folder = $2', [
        accountId,
        folder,
      ])
    ).rows[0].n;
  const folderRow = async (path: string): Promise<boolean> =>
    (await pool.query('SELECT 1 FROM folders WHERE account_id = $1 AND path = $2', [accountId, path]))
      .rowCount === 1;

  beforeAll(async () => {
    await applyCoreMigrations(db);
    other = await OtherClient.open({ user: USER });
    const admin = await connect({ user: USER });
    for (const box of [keep, skip]) await admin.mailboxCreate(box);
    await admin.logout().catch(() => {});
    for (const box of [keep, skip]) {
      await other.add(box, mail(`${box} one`));
      await other.add(box, mail(`${box} two`));
    }
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('syncsel-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, $4, $5, $2, $3, false, $4, $6) RETURNING id`,
      [u.rows[0].id, lab.host, lab.imap.port, USER, `${USER}@lab.test`, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
    // chosen before the first connect, as the first-run screen does; INBOX in the table is ignored
    await pool.query(`INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, $2), ($1, 'INBOX')`, [
      accountId,
      skip,
    ]);
    engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
    await engine.start(accountId);
  }, 120_000);

  afterAll(async () => {
    await engine?.stop(accountId);
    await engine?.shutdown();
    await other?.close();
    await lease.dispose();
    await pool.end();
  });

  it('a full walk and an on-demand sync fill the synced folder and leave the excluded one empty', async () => {
    await engine.reindex(accountId);
    await engine.syncFolder(accountId, skip);
    await engine.syncFolder(accountId, 'INBOX');
    expect(await rowsIn(keep)).toBe(2);
    expect(await rowsIn(skip)).toBe(0);
    // the folder itself is listed: the user can still see it and take it back in
    expect(await folderRow(skip)).toBe(true);
  }, 60_000);

  it('rows already there stay when a folder is left out, and new mail there is not fetched', async () => {
    await pool.query('INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, $2)', [
      accountId,
      keep,
    ]);
    await engine.reloadSyncSelection(accountId);
    await other.add(keep, mail(`${keep} three`));
    await engine.syncFolder(accountId, keep);
    await engine.reindex(accountId);
    expect(await rowsIn(keep)).toBe(2);
  }, 60_000);

  it('a folder taken back in is synced right away', async () => {
    await pool.query('DELETE FROM folder_sync_exclusions WHERE account_id = $1', [accountId]);
    await engine.reloadSyncSelection(accountId);
    for (let i = 0; i < 100 && ((await rowsIn(skip)) < 2 || (await rowsIn(keep)) < 3); i++) await sleep(100);
    expect(await rowsIn(skip)).toBe(2);
    expect(await rowsIn(keep)).toBe(3);
  }, 60_000);
});
