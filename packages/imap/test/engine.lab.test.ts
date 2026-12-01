import type { EngineEvent, MessageRef } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { connect, lab, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine } from '../src/index.ts';

// u1 (shared with conn.lab.test.ts; lab files run one at a time). The database is a disposable
// PostgreSQL loaded with the schema; the account row carries the lab password encrypted with a test key.
const USER = 'u1';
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
  [
    `Message-ID: <${id}>`,
    'From: Other <other@lab.test>',
    `To: ${USER}@lab.test`,
    `Subject: ${subject}`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '',
    `<p onclick="steal()">Hello ${subject}</p><script>alert(1)</script>`,
    '',
  ].join('\r\n');

async function until<T>(get: () => T | undefined | null | false, ms: number, what: string): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(!url)('MailEngine on Dovecot and Postgres', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let other: OtherClient;
  let reader: ImapFlow;

  const newEngine = (env: Record<string, string> = {}) =>
    createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      env: { ALLOW_PRIVATE_IMAP_HOSTS: 'true', ...env },
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });

  async function server(path: string) {
    const lock = await reader.getMailboxLock(path);
    try {
      await reader.noop();
      const uids = await reader.search({ all: true }, { uid: true });
      const seen = await reader.search({ seen: true }, { uid: true });
      const mb = reader.mailbox;
      if (!Array.isArray(uids) || !Array.isArray(seen) || !mb) throw new Error('read');
      return {
        uids: uids.sort((a, b) => a - b),
        seen: seen.sort((a, b) => a - b),
        uidValidity: Number(mb.uidValidity),
      };
    } finally {
      lock.release();
    }
  }

  async function refOf(messageId: string, folder = 'INBOX'): Promise<MessageRef> {
    const row = await db
      .selectFrom('messages as m')
      .innerJoin('folders as f', (j) =>
        j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
      )
      .select(['m.uid', 'm.message_id', 'f.uid_validity'])
      .where('m.account_id', '=', accountId)
      .where('m.folder', '=', folder)
      .where('m.message_id', '=', `<${messageId}>`)
      .executeTakeFirstOrThrow();
    return {
      accountId,
      folder,
      uid: Number(row.uid),
      uidValidity: Number(row.uid_validity),
      messageId: row.message_id,
    };
  }

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    reader = await connect({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('engine-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u1', 'u1@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [u.rows[0].id, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 120_000);

  afterAll(async () => {
    await other?.close();
    await reader?.logout().catch(() => {});
    await pool.end();
  });

  it('syncs, pushes new mail over IDLE, reads, moves, and refuses a wrong Message-ID', async () => {
    const engine: ImapMailEngine = newEngine();
    const events: EngineEvent[] = [];
    engine.on('new_messages', (e) => events.push(e));
    engine.on('account_error', (e) => events.push(e));
    try {
      await engine.start(accountId);
      await engine.start(accountId); // idempotent
      expect(engine.health(accountId)).toMatchObject({ connected: true, mode: 'idle', lastError: null });

      // INBOX in the cache matches the server
      const inbox = await server('INBOX');
      const rows = await db
        .selectFrom('messages')
        .select('uid')
        .where('account_id', '=', accountId)
        .where('folder', '=', 'INBOX')
        .execute();
      expect(rows.map((r) => Number(r.uid)).sort((a, b) => a - b)).toEqual(inbox.uids);

      // new mail from another client arrives through IDLE, without waiting for the interval tick
      await until(() => engine.health(accountId).idling, 10_000, 'IDLE');
      const id = unique();
      const sentAt = Date.now();
      await other.add('INBOX', mail(id, `engine ${id}`));
      const arrived = await until(
        () =>
          events.find(
            (e) => e.type === 'new_messages' && e.messages.some((m) => m.subject === `engine ${id}`),
          ),
        3_000,
        'new_messages',
      );
      expect(Date.now() - sentAt).toBeLessThan(3_000);
      expect(arrived).toMatchObject({ accountId, folder: 'INBOX', count: 1 });

      // the body comes back sanitized
      const ref = await refOf(id);
      const body = await engine.fetchBody(ref);
      expect(body.html).toContain('Hello engine');
      expect(body.html).not.toMatch(/<script|onclick/i);

      // move to Archive: gone from INBOX, present in Archive under the reported UID
      const moved = await engine.move([ref], 'Archive');
      expect(moved.failed).toEqual([]);
      expect(moved.moved).toHaveLength(1);
      const newUid = moved.moved[0]?.newUid;
      expect(newUid).toBeTypeOf('number');
      expect((await server('INBOX')).uids).not.toContain(ref.uid);
      const archive = await server('Archive');
      expect(archive.uids).toContain(newUid);

      // a remove whose Message-ID is not the server's is refused and the message stays
      const archived: MessageRef = {
        accountId,
        folder: 'Archive',
        uid: newUid as number,
        uidValidity: archive.uidValidity,
        messageId: `<${unique()}>`,
      };
      expect(await engine.remove([archived])).toEqual([{ ref: archived, outcome: 'mismatch' }]);
      expect((await server('Archive')).uids).toContain(newUid);
      // so is one read under another UIDVALIDITY, even with the right Message-ID
      const renumbered = { ...archived, messageId: `<${id}>`, uidValidity: archive.uidValidity + 1 };
      expect(await engine.remove([renumbered])).toEqual([
        { ref: renumbered, outcome: 'uidvalidity_changed' },
      ]);
      expect((await server('Archive')).uids).toContain(newUid);

      // the right one goes, then is gone
      const right = { ...archived, messageId: `<${id}>` };
      expect(await engine.remove([right])).toEqual([{ ref: right, outcome: 'removed' }]);
      expect(await engine.remove([right])).toEqual([{ ref: right, outcome: 'gone' }]);

      expect(events.filter((e) => e.type === 'account_error')).toEqual([]);
    } finally {
      await engine.stop(accountId);
      await engine.shutdown();
    }
    expect(engine.health(accountId)).toMatchObject({ connected: false, mode: null });
  }, 120_000);

  it('in read-only mode leaves the INBOX untouched by move, remove and setFlags', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id, `read-only ${id}`));
    const engine = newEngine({ IMAP_READ_ONLY: '1' });
    try {
      await engine.start(accountId);
      await engine.syncFolder(accountId, 'INBOX');
      const before = await server('INBOX');
      expect(before.uids).toContain(uid);
      expect(before.seen).not.toContain(uid);
      const ref = await refOf(id);

      const moved = await engine.move([ref], 'Archive');
      expect(moved).toEqual({ moved: [], failed: [{ ref, reason: 'not_moved' }] });
      expect(await engine.remove([ref])).toEqual([{ ref, outcome: 'failed' }]);
      await expect(engine.setFlags([ref], ['\\Seen'], 'add')).rejects.toThrow(/read-only/);
      // reading a body would set \Seen on a SELECTed mailbox: read-only opens it with EXAMINE
      await engine.fetchBody(ref);

      expect(await server('INBOX')).toEqual(before);
    } finally {
      await engine.shutdown();
      await other.expunge('INBOX', uid);
    }
  }, 120_000);

  it('gives INBOX rows a snippet after the backfill without anyone opening the message', async () => {
    const id = unique();
    // read mail: the body prefetch only warms unread INBOX mail, so only the indexer can fill the preview
    const uid = await other.add('INBOX', mail(id, `snippet ${id}`), ['\\Seen']);
    const engine = newEngine();
    try {
      await engine.start(accountId);
      await engine.syncFolder(accountId, 'INBOX');
      const row = () =>
        db
          .selectFrom('messages')
          .select(['snippet', 'body_html'])
          .where('account_id', '=', accountId)
          .where('message_id', '=', `<${id}>`)
          .executeTakeFirst();
      await engine.reindex(accountId);
      const deadline = Date.now() + 60_000;
      let snippet = '';
      while (Date.now() < deadline && !snippet) {
        snippet = (await row())?.snippet ?? '';
        if (!snippet) await new Promise((r) => setTimeout(r, 250));
      }
      expect(snippet).toContain('Hello');
      // no body was fetched: the message was never opened
      expect((await row())?.body_html ?? null).toBeNull();
    } finally {
      await engine.shutdown();
      await other.expunge('INBOX', uid);
    }
  }, 120_000);
});
