import { createDb } from '@plimail/core';
import { connect, labUser, OtherClient } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInboxReader, probeInboxStaleness, type WithClient } from '../src/index.ts';

// A mailbox of this file's own.
const lease = labUser('staleness');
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
const mail = (id: string) =>
  `Message-ID: <${id}@lab.test>\r\nFrom: a@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: probe\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

describe.skipIf(!url)('INBOX staleness probe on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const reader = createInboxReader(db);
  let other: OtherClient;
  let accountId = '';
  const withClient: WithClient = async (_a, fn) => {
    const client = await connect({ user: USER });
    try {
      return await fn(client);
    } finally {
      client.close();
    }
  };
  const cache = (uid: number) =>
    pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, snippet) VALUES ($1, $2, 'INBOX', 's', '')`,
      [accountId, uid],
    );

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('stale-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'u2', 'u2@lab.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  afterAll(async () => {
    await other.close();
    await lease.dispose();
    await db.destroy();
  });

  it('skips an account with no cached INBOX rows', async () => {
    expect(await probeInboxStaleness({ reader, withClient }, accountId)).toEqual({ skipped: true });
  });

  it('finds mail on the server that the cache never saw, and is quiet once it is cached', async () => {
    const seen = await other.add('INBOX', mail(`seen-${Date.now()}`));
    await cache(seen);
    expect(await probeInboxStaleness({ reader, withClient }, accountId)).toMatchObject({
      skipped: false,
      missed: 0,
    });

    const missed = await other.add('INBOX', mail(`missed-${Date.now()}`));
    expect(await probeInboxStaleness({ reader, withClient }, accountId)).toMatchObject({
      skipped: false,
      maxUid: seen,
      checked: 1,
      missed: 1,
    });

    await cache(missed);
    expect(await probeInboxStaleness({ reader, withClient }, accountId)).toMatchObject({ missed: 0 });
  });
});
