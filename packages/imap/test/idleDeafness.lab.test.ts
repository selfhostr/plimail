import { createDb, encrypt } from '@plimail/core';
import { deliver, lab, uniqueName } from '@plimail/lab';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine } from '../src/index.ts';

// SPEC rule 37a end to end. The lab's `dovecot-noinotify` gets no inotify instance, as a Dovecot whose user
// ran out of fs.inotify.max_user_instances: an idling session hears of new mail only when Dovecot looks on its
// own, every 30 s, and nothing on the connection shows it. The engine's probe must notice and fetch the mail
// long before that, and must stay quiet on the normal Dovecot. Users are made up per run (the mailboxes live
// on the containers' tmpfs).
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;

const warnings: Record<string, unknown>[] = [];
const log = {
  debug() {},
  info() {},
  warn(o: unknown) {
    if (o && typeof o === 'object') warnings.push(o as Record<string, unknown>);
  },
  error() {},
  fatal() {},
  trace() {},
  child: () => log,
} as never;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(get: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(50);
  }
}

const mail = (user: string, id: string) =>
  [
    `Message-ID: <${id}>`,
    'From: Other <other@ext.test>',
    `To: ${user}@lab.test`,
    `Subject: idle ${id}`,
    'Date: Wed, 02 Dec 2026 10:00:00 +0000',
    '',
    'body',
    '',
  ].join('\r\n');

describe.skipIf(!url)('IDLE deafness probe in the engine', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, log);
  let userId = '';
  let engine: ImapMailEngine | undefined;
  const accounts: string[] = [];

  beforeAll(async () => {
    // the longest interval: the only interval tick runs at once (jitter 1 ms), the next one 120 s later
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, preferences)
       VALUES ('idle-deaf-lab-' || gen_random_uuid(), 'x', '{"syncInterval":120}') RETURNING id`,
    );
    userId = u.rows[0].id;
  }, 60_000);

  afterEach(async () => {
    await engine?.shutdown();
    engine = undefined;
  });

  afterAll(async () => {
    for (const id of accounts) await pool.query('DELETE FROM email_accounts WHERE id = $1', [id]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await db.destroy();
  });

  async function account(user: string, port: number): Promise<string> {
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, $2, $3, $4, $5, false, $2, $6) RETURNING id`,
      [userId, user, `${user}@lab.test`, lab.host, port, encrypt(lab.password, KEY)],
    );
    accounts.push(a.rows[0].id);
    return a.rows[0].id;
  }

  const row = (accountId: string, id: string) =>
    db
      .selectFrom('messages')
      .select('id')
      .where('account_id', '=', accountId)
      .where('folder', '=', 'INBOX')
      .where('message_id', '=', `<${id}>`)
      .executeTakeFirst();

  /** Starts the engine on the account and returns once its persistent session idles after the first ticks. */
  async function idling(accountId: string): Promise<ImapMailEngine> {
    const e = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      timings: { maxTickJitterMs: 1, idleProbeMs: 2_000, idleProbeGraceMs: 1_500 },
    });
    engine = e;
    await e.start(accountId);
    await until(
      () => e.health(accountId).lastSyncAgeMs < 60_000 && e.health(accountId).idling,
      20_000,
      'IDLE',
    );
    return e;
  }

  it('Dovecot without inotify: the mail IDLE does not announce is reported and synced within seconds', async () => {
    const user = uniqueName('idledeaf');
    const accountId = await account(user, lab.noInotify.imap.port);
    const e = await idling(accountId);
    expect(e.health(accountId)).toMatchObject({ connected: true, mode: 'idle', idling: true });

    const id = `${uniqueName('deaf')}@lab.test`;
    const sent = Date.now();
    await deliver(user, mail(user, id), { port: lab.noInotify.lmtp.port });
    // Dovecot itself would only tell the idling session about 30 s after IDLE began
    await until(() => row(accountId, id), 12_000, 'the message, well before Dovecot looks on its own');
    expect(Date.now() - sent).toBeLessThan(12_000);
    // The engine keys a connection by its mailbox (`mbx:...`), shared by the accounts on it, not by account id.
    expect(warnings).toContainEqual(expect.objectContaining({ signal: 'idle_deaf' }));
    expect(e.health(accountId).idleProbe.misses).toBeGreaterThanOrEqual(1);
    expect(e.health(accountId).idleProbe.lastMissAt).not.toBeNull();
  }, 60_000);

  it('a working IDLE (normal Dovecot) is never reported deaf', async () => {
    const user = uniqueName('idleok');
    const accountId = await account(user, lab.imap.port);
    const e = await idling(accountId);
    const deafBefore = warnings.filter((w) => w.signal === 'idle_deaf').length;
    for (let i = 0; i < 3; i++) {
      const id = `${uniqueName('ok')}@lab.test`;
      await deliver(user, mail(user, id));
      await until(() => row(accountId, id), 5_000, 'the message announced by IDLE');
      await sleep(2_500); // at least one probe after each delivery
    }
    expect(warnings.filter((w) => w.signal === 'idle_deaf')).toHaveLength(deafBefore);
    expect(e.health(accountId).idleProbe).toMatchObject({ misses: 0, lastError: null });
    expect(e.health(accountId).idleProbe.lastProbeAt).not.toBeNull();
  }, 60_000);
});
