import type { MessageRef } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine } from '../src/index.ts';

// Labels are IMAP keywords: Plimail stores one with `setKeywords`, and the sync reads the keywords another
// client set into `messages.flags` with no connection of its own.
const lease = labUser('keywords');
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
  `Message-ID: <${id}>\r\nFrom: a@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

describe.skipIf(!url)('label keywords on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let other: OtherClient;
  let reader: ImapFlow;

  const engine = () =>
    createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });

  const refOf = async (messageId: string): Promise<MessageRef> => {
    const row = await db
      .selectFrom('messages as m')
      .innerJoin('folders as f', (j) =>
        j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
      )
      .select(['m.uid', 'm.message_id', 'f.uid_validity'])
      .where('m.account_id', '=', accountId)
      .where('m.folder', '=', 'INBOX')
      .where('m.message_id', '=', `<${messageId}>`)
      .executeTakeFirstOrThrow();
    return {
      accountId,
      folder: 'INBOX',
      uid: Number(row.uid),
      uidValidity: Number(row.uid_validity),
      messageId: row.message_id,
    };
  };

  const rowFlags = async (messageId: string): Promise<string[]> => {
    const { rows } = await pool.query(
      `SELECT flags FROM messages WHERE account_id = $1 AND message_id = $2`,
      [accountId, `<${messageId}>`],
    );
    return rows[0]?.flags ?? [];
  };

  const serverFlags = async (uid: number): Promise<string[]> => {
    const lock = await reader.getMailboxLock('INBOX');
    try {
      await reader.noop();
      const msg = await reader.fetchOne(String(uid), { flags: true }, { uid: true });
      return msg ? [...(msg.flags ?? [])] : [];
    } finally {
      lock.release();
    }
  };

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    reader = await connect({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('keywords-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'kw', 'kw@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [u.rows[0].id, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 120_000);

  afterAll(async () => {
    await other?.close();
    await reader?.logout().catch(() => {});
    await pool.end();
  });

  it('stores a keyword on the server, the sync reads it into the row, and it can be removed', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id, `kw ${id}`));
    const e = engine();
    try {
      await e.start(accountId);
      await e.syncFolder(accountId, 'INBOX');
      const ref = await refOf(id);

      const report = await e.setKeywords([ref], ['$plimail_aabbccddeeff'], 'add');
      expect(report).toEqual({ applied: [ref], gone: [], refused: [], unsupported: [] });
      expect(await serverFlags(uid)).toContain('$plimail_aabbccddeeff');

      await e.syncFolder(accountId, 'INBOX');
      expect(await rowFlags(id)).toContain('$plimail_aabbccddeeff');

      await e.setKeywords([ref], ['$plimail_aabbccddeeff'], 'remove');
      expect(await serverFlags(uid)).not.toContain('$plimail_aabbccddeeff');
      await e.syncFolder(accountId, 'INBOX');
      expect(await rowFlags(id)).not.toContain('$plimail_aabbccddeeff');
    } finally {
      await e.shutdown();
      await other.expunge('INBOX', uid);
    }
  }, 120_000);

  it('reads a keyword another client set, with no write of its own', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id, `other ${id}`));
    const e = engine();
    try {
      await e.start(accountId);
      await e.syncFolder(accountId, 'INBOX');
      expect(await rowFlags(id)).not.toContain('$plimail_112233445566');
      await other.flag('INBOX', uid, ['$plimail_112233445566']);
      await e.syncFolder(accountId, 'INBOX');
      expect(await rowFlags(id)).toContain('$plimail_112233445566');
    } finally {
      await e.shutdown();
      await other.expunge('INBOX', uid);
    }
  }, 120_000);

  it('never touches a ref that names another message', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id, `refuse ${id}`));
    const e = engine();
    try {
      await e.start(accountId);
      await e.syncFolder(accountId, 'INBOX');
      const ref = await refOf(id);
      const someoneElse = { ...ref, messageId: `<${unique()}>` };
      const report = await e.setKeywords([someoneElse], ['$plimail_aabbccddeeff'], 'add');
      expect(report.refused).toEqual([{ ref: someoneElse, reason: 'mismatch' }]);
      expect(await serverFlags(uid)).not.toContain('$plimail_aabbccddeeff');
    } finally {
      await e.shutdown();
      await other.expunge('INBOX', uid);
    }
  }, 120_000);
});
