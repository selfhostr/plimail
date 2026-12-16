import { readFileSync } from 'node:fs';
import { createServer as createTlsServer } from 'node:tls';
import type { EngineEvent, MessageRef } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createMailEngine,
  type HostPolicy,
  type HostPolicySource,
  type ImapMailEngine,
} from '../src/index.ts';

// A mailbox of this file's own (and a second one for the poll-only account). The database is the run's
// disposable PostgreSQL (labSetup.ts); the account row carries the lab password encrypted with a test key.
const lease = labUser('engine');
const USER = lease.user;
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

  // The lab serves plain text on a private address: both need the admin policy.
  const labPolicy: HostPolicy = { allowInsecureTls: true, allowPrivateHosts: true };
  const newEngine = (
    env: Record<string, string> = {},
    timings?: { maxTickJitterMs: number },
    policy: HostPolicySource = labPolicy,
  ) =>
    createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy,
      env,
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
      ...(timings ? { timings } : {}),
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
    await lease.dispose();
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

  it('applies the admin policy read before each connect: STARTTLS required, private hosts refused', async () => {
    let policy: HostPolicy = { allowInsecureTls: false, allowPrivateHosts: true };
    const engine = newEngine({}, undefined, async () => policy);
    try {
      // The lab offers no STARTTLS: without the insecure-TLS policy the engine must not log in in clear.
      await engine.start(accountId);
      expect(engine.health(accountId).connected).toBe(false);
      await engine.stop(accountId);
      policy = { allowInsecureTls: true, allowPrivateHosts: false };
      await engine.reconnect(accountId);
      expect(engine.health(accountId).connected).toBe(false);
      await engine.stop(accountId);
      policy = labPolicy;
      await engine.reconnect(accountId);
      expect(engine.health(accountId).connected).toBe(true);
    } finally {
      await engine.stop(accountId);
      await engine.shutdown();
    }
  }, 120_000);

  it('checks the certificate unless the admin allows insecure TLS, whatever the account asks', async () => {
    // A local IMAP server with a self-signed certificate; the account asks to skip the check.
    const commands: string[] = [];
    const tlsServer = createTlsServer(
      {
        cert: readFileSync(new URL('../src/conn/fixtures/test-cert.pem', import.meta.url)),
        key: readFileSync(new URL('../src/conn/fixtures/test-key.pem', import.meta.url)),
      },
      (sock) => {
        sock.on('error', () => {});
        sock.write('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n');
        let buf = '';
        sock.on('data', (d) => {
          buf += d.toString('latin1');
          for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 2);
            commands.push(line);
            // Refuses the login: the test only needs to see whether the password was sent.
            sock.end(`${line.split(' ')[0]} NO no\r\n`);
          }
        });
      },
    );
    tlsServer.on('tlsClientError', () => {});
    await new Promise<void>((r) => tlsServer.listen(0, '127.0.0.1', r));
    const port = (tlsServer.address() as { port: number }).port;
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('engine-tls-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, imap_skip_tls_verify, auth_user, auth_pass)
       VALUES ($1, 'tls', 'tls@lab.test', '127.0.0.1', $2, true, true, 'u', $3) RETURNING id`,
      [u.rows[0].id, port, encrypt('secret-password', KEY)],
    );
    const tlsAccount: string = a.rows[0].id;
    let policy: HostPolicy = { allowPrivateHosts: true };
    const engine = newEngine({}, undefined, async () => policy);
    const loggedIn = () => commands.some((c) => /\b(LOGIN|AUTHENTICATE)\b/i.test(c));
    try {
      await engine.start(tlsAccount);
      await new Promise((r) => setTimeout(r, 1_000));
      expect(commands).toEqual([]);
      expect(engine.health(tlsAccount).connected).toBe(false);
      await engine.stop(tlsAccount);
      policy = { allowPrivateHosts: true, allowInsecureTls: true };
      await engine.reconnect(tlsAccount);
      for (let i = 0; i < 100 && !loggedIn(); i++) await new Promise((r) => setTimeout(r, 50));
      expect(loggedIn()).toBe(true);
    } finally {
      await engine.stop(tlsAccount);
      await engine.shutdown();
      tlsServer.close();
      await pool.query('DELETE FROM email_accounts WHERE id = $1', [tlsAccount]);
    }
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

  it('setFlags refuses a ref read under another UIDVALIDITY or naming another message, and flags the right one', async () => {
    const id = unique();
    const uid = await other.add('INBOX', mail(id, `flags ${id}`));
    const engine = newEngine();
    try {
      await engine.start(accountId);
      await engine.syncFolder(accountId, 'INBOX');
      const ref = await refOf(id);
      expect((await server('INBOX')).seen).not.toContain(uid);

      const renumbered = { ...ref, uidValidity: (ref.uidValidity ?? 0) + 1 };
      await expect(engine.setFlags([renumbered], ['\\Seen'], 'add')).rejects.toMatchObject({
        name: 'MessageMismatchError',
        code: 'uidvalidity_changed',
      });
      const someoneElse = { ...ref, messageId: `<${unique()}>` };
      expect(await engine.setFlagsReport([someoneElse], ['\\Seen'], 'add')).toEqual({
        applied: [],
        gone: [],
        refused: [{ ref: someoneElse, reason: 'mismatch' }],
        skipped: [],
      });
      expect((await server('INBOX')).seen).not.toContain(uid);

      await engine.setFlags([ref], ['\\Seen'], 'add');
      expect((await server('INBOX')).seen).toContain(uid);
    } finally {
      await engine.shutdown();
      await other.expunge('INBOX', uid);
    }
  }, 120_000);

  it('past IMAP_MAX_PERSISTENT_PER_HOST=1 the second account polls, and still gets new mail and folder counts', async () => {
    // this account is created after the first one, so it is the one over the budget; a 15 s interval keeps the test short
    const lease2 = labUser('engine-poll');
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, preferences)
       VALUES ('engine-lab-poll-' || gen_random_uuid(), 'x', '{"syncInterval":15}') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u2', 'u2@lab.test', $2, $3, false, $5, $4) RETURNING id`,
      [u.rows[0].id, lab.host, lab.imap.port, encrypt(lab.password, KEY), lease2.user],
    );
    const polled: string = a.rows[0].id;
    const other2 = await OtherClient.open({ user: lease2.user });
    const engine = newEngine({ IMAP_MAX_PERSISTENT_PER_HOST: '1' }, { maxTickJitterMs: 1_000 });
    const events: EngineEvent[] = [];
    engine.on('new_messages', (e) => events.push(e));
    engine.on('folder_counts', (e) => events.push(e));
    engine.on('account_error', (e) => events.push(e));
    const added: Array<[string, number]> = [];
    const archiveRow = () =>
      db
        .selectFrom('folders')
        .select(['server_total_count', 'server_counts_at'])
        .where('account_id', '=', polled)
        .where('path', '=', 'Archive')
        .executeTakeFirst();
    try {
      await engine.start(accountId);
      await engine.start(polled);
      expect(engine.health(accountId)).toMatchObject({ connected: true, mode: 'idle' });
      expect(engine.health(polled)).toMatchObject({ connected: true, mode: 'poll', idling: false });

      // the first tick already asked STATUS on its own connection
      await until(
        () => events.some((e) => e.type === 'folder_counts' && e.accountId === polled),
        20_000,
        'folder_counts for the poll-only account',
      );

      const inboxId = unique();
      added.push(['INBOX', await other2.add('INBOX', mail(inboxId, `poll ${inboxId}`))]);
      const archiveId = unique();
      added.push(['Archive', await other2.add('Archive', mail(archiveId, `archived ${archiveId}`))]);
      const look = await connect({ user: lease2.user });
      const status = await look.status('Archive', { messages: true });
      const archiveTotal = status ? status.messages : undefined;
      await look.logout();

      await until(
        () =>
          events.find(
            (e) =>
              e.type === 'new_messages' &&
              e.accountId === polled &&
              e.messages.some((m) => m.subject === `poll ${inboxId}`),
          ),
        40_000,
        'new mail on the poll-only account',
      );
      // Archive is not INBOX: only its STATUS on the tick can tell it changed, and the same tick syncs it
      const synced = async () => {
        const row = await db
          .selectFrom('messages')
          .select('id')
          .where('account_id', '=', polled)
          .where('folder', '=', 'Archive')
          .where('message_id', '=', `<${archiveId}>`)
          .executeTakeFirst();
        const counts = await archiveRow();
        return row && Number(counts?.server_total_count) === archiveTotal ? counts : undefined;
      };
      const deadline = Date.now() + 40_000;
      let done = await synced();
      while (!done && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 250));
        done = await synced();
      }
      expect(Number(done?.server_total_count)).toBe(archiveTotal);

      // nothing but the tick's own connection served it: no pool was opened past the host budget
      const conn = (engine as unknown as { conn: { health(id: string): { pool: { size: number } } } }).conn;
      expect(conn.health(polled).pool.size).toBe(0);
      expect(events.filter((e) => e.type === 'account_error')).toEqual([]);
    } finally {
      await engine.shutdown();
      for (const [folder, uid] of added) await other2.expunge(folder, uid);
      await other2.close();
      await lease2.dispose();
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
