import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine } from '../src/index.ts';

// u2 (shared with body, readonly and staleness, which only use INBOX). The folders made here are removed
// at the end, so the other suites do not sync them.
const lease = labUser('status');
const USER = lease.user;
afterAll(() => lease.dispose());
const KEY = '0123456789abcdef'.repeat(4);
const FOLDERS = 33;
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
const mail = (i: number) =>
  `Message-ID: <status-${i}-${Date.now()}@lab.test>\r\nFrom: a@lab.test\r\nTo: u2@lab.test\r\nSubject: s${i}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

describe.skipIf(!url)('folder counts on a 34-folder account', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const prefix = `statuslab${Date.now().toString(36)}`;
  const paths = Array.from({ length: FOLDERS }, (_, i) => `${prefix}-${String(i).padStart(2, '0')}`);
  let accountId = '';
  let admin: ImapFlow;

  beforeAll(async () => {
    admin = await connect({ user: USER });
    for (const [i, path] of paths.entries()) {
      await admin.mailboxCreate(path);
      // one unread message in every third folder, so the counts are not all zero
      if (i % 3 === 0) await admin.append(path, mail(i), []);
    }
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('status-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u2', 'u2@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [u.rows[0].id, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 120_000);

  afterAll(async () => {
    for (const path of paths) await admin?.mailboxDelete(path).catch(() => {});
    await admin?.logout().catch(() => {});
    await pool.end();
  });

  it('knows the server counts of every folder a few seconds after the account starts', async () => {
    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
    });
    try {
      await engine.start(accountId);
      // The scheduler's first tick is 10 s away and takes 6 folders: only a pass at start gets here in time.
      const deadline = Date.now() + 6_000;
      let rows: { path: string; total: number | null; unread: number | null; at: Date | null }[] = [];
      for (;;) {
        rows = await db
          .selectFrom('folders')
          .select([
            'path',
            'server_total_count as total',
            'server_unread_count as unread',
            'server_counts_at as at',
          ])
          .where('account_id', '=', accountId)
          .where('no_select', '=', false)
          .execute()
          .then((r) =>
            r.map((x) => ({
              ...x,
              total: x.total === null ? null : Number(x.total),
              unread: x.unread === null ? null : Number(x.unread),
            })),
          );
        if (rows.length >= FOLDERS + 1 && rows.every((r) => r.at !== null)) break;
        if (Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(rows.filter((r) => r.at === null).map((r) => r.path)).toEqual([]);
      for (const [i, path] of paths.entries()) {
        const want = i % 3 === 0 ? 1 : 0;
        expect(rows.find((r) => r.path === path)).toMatchObject({ total: want, unread: want });
      }
    } finally {
      await engine.shutdown();
    }
  });
});
