import { createDb } from '@plimail/core';
import { connect, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyRulesToNewMessages,
  type SyncDeps,
  syncFolder,
  syncFolderList,
  type WithClient,
} from '../src/index.ts';

// A mailbox of this file's own. The run's disposable PostgreSQL comes from labSetup.ts.
const lease = labUser('rules');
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

const fast = { backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 } };

describe.skipIf(!url)('inbox rules on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const deps: SyncDeps = { db, withClient, log: silent, emit: () => {} };
  let accountId = '';
  let userId = '';
  let other: OtherClient;
  let reader: ImapFlow;

  async function uidsByMessageId(folder: string, messageId: string): Promise<number[]> {
    const lock = await reader.getMailboxLock(folder);
    try {
      await reader.noop();
      const found = await reader.search({ header: { 'message-id': messageId } }, { uid: true });
      return Array.isArray(found) ? found : [];
    } finally {
      lock.release();
    }
  }

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    reader = await connect({ user: USER });
    const u = await pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `rules-lab-${Date.now()}`,
    ]);
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'u2', 'u2@lab.test') RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
    await syncFolderList(deps, accountId);
    await syncFolder(deps, accountId, 'INBOX', fast);
  });
  afterAll(async () => {
    await other.close();
    reader.close();
    await lease.dispose();
    await db.destroy();
  });

  it('moves a new message that matches a rule to its folder, on the server and in the cache', async () => {
    const token = `rule-${Date.now()}`;
    await pool.query(`INSERT INTO inbox_rules (user_id, conditions, actions) VALUES ($1, $2, $3)`, [
      userId,
      JSON.stringify([{ field: 'subject', operator: 'contains', value: token }]),
      JSON.stringify([{ type: 'move', value: 'Archive' }, { type: 'mark_read' }]),
    ]);
    const messageId = `<${token}@lab.test>`;
    await other.add(
      'INBOX',
      `Message-ID: ${messageId}\r\nFrom: Shop <shop@lab.test>\r\nTo: ${USER}@lab.test\r\nSubject: Receipt ${token}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nthanks\r\n`,
    );
    const untouchedId = `<keep-${token}@lab.test>`;
    await other.add(
      'INBOX',
      `Message-ID: ${untouchedId}\r\nFrom: Friend <friend@lab.test>\r\nTo: ${USER}@lab.test\r\nSubject: Hello\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nhi\r\n`,
    );

    const sync = await syncFolder(deps, accountId, 'INBOX', fast);
    expect(sync.mode).toBe('incremental');
    const fresh = await pool.query(
      `SELECT id, message_id FROM messages WHERE account_id = $1 AND folder = 'INBOX' AND message_id = ANY($2)`,
      [accountId, [messageId, untouchedId]],
    );
    expect(fresh.rows).toHaveLength(2);

    const out = await applyRulesToNewMessages(
      { db, withClient, log: silent },
      accountId,
      'INBOX',
      fresh.rows,
    );
    const moved = fresh.rows.find((r) => r.message_id === messageId)?.id;
    const kept = fresh.rows.find((r) => r.message_id === untouchedId)?.id;
    expect(out.remaining).toEqual([kept]);

    expect(await uidsByMessageId('INBOX', messageId)).toEqual([]);
    const [archived] = await uidsByMessageId('Archive', messageId);
    expect(archived).toBeGreaterThan(0);
    expect(await uidsByMessageId('INBOX', untouchedId)).toHaveLength(1);
    const row = await pool.query('SELECT folder, uid::int AS uid, is_read FROM messages WHERE id = $1', [
      moved,
    ]);
    expect(row.rows[0]).toEqual({ folder: 'Archive', uid: archived, is_read: true });

    // Running again on the same rows changes nothing.
    await applyRulesToNewMessages({ db, withClient, log: silent }, accountId, 'INBOX', fresh.rows);
    expect(await uidsByMessageId('Archive', messageId)).toEqual([archived]);
  });
});
