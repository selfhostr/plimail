import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine } from '../src/index.ts';
import { STATUS_INTERVAL_MS } from '../src/sync/counts.ts';

// A poll-only account (past IMAP_MAX_PERSISTENT_PER_HOST=1) has no IDLE and no pool: every folder other than
// INBOX reaches Postgres only through the STATUS cycle that rides its own poll tick. A first user holds the one
// persistent slot, the other user polls. Real time on purpose: the cadence under test is the production one.
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const leaderLease = labUser('pollfolders-lead');
const polledLease = labUser('pollfolders');
const POLLED = polledLease.user;
const WORK = 'PollWork';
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
const mail = (id: string, subject: string) =>
  [
    `Message-ID: <${id}>`,
    'From: Other <other@lab.test>',
    `To: ${POLLED}@lab.test`,
    `Subject: ${subject}`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Hello ${subject}`,
    '',
  ].join('\r\n');

describe.skipIf(!url)('poll-only account, folders other than INBOX', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const ids: Record<string, string> = {};
  let other: OtherClient;
  let reader: ImapFlow;
  const added: Array<[string, number]> = [];

  async function addAccount(user: string): Promise<string> {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, preferences)
       VALUES ('poll-folders-' || gen_random_uuid(), 'x', '{"syncInterval":15}') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, $2, $3, $4, $5, false, $2, $6) RETURNING id`,
      [u.rows[0].id, user, `${user}@lab.test`, lab.host, lab.imap.port, encrypt(lab.password, KEY)],
    );
    return a.rows[0].id;
  }

  /** Folders whose UIDs on Dovecot and in Postgres differ, as `path: server/cache`. */
  async function divergent(accountId: string): Promise<string[]> {
    const out: string[] = [];
    for (const box of await reader.list()) {
      if (box.flags.has('\\Noselect')) continue;
      const lock = await reader.getMailboxLock(box.path, { readOnly: true });
      let server: number[];
      try {
        const found = await reader.search({ all: true }, { uid: true });
        server = (Array.isArray(found) ? found : []).sort((a, b) => a - b);
      } finally {
        lock.release();
      }
      const rows = await db
        .selectFrom('messages')
        .select('uid')
        .where('account_id', '=', accountId)
        .where('folder', '=', box.path)
        .execute();
      const cache = rows.map((r) => Number(r.uid)).sort((a, b) => a - b);
      if (server.join(',') !== cache.join(',')) out.push(`${box.path}: ${server.length}/${cache.length}`);
    }
    return out;
  }

  async function converge(accountId: string, ms: number): Promise<{ ms: number; left: string[] }> {
    const from = Date.now();
    let left = await divergent(accountId);
    while (left.length > 0 && Date.now() - from < ms) {
      await new Promise((r) => setTimeout(r, 1_000));
      left = await divergent(accountId);
    }
    return { ms: Date.now() - from, left };
  }

  beforeAll(async () => {
    other = await OtherClient.open({ user: POLLED });
    reader = await connect({ user: POLLED });
    await reader.mailboxCreate(WORK).catch(() => {});
    // u1 first: the oldest started account of the host takes the one persistent slot
    ids.persistent = await addAccount(leaderLease.user);
    ids.polled = await addAccount(POLLED);
  }, 120_000);

  afterAll(async () => {
    for (const [folder, uid] of added) await other?.expunge(folder, uid).catch(() => {});
    await reader?.mailboxDelete(WORK).catch(() => {});
    await other?.close();
    await reader?.logout().catch(() => {});
    await leaderLease.dispose();
    await polledLease.dispose();
    await pool.end();
  });

  it(
    'fills every folder of a new poll-only account, then picks up new mail in Archive within two STATUS cadences',
    async () => {
      // mail already on the server before the account is added: the initial fill must reach it
      for (const folder of ['Archive', 'Trash', WORK]) {
        for (let i = 0; i < 3; i++) {
          const id = unique();
          added.push([folder, await other.add(folder, mail(id, `${folder} ${i} ${id}`))]);
        }
      }
      const engine = createMailEngine({
        db,
        config: { encryptionKey: KEY },
        log: silent,
        policy: { allowInsecureTls: true, allowPrivateHosts: true },
        env: { IMAP_MAX_PERSISTENT_PER_HOST: '1' },
        backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
        timings: { maxTickJitterMs: 1_000 },
      });
      try {
        await engine.start(ids.persistent as string);
        await engine.start(ids.polled as string);
        expect(engine.health(ids.polled as string)).toMatchObject({ connected: true, mode: 'poll' });

        // 7 folders, at most 2 queued syncs per cycle: the fill takes a few cycles, not forever
        const fill = await converge(ids.polled as string, 5 * STATUS_INTERVAL_MS);
        expect(fill.left).toEqual([]);

        const id = unique();
        added.push(['Archive', await other.add('Archive', mail(id, `late ${id}`))]);
        const late = await converge(ids.polled as string, 2 * STATUS_INTERVAL_MS + 20_000);
        expect(late.left).toEqual([]);

        const conn = (engine as unknown as { conn: { health(id: string): { pool: { size: number } } } }).conn;
        expect(conn.health(ids.polled as string).pool.size).toBe(0);
        expect(engine.health(ids.polled as string)).toMatchObject({ connected: true, mode: 'poll' });
      } finally {
        await engine.shutdown();
      }
    },
    10 * 60_000,
  );
});
