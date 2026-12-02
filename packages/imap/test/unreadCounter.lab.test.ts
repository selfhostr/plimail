import { createDb, encrypt } from '@plimail/core';
import { deliver, lab, labUser } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine } from '../src/index.ts';

// #49: the INBOX unread count the API serves (folders.server_unread_count, from STATUS) follows a new mail
// and a read within 2 s, not the 5 to 15 s of the plain forced refresh.
const lease = labUser('unreadcounter');
const USER = lease.user;
afterAll(() => lease.dispose());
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

async function until<T>(
  get: () => Promise<T | undefined | null | false>,
  ms: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(!url)('INBOX unread counter on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('unread-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u', $2, $3, $4, false, $5, $6) RETURNING id`,
      [u.rows[0].id, `${USER}@lab.test`, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
  });

  const inbox = async () => {
    const r = await pool.query(
      `SELECT server_unread_count AS unread, server_counts_at AS at FROM folders
        WHERE account_id = $1 AND path = 'INBOX'`,
      [accountId],
    );
    return r.rows[0] as { unread: number | null; at: Date | null } | undefined;
  };

  it('counts a new mail within 2 s and a read within 2 s, with a folder_counts event each time', async () => {
    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
    });
    let folderCounts = 0;
    engine.on('folder_counts', () => {
      folderCounts += 1;
    });
    try {
      await engine.start(accountId);
      const before = await until(
        async () => {
          const row = await inbox();
          return row?.unread !== null && row?.unread !== undefined ? row : null;
        },
        10_000,
        'the first INBOX count',
      );
      // let the pass at start settle, so the next cycles are the ones under test
      await new Promise((r) => setTimeout(r, 1_500));
      const seen = folderCounts;

      const messageId = `<unread-${Date.now()}@lab.test>`;
      const delivered = Date.now();
      await deliver(
        USER,
        `Message-ID: ${messageId}\r\nFrom: a@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: counter\r\nDate: Wed, 02 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`,
      );
      await until(
        async () => Number((await inbox())?.unread) === Number(before.unread) + 1,
        2_000,
        'the new mail in the INBOX count',
      );
      expect(Date.now() - delivered).toBeLessThan(2_000);
      expect(folderCounts).toBeGreaterThan(seen);

      const row = await until(
        async () =>
          (
            await pool.query(
              `SELECT uid FROM messages WHERE account_id = $1 AND folder = 'INBOX' AND message_id = $2`,
              [accountId, messageId],
            )
          ).rows[0] as { uid: number } | undefined,
        2_000,
        'the new row',
      );
      const counted = folderCounts;
      const read = Date.now();
      await engine.setFlags(
        [
          {
            accountId,
            folder: 'INBOX',
            uid: Number(row.uid),
            messageId,
          },
        ],
        ['\\Seen'],
        'add',
      );
      await until(
        async () => Number((await inbox())?.unread) === Number(before.unread),
        2_000,
        'the read in the INBOX count',
      );
      expect(Date.now() - read).toBeLessThan(2_000);
      await until(async () => folderCounts > counted, 1_000, 'folder_counts after the read');
    } finally {
      await engine.stop(accountId);
      await engine.shutdown();
    }
  }, 60_000);
});
