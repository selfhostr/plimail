import { applyCoreMigrations, createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient, toxiproxy } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine } from '../src/index.ts';

// A read the server never took because of an outage, then a restart of the process while the outage
// lasts: the new engine finds the change in `pending_flag_pushes` and pushes it once Dovecot is back.
// The engine reaches Dovecot through a Toxiproxy proxy of this file's own, as a mailbox user of its own.
// PLIMAIL_LAB_PROXY_HOST: where the proxy's port is reachable when the lab does not publish 1150-1199.
const lease = labUser('flagrestart');
const USER = lease.user;
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const PROXY_HOST = process.env.PLIMAIL_LAB_PROXY_HOST ?? lab.host;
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!url)('a flag change survives a restart during an outage', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const folder = `FlagRestart-${Date.now()}`;
  let proxy: toxiproxy.LabProxy;
  let accountId = '';
  let other: OtherClient;
  let reader: ImapFlow;
  const engines: ImapMailEngine[] = [];

  const engine = () => {
    const e = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
    engines.push(e);
    return e;
  };

  async function seenOnServer(uid: number): Promise<boolean> {
    const lock = await reader.getMailboxLock(folder);
    try {
      const uids = await reader.search({ seen: true }, { uid: true });
      return Array.isArray(uids) && uids.includes(uid);
    } finally {
      lock.release();
    }
  }

  const pending = async () =>
    (await pool.query('SELECT uid, add_flags FROM pending_flag_pushes WHERE account_id = $1', [accountId]))
      .rows;

  beforeAll(async () => {
    await applyCoreMigrations(db);
    proxy = await toxiproxy.createProxy('flagrestart');
    other = await OtherClient.open({ user: USER });
    reader = await connect({ user: USER });
    await reader.mailboxCreate(folder);
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('flagrestart-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, $4, $5, $2, $3, false, $4, $6) RETURNING id`,
      [u.rows[0].id, PROXY_HOST, proxy.port, USER, `${USER}@lab.test`, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 120_000);

  afterAll(async () => {
    for (const e of engines) {
      await e.stop(accountId).catch(() => {});
      await e.shutdown().catch(() => {});
    }
    await proxy?.remove().catch(() => {});
    await lease.dispose();
    await reader?.mailboxDelete(folder).catch(() => {});
    await other?.close();
    await reader?.logout().catch(() => {});
    await pool.query('DELETE FROM email_accounts WHERE id = $1', [accountId]).catch(() => {});
    await pool.end();
  });

  it('pushes \\Seen after the restart and the reconnect', async () => {
    const uid = await other.add(
      folder,
      `Message-ID: <${unique()}>\r\nFrom: other@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: restart\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nhello\r\n`,
    );
    const first = engine();
    await first.start(accountId);
    await first.syncFolder(accountId, folder);
    const row = (
      await pool.query(
        `SELECT m.message_id, f.uid_validity FROM messages m
           JOIN folders f ON f.account_id = m.account_id AND f.path = m.folder
          WHERE m.account_id = $1 AND m.folder = $2 AND m.uid = $3`,
        [accountId, folder, uid],
      )
    ).rows[0];
    // what the API does first: the row read, stamped now
    await pool.query(
      `UPDATE messages SET is_read = true, read_changed_at = now() WHERE account_id = $1 AND folder = $2`,
      [accountId, folder],
    );

    await proxy.cut();
    const ref = { accountId, folder, uid, uidValidity: Number(row.uid_validity), messageId: row.message_id };
    await expect(first.setFlags([ref], ['\\Seen'], 'add')).rejects.toThrow();
    // the process stops while the server is still out of reach
    await first.shutdown();
    expect(await pending()).toEqual([{ uid: String(uid), add_flags: ['\\Seen'] }]);
    expect(await seenOnServer(uid)).toBe(false);

    await proxy.heal();
    const second = engine();
    await second.start(accountId);
    // the flag queue runs every 15 s once the account is connected
    for (let i = 0; i < 90 && !(await seenOnServer(uid)); i++) await sleep(500);
    expect(await seenOnServer(uid)).toBe(true);
    for (let i = 0; i < 20 && (await pending()).length > 0; i++) await sleep(250);
    expect(await pending()).toEqual([]);
    await second.syncFolder(accountId, folder);
    const after = await pool.query(
      'SELECT is_read FROM messages WHERE account_id = $1 AND folder = $2 AND uid = $3',
      [accountId, folder, uid],
    );
    expect(after.rows[0].is_read).toBe(true);
  }, 120_000);
});
