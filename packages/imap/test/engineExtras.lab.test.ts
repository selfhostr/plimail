import type { MessageRef } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine } from '../src/index.ts';

// u3 (shared with sync, actions and rulesHook lab files; lab files run one at a time), in a folder of its own.
// Needs a disposable PostgreSQL with the schema. Mark all read, background body fetch, headers with flags.
const lease = labUser('extras');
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

const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test`;
const mail = (id: string, subject: string) =>
  `Message-ID: <${id}>\r\nFrom: other@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDisposition-Notification-To: other@lab.test\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nhello ${subject}\r\n`;

describe.skipIf(!url)('engine extras on Dovecot and Postgres', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const folder = `Extras-${Date.now()}`;
  let accountId = '';
  let other: OtherClient;
  let reader: ImapFlow;
  let engine: ImapMailEngine;

  async function seen(): Promise<number[]> {
    const lock = await reader.getMailboxLock(folder);
    try {
      const uids = await reader.search({ seen: true }, { uid: true });
      if (!Array.isArray(uids)) throw new Error('search');
      return uids.sort((a, b) => a - b);
    } finally {
      lock.release();
    }
  }

  async function refOf(uid: number): Promise<MessageRef & { id: string }> {
    const row = await db
      .selectFrom('messages as m')
      .innerJoin('folders as f', (j) =>
        j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
      )
      .select(['m.id', 'm.uid', 'm.message_id', 'f.uid_validity'])
      .where('m.account_id', '=', accountId)
      .where('m.folder', '=', folder)
      .where('m.uid', '=', String(uid))
      .executeTakeFirstOrThrow();
    return {
      id: row.id,
      accountId,
      folder,
      uid,
      uidValidity: Number(row.uid_validity),
      messageId: row.message_id,
    };
  }

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    reader = await connect({ user: USER });
    await reader.mailboxCreate(folder);
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('extras-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u3', 'u3@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [u.rows[0].id, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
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
    await reader?.mailboxDelete(folder).catch(() => {});
    await other?.close();
    await reader?.logout().catch(() => {});
    await pool.end();
  });

  it('marks read up to the cache ceiling, leaves mail that arrived since and rows unread by choice', async () => {
    const [a, b, c] = [
      await other.add(folder, mail(unique(), 'a')),
      await other.add(folder, mail(unique(), 'b')),
      await other.add(folder, mail(unique(), 'c')),
    ];
    await engine.syncFolder(accountId, folder);
    // what the API does first: rows read, but `b` was marked unread again by the user
    await pool.query(
      `UPDATE messages SET is_read = (uid <> $3), read_changed_at = now() WHERE account_id = $1 AND folder = $2`,
      [accountId, folder, b],
    );
    // arrives after the cache's last row: the user never saw it
    const late = await other.add(folder, mail(unique(), 'late'));

    expect(await engine.markAllRead(accountId, folder)).toEqual({ marked: 2, skipped: 1, uidCeiling: c });
    expect(await seen()).toEqual([a, c]);
    expect(late).toBeGreaterThan(c);

    // a ceiling read under another UIDVALIDITY is refused before anything is stored
    const { uidValidity } = await refOf(a);
    await expect(
      engine.markAllRead(accountId, folder, { uidCeiling: late, uidValidity: (uidValidity ?? 0) + 1 }),
    ).rejects.toMatchObject({ name: 'MessageMismatchError', code: 'uidvalidity_changed' });
    expect(await seen()).toEqual([a, c]);
  }, 60_000);

  it('fetchHeaders({ withFlags }) reads the flags from the server, not from the row', async () => {
    const uid = await other.add(folder, mail(unique(), 'receipt'));
    await engine.syncFolder(accountId, folder);
    const ref = await refOf(uid);
    // another client sends the receipt after our sync: the row does not know
    await other.flag(folder, uid, ['$MDNSent', '\\Seen']);
    const got = await engine.fetchHeaders(ref, { withFlags: true });
    expect(Buffer.from(got.headers).toString('latin1')).toContain(
      'Disposition-Notification-To: other@lab.test',
    );
    expect(got.flags).toEqual(expect.arrayContaining(['$MDNSent', '\\Seen']));
    await expect(
      engine.fetchHeaders({ ...ref, messageId: `<${unique()}>` }, { withFlags: true }),
    ).rejects.toMatchObject({ name: 'MessageMismatchError' });
  }, 60_000);

  it('a background fetchBody takes a background lease and does not count as user activity', async () => {
    const [x, y] = [
      await other.add(folder, mail(unique(), 'x')),
      await other.add(folder, mail(unique(), 'y')),
    ];
    await engine.syncFolder(accountId, folder);
    const inner = engine as unknown as {
      conn: { withClient: (...args: unknown[]) => Promise<unknown> };
      bodies: { lastUserActivity(): number };
    };
    const leases: unknown[] = [];
    const original = inner.conn.withClient;
    inner.conn.withClient = (...args: unknown[]) => {
      leases.push(args[2]);
      return original(...args);
    };
    try {
      const before = inner.bodies.lastUserActivity();
      expect((await engine.fetchBody(await refOf(x), { background: true })).text).toContain('hello x');
      // the engine's own background work (snippets, prefetch) may lease meanwhile: all of it is background
      expect(leases.length).toBeGreaterThan(0);
      expect(leases.every((l) => (l as { background?: boolean } | undefined)?.background === true)).toBe(
        true,
      );
      expect(inner.bodies.lastUserActivity()).toBe(before);

      leases.length = 0;
      expect((await engine.fetchBody(await refOf(y))).text).toContain('hello y');
      // the user's read leases the pool as usual (bound at construction, so not seen by the wrapper)
      expect(leases.every((l) => (l as { background?: boolean } | undefined)?.background === true)).toBe(
        true,
      );
      expect(inner.bodies.lastUserActivity()).toBeGreaterThan(before);
    } finally {
      inner.conn.withClient = original;
    }
  }, 60_000);

  it('reads a message that has no Message-ID once UIDVALIDITY is checked, refuses it without one', async () => {
    // Mail without a Message-ID header (some notification senders): nothing but UID plus UIDVALIDITY names it.
    const noId = (subject: string) =>
      `From: other@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nhello ${subject}\r\n`;
    const uid = await other.add(folder, noId('no-id'));
    await engine.syncFolder(accountId, folder);
    const ref = await refOf(uid);
    expect(ref.messageId).toBeNull();

    const raw = Buffer.from(await engine.fetchRaw(ref)).toString('latin1');
    expect(raw).toContain('hello no-id');
    expect(Buffer.from(await engine.fetchHeaders(ref)).toString('latin1')).toContain('Subject: no-id');
    const [part] = await engine.fetchParts(ref, ['1']);
    expect(Buffer.from(part?.data ?? []).toString('latin1')).toContain('hello no-id');

    // without a UIDVALIDITY nothing proves the UID still names it
    const { uidValidity: _, ...bare } = ref;
    await expect(engine.fetchRaw(bare)).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'unprovable',
    });
    // under another UIDVALIDITY it is refused as before
    await expect(engine.fetchRaw({ ...ref, uidValidity: (ref.uidValidity ?? 0) + 1 })).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'uidvalidity_changed',
    });
  }, 60_000);
});
