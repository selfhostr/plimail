// mail.bulkMoveToAccount with the real mail engine and two lab mailboxes (specs/api/mail-actions.md): the message
// lands in the other account with its flags and date, leaves the source only after that, and a refused APPEND
// leaves the source as it was. Needs `pnpm lab:up`, runs with `pnpm --filter @plimail/api test:db`.
import { encrypt } from '@plimail/core';
import { createMailEngine } from '@plimail/imap';
import { connect, lab, labUser } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
const leaseA = labUser('move-across-a');
const leaseB = labUser('move-across-b');

const silent = {
  debug() {},
  info() {},
  warn: (...a: unknown[]) => console.warn('[warn]', ...a),
  error: (...a: unknown[]) => console.error('[error]', ...a),
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const stamp = Date.now();
const moved = `<moved-${stamp}@lab.test>`;
const stays = `<stays-${stamp}@lab.test>`;

const message = (id: string, subject: string) =>
  Buffer.from(
    [
      'From: Someone <someone@lab.test>',
      'To: a@lab.test',
      `Subject: ${subject}`,
      `Message-ID: ${id}`,
      'Date: Tue, 03 Feb 2015 09:30:00 +0000',
      '',
      'Body of the message.',
      '',
    ].join('\r\n'),
  );

type Client = Awaited<ReturnType<typeof connect>>;

async function on<T>(user: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = await connect({ user });
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
}

/** Message-ID to flags and INTERNALDATE, as the server holds the folder. */
const serverFolder = (user: string, folder: string) =>
  on(user, async (c) => {
    const lock = await c.getMailboxLock(folder);
    try {
      const out = new Map<string, { flags: string[]; date: string }>();
      for await (const m of c.fetch('1:*', { envelope: true, flags: true, internalDate: true }))
        out.set(m.envelope?.messageId ?? '', {
          flags: [...(m.flags ?? [])].sort(),
          date: new Date(m.internalDate ?? 0).toISOString(),
        });
      return out;
    } finally {
      lock.release();
    }
  });

async function until<T>(what: string, read: () => Promise<T | null | undefined>, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v !== null && v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`${what}: timed out`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe.skipIf(!url)('mail.bulkMoveToAccount with the mail engine (lab)', () => {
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
  let accountA = '';
  let accountB = '';
  let cookie = '';

  const rowOf = async (accountId: string, folder: string, messageId: string) =>
    (
      await pool.query('SELECT id FROM messages WHERE account_id = $1 AND folder = $2 AND message_id = $3', [
        accountId,
        folder,
        messageId,
      ])
    ).rows[0]?.id as string | undefined;

  beforeAll(async () => {
    await on(leaseA.user, async (c) => {
      await c.append(
        'INBOX',
        message(moved, 'Moves'),
        ['\\Seen', '\\Answered'],
        new Date('2015-02-03T09:30:00Z'),
      );
      await c.append('INBOX', message(stays, 'Stays'), [], new Date('2016-05-06T07:08:09Z'));
    });
    await on(leaseB.user, async (c) => {
      await c.mailboxCreate('Archives');
      await c.mailboxCreate('Vanishing');
    });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('mta-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const userId = u.rows[0].id as string;
    deps.users.add(userId);
    cookie = await loginCookie(deps, { userId });
    const account = async (user: string) =>
      (
        await pool.query(
          `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
           VALUES ($1, $2, $3, $4, $5, false, $2, $6) RETURNING id`,
          [
            userId,
            user,
            `${user}@lab.test`,
            lab.host,
            lab.imap.port,
            encrypt(lab.password, TEST_ENCRYPTION_KEY),
          ],
        )
      ).rows[0].id as string;
    accountA = await account(leaseA.user);
    accountB = await account(leaseB.user);
    await engine.start(accountA);
    await engine.start(accountB);
    await until('A synced', async () => (await rowOf(accountA, 'INBOX', stays)) ?? null);
    await until('A synced', async () => (await rowOf(accountA, 'INBOX', moved)) ?? null);
    await until('B folders', async () => {
      const r = await pool.query(
        `SELECT 1 FROM folders WHERE account_id = $1 AND path IN ('Archives', 'Vanishing')`,
        [accountB],
      );
      return r.rows.length === 2 ? true : null;
    });
  }, 120_000);

  afterAll(async () => {
    await engine.stop(accountA).catch(() => {});
    await engine.stop(accountB).catch(() => {});
    await engine.shutdown().catch(() => {});
    await leaseA.dispose();
    await leaseB.dispose();
    await close?.();
  });

  const post = (body: unknown) =>
    app.request('/api/mail/messages/bulk-move-to-account', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'plimail' },
      body: JSON.stringify(body),
    });

  it('moves a message to a folder of the other account with its flags and date', async () => {
    const id = (await rowOf(accountA, 'INBOX', moved)) as string;
    const res = await post({ ids: [id], accountId: accountB, folder: 'Archives' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, moved: [id], failed: [] });

    const there = await serverFolder(leaseB.user, 'Archives');
    expect(there.get(moved)).toEqual({ flags: ['\\Answered', '\\Seen'], date: '2015-02-03T09:30:00.000Z' });
    const left = await serverFolder(leaseA.user, 'INBOX');
    expect(left.has(moved)).toBe(false);
    expect(left.has(stays)).toBe(true);
    expect(await rowOf(accountA, 'INBOX', moved)).toBeUndefined();
    // The destination's read model gets the message from the sync the APPEND started.
    await until('B row', async () => (await rowOf(accountB, 'Archives', moved)) ?? null);
  }, 90_000);

  it('leaves the source untouched when the destination refuses the APPEND', async () => {
    // The folder is still in Plimail's list but no longer on the server: the APPEND is refused.
    await on(leaseB.user, (c) => c.mailboxDelete('Vanishing'));
    const id = (await rowOf(accountA, 'INBOX', stays)) as string;
    const res = await post({ ids: [id], accountId: accountB, folder: 'Vanishing' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, moved: [], failed: [{ id, reason: 'append_failed' }] });
    const left = await serverFolder(leaseA.user, 'INBOX');
    expect(left.get(stays)).toEqual({ flags: [], date: '2016-05-06T07:08:09.000Z' });
    expect(await rowOf(accountA, 'INBOX', stays)).toBe(id);
  }, 60_000);
});
