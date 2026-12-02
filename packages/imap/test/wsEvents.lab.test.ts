import type { EngineEvent } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { lab, labUser, OtherClient } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine } from '../src/index.ts';

// u2 (shared with the body, staleness and read-only tests; lab files run one at a time). Each run adds
// a fresh account row, so the engine sees a new account, and one message it removes at the end.
const lease = labUser('wsevents');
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

async function until<T>(get: () => T | undefined | null | false, ms: number, what: string): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(!url)('engine events of a new account on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let other: OtherClient;
  let uid = 0;
  let archived = 0;
  const subject = `ws-events ${Date.now()}`;

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    uid = await other.add(
      'INBOX',
      `Message-ID: <${Date.now()}.ws@lab.test>\r\nFrom: a@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`,
    );
    archived = await other.add(
      'Archive',
      `Message-ID: <${Date.now()}.ws-archive@lab.test>\r\nFrom: a@lab.test\r\nSubject: walk\r\n\r\nbody\r\n`,
    );
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('ws-events-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u2', 'u2@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [u.rows[0].id, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 120_000);

  afterAll(async () => {
    await other?.expunge('INBOX', uid).catch(() => {});
    await other?.expunge('Archive', archived).catch(() => {});
    await other?.close();
    await pool.end();
  });

  it('announces the first sync, walks the folders, and reports only folder and flag changes', async () => {
    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
    const events: EngineEvent[] = [];
    for (const t of [
      'new_messages',
      'folders_synced',
      'flags_synced',
      'backfill_all_start',
      'backfill_progress',
      'backfill_complete',
      'backfill_all_complete',
    ] as const)
      engine.on(t, (e) => events.push(e));
    const types = () => events.map((e) => e.type);
    try {
      await engine.start(accountId);
      await until(() => types().includes('backfill_all_complete'), 60_000, 'backfill_all_complete');

      const news = events.find((e) => e.type === 'new_messages');
      expect(news).toMatchObject({ accountId, folder: 'INBOX' });
      expect(news?.type === 'new_messages' && news.messages.map((m) => m.subject)).toContain(subject);
      // as before: the first INBOX sync is announced, then the walk of the folders runs
      expect(types().indexOf('new_messages')).toBeLessThan(types().indexOf('backfill_all_start'));
      expect(types().filter((t) => t === 'backfill_all_start')).toHaveLength(1);
      // as the old connect: within the newest 20 of INBOX its new_messages was all; the backfill that
      // followed found no UID missing and sent no backfill_complete (G2 run 6)
      const inbox = await pool.query(
        `SELECT count(*)::int AS n FROM messages WHERE account_id = $1 AND folder = 'INBOX'`,
        [accountId],
      );
      const connect = types().slice(0, types().indexOf('backfill_all_start'));
      expect(connect.includes('backfill_complete')).toBe(inbox.rows[0].n > 20);
      // a new account's first LIST is not announced, as the old engine's connect did not
      expect(types()).not.toContain('folders_synced');
      // Archive had mail to fetch: the walk reported it, inside start .. complete
      const walk = types().slice(types().indexOf('backfill_all_start'));
      expect(walk).toContain('backfill_progress');
      expect(walk.indexOf('backfill_complete')).toBeGreaterThan(walk.indexOf('backfill_progress'));
      expect(walk.indexOf('backfill_all_complete')).toBeGreaterThan(walk.lastIndexOf('backfill_complete'));

      // the walk refreshed the list again; nothing changed, so nothing was said
      events.length = 0;
      await engine.syncFolders(accountId);
      expect(types()).toEqual([]);

      // a keyword the list does not show is stored silently; a read elsewhere is reported
      await other.flag('INBOX', uid, ['$LabTag']);
      await engine.syncFolder(accountId, 'INBOX');
      expect(types()).not.toContain('flags_synced');
      await other.flag('INBOX', uid, ['\\Seen']);
      await engine.syncFolder(accountId, 'INBOX');
      await until(() => types().includes('flags_synced'), 5_000, 'flags_synced');
    } finally {
      await engine.stop(accountId);
      await engine.shutdown();
    }
  }, 120_000);
});
