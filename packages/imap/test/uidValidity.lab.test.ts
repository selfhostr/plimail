// INV-06 (specs/invariants.md): a UIDVALIDITY change voids every cached UID of the folder. The mailbox is
// deleted and created again on Dovecot (a new UIDVALIDITY), with messages at the same UIDs and even the
// same Message-IDs, so that only the UIDVALIDITY tells the old message from the new one. A ref read under
// the old epoch must be refused for read, flags, move and delete, both before the engine has synced the
// change and after, and nothing on the server may change. After the sync the rows are the new messages.
import type { MessageRef } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine } from '../src/index.ts';

const lease = labUser('uidvalidity');
const USER = lease.user;
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const FOLDER = 'Epoch';
const TARGET = 'EpochTarget';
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
    `To: ${USER}@lab.test`,
    `Subject: ${subject}`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    `body of ${subject}`,
    '',
  ].join('\r\n');

describe.skipIf(!url)('INV-06: a ref of the old UIDVALIDITY is refused (Dovecot)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let box: ImapFlow;
  let engine: ImapMailEngine;

  async function server(path: string) {
    const lock = await box.getMailboxLock(path);
    try {
      await box.noop();
      const uids = await box.search({ all: true }, { uid: true });
      const seen = await box.search({ seen: true }, { uid: true });
      const flagged = await box.search({ flagged: true }, { uid: true });
      const mb = box.mailbox;
      if (!Array.isArray(uids) || !Array.isArray(seen) || !Array.isArray(flagged) || !mb)
        throw new Error('read');
      const subjects: string[] = [];
      if (uids.length > 0)
        for await (const m of box.fetch('1:*', { envelope: true })) subjects.push(m.envelope?.subject ?? '');
      return {
        uids: uids.sort((a, b) => a - b),
        seen,
        flagged,
        subjects: subjects.sort(),
        uidValidity: Number(mb.uidValidity),
      };
    } finally {
      lock.release();
    }
  }

  async function rows(folder: string) {
    return db
      .selectFrom('messages as m')
      .innerJoin('folders as f', (j) =>
        j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
      )
      .select(['m.uid', 'm.message_id', 'm.subject', 'f.uid_validity'])
      .where('m.account_id', '=', accountId)
      .where('m.folder', '=', folder)
      .orderBy('m.uid')
      .execute();
  }

  async function refsOf(folder: string): Promise<MessageRef[]> {
    return (await rows(folder)).map((r) => ({
      accountId,
      folder,
      uid: Number(r.uid),
      uidValidity: Number(r.uid_validity),
      messageId: r.message_id,
    }));
  }

  // A read under the old epoch is refused. The first one that reaches the server sees the new UIDVALIDITY
  // and starts a sync in the background, which drops the folder's rows: a read that comes while it
  // re-backfills finds no row at that UID ('gone'), one after it finds the new epoch's row. Never the new
  // message's content.
  async function expectStaleRead(read: Promise<unknown>) {
    const err = await read.then(
      (value) => {
        throw new Error(`a stale ref was read: ${JSON.stringify(value).slice(0, 200)}`);
      },
      (e: unknown) => e,
    );
    expect([
      { name: 'MessageMismatchError', code: 'uidvalidity_changed' },
      { name: 'NotFoundError', code: 'gone' },
    ]).toContainEqual({ name: (err as Error).name, code: (err as { code?: string }).code });
  }

  /** Every way a stale ref could reach the server: each one must be refused for the UIDVALIDITY. */
  async function expectAllRefused(old: MessageRef[]) {
    const [first] = old;
    if (!first) throw new Error('no ref');
    for (const ref of old) {
      await expectStaleRead(engine.fetchBody(ref));
      await expectStaleRead(engine.fetchRaw(ref));
    }
    await expect(engine.setFlags([first], ['\\Seen'], 'add')).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'uidvalidity_changed',
    });
    expect(await engine.setFlagsReport(old, ['\\Flagged'], 'add')).toEqual({
      applied: [],
      gone: [],
      refused: old.map((ref) => ({ ref, reason: 'uidvalidity_changed' })),
      skipped: [],
    });
    const moved = await engine.move(old, TARGET);
    expect(moved.moved).toEqual([]);
    expect(moved.failed).toEqual(old.map((ref) => ({ ref, reason: 'uidvalidity_changed' })));
    expect(await engine.remove(old)).toEqual(old.map((ref) => ({ ref, outcome: 'uidvalidity_changed' })));
  }

  beforeAll(async () => {
    box = await connect({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('uidvalidity-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'uv', 'uv@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [u.rows[0].id, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
    engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      env: {},
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
  }, 120_000);

  afterAll(async () => {
    await engine?.shutdown();
    await box?.logout().catch(() => {});
    await lease.dispose();
    await pool.end();
  });

  it('refuses read, flags, move and delete with an old ref, before and after the sync sees the change', async () => {
    const ids = [unique(), unique(), unique()];
    await box.mailboxCreate(FOLDER);
    await box.mailboxCreate(TARGET);
    for (const [i, id] of ids.entries()) await box.append(FOLDER, mail(id, `epoch one ${i}`));
    await engine.start(accountId);
    await engine.syncFolders(accountId);
    await engine.syncFolder(accountId, FOLDER);
    const old = await refsOf(FOLDER);
    expect(old).toHaveLength(3);
    const before = await server(FOLDER);
    expect(old.map((r) => r.uidValidity)).toEqual([
      before.uidValidity,
      before.uidValidity,
      before.uidValidity,
    ]);

    // A new epoch: same UIDs, same Message-IDs, other messages. Only the UIDVALIDITY tells them apart.
    await box.mailboxDelete(FOLDER);
    await box.mailboxCreate(FOLDER);
    for (const [i, id] of ids.entries()) await box.append(FOLDER, mail(id, `epoch two ${i}`));
    const reborn = await server(FOLDER);
    expect(reborn.uidValidity).not.toBe(before.uidValidity);
    expect(reborn.uids).toEqual(old.map((r) => r.uid));

    // 1. The engine has not synced the folder since: its rows still carry the old epoch.
    await expectAllRefused(old);
    expect(await server(FOLDER)).toEqual({ ...reborn, seen: [], flagged: [] });
    expect((await server(TARGET)).uids).toEqual([]);

    // 2. After the sync the rows are the new messages under the new UIDVALIDITY, none of the old remain.
    await engine.syncFolder(accountId, FOLDER);
    const now = await rows(FOLDER);
    expect(now.map((r) => r.subject)).toEqual(['epoch two 0', 'epoch two 1', 'epoch two 2']);
    expect(now.map((r) => Number(r.uid_validity))).toEqual([
      reborn.uidValidity,
      reborn.uidValidity,
      reborn.uidValidity,
    ]);
    await expectAllRefused(old);
    expect(await server(FOLDER)).toEqual({ ...reborn, seen: [], flagged: [] });
    expect((await server(TARGET)).uids).toEqual([]);

    // The refs of the new epoch work: the refusals were the UIDVALIDITY, not a broken folder.
    const fresh = await refsOf(FOLDER);
    const [first] = fresh;
    if (!first) throw new Error('no fresh ref');
    expect((await engine.fetchBody(first)).text).toContain('body of epoch two 0');
    await engine.setFlags([first], ['\\Seen'], 'add');
    expect((await server(FOLDER)).seen).toEqual([first.uid]);
    expect(await engine.remove([first])).toEqual([{ ref: first, outcome: 'removed' }]);
    expect((await server(FOLDER)).uids).not.toContain(first.uid);
  }, 180_000);
});
