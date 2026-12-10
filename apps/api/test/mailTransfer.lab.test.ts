// mailTransfer.import with the real mail engine against the lab Dovecot (specs/api/mail-transfer.md): a batch
// is appended with its flags and date, a message without Message-ID gets one made from its bytes, and sending
// the same batch again adds nothing. Needs `pnpm lab:up`, runs with `pnpm --filter @plimail/api test:db`.
import { encrypt } from '@plimail/core';
import { createMailEngine } from '@plimail/imap';
import { connect, lab, labUser } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
const lease = labUser('mail-transfer');

const silent = {
  debug() {},
  info() {},
  warn: (...a: unknown[]) => console.warn('[warn]', ...a),
  error: (...a: unknown[]) => console.error('[error]', ...a),
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const b64 = (lines: string[]) => Buffer.from(lines.join('\n')).toString('base64');

describe.skipIf(!url)('mailTransfer.import with the mail engine (lab)', () => {
  const { db, pool, close } = testDb;
  const engine = createMailEngine({
    db,
    config: { encryptionKey: TEST_ENCRYPTION_KEY },
    log: silent,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    timings: { poolSize: 2 },
    backfill: { batchSize: 500, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
  });
  const deps = createTestDeps({}, db);
  Object.assign(deps, { engine });
  const { app } = createTestApp(deps);
  let accountId = '';
  let cookie = '';
  const stamp = Date.now();

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('mt-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const userId = u.rows[0].id as string;
    deps.users.add(userId);
    cookie = await loginCookie(deps, { userId });
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'lab', $2, $3, $4, false, $5, $6) RETURNING id`,
      [
        userId,
        `${lease.user}@lab.test`,
        lab.host,
        lab.imap.port,
        lease.user,
        encrypt(lab.password, TEST_ENCRYPTION_KEY),
      ],
    );
    accountId = a.rows[0].id;
    await engine.start(accountId);
    const deadline = Date.now() + 60_000;
    for (;;) {
      const f = await pool.query(`SELECT 1 FROM folders WHERE account_id = $1 AND path = 'INBOX'`, [
        accountId,
      ]);
      if (f.rows.length > 0) break;
      if (Date.now() > deadline) throw new Error('INBOX never synced');
      await new Promise((r) => setTimeout(r, 200));
    }
  }, 90_000);

  afterAll(async () => {
    await engine.stop(accountId).catch(() => {});
    await engine.shutdown().catch(() => {});
    await lease.dispose();
    await close?.();
  });

  const batch = () => ({
    accountId,
    folder: 'INBOX',
    messages: [
      {
        raw: b64([
          'From: Old Friend <friend@lab.test>',
          `To: ${lease.user}@lab.test`,
          'Subject: From the archive',
          `Message-ID: <archived-${stamp}@lab.test>`,
          'Date: Wed, 05 Mar 2014 10:00:00 +0000',
          'Status: RO',
          'X-Status: F',
          '',
          'An old message.',
          '',
        ]),
      },
      {
        raw: b64([
          'From: Someone <someone@lab.test>',
          `Subject: No Message-ID ${stamp}`,
          '',
          'A message without Message-ID.',
          '',
        ]),
      },
    ],
  });

  const post = (body: unknown) =>
    app.request('/api/mail-transfer/import', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'plimail' },
      body: JSON.stringify(body),
    });

  it('appends the batch once, with its flags and its date, and skips it the second time', async () => {
    const first = await post(batch());
    expect(first.status).toBe(200);
    expect(((await first.json()) as { results: unknown[] }).results).toEqual([
      { index: 0, status: 'imported' },
      { index: 1, status: 'imported' },
    ]);
    const again = await post(batch());
    expect(again.status).toBe(200);
    expect(((await again.json()) as { results: unknown[] }).results).toEqual([
      { index: 0, status: 'skipped' },
      { index: 1, status: 'skipped' },
    ]);

    const client = await connect({ user: lease.user });
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const found = [];
        for await (const m of client.fetch('1:*', { envelope: true, flags: true, internalDate: true }))
          found.push(m);
        expect(found).toHaveLength(2);
        const old = found.find((m) => m.envelope?.messageId === `<archived-${stamp}@lab.test>`);
        expect([...(old?.flags ?? [])].sort()).toEqual(['\\Flagged', '\\Seen']);
        expect(new Date(old?.internalDate ?? 0).toISOString()).toBe('2014-03-05T10:00:00.000Z');
        const made = found.find((m) => m !== old);
        expect(made?.envelope?.messageId).toMatch(/^<[0-9a-f]{64}@import\.plimail\.invalid>$/);
        expect([...(made?.flags ?? [])]).toEqual([]);
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => {});
    }
  }, 60_000);
});
