import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { EngineEvent } from '@plimail/contract';
import { createDb, EventBus, encrypt } from '@plimail/core';
import { lab, labUser, OtherClient } from '@plimail/lab';
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine } from '../src/index.ts';

// #49 phase 2: two Plimail users each hold an account on the same real mailbox (same host, login and
// password). The engine opens one connection set for that mailbox, while each account keeps its own rows,
// its own local state and its own events, published to its own user only.
const lease = labUser('shared');
const USER = lease.user;
afterAll(() => lease.dispose());
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const COMPOSE = fileURLToPath(new URL('../../../lab/compose.yml', import.meta.url));
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

async function until<T>(
  get: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  ms: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const mail = (subject: string) =>
  `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test>\r\nFrom: a@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Thu, 03 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

/** IMAP sessions Dovecot holds for the user (`doveadm who`), or null when the lab's container is out of reach. */
function dovecotSessions(user: string): number | null {
  try {
    const out = execFileSync(
      'docker',
      ['compose', '-f', COMPOSE, 'exec', '-T', 'dovecot', 'doveadm', 'who', '-1', user],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 },
    );
    return out.split('\n').filter((l) => l.startsWith(`${user} `) && /\bimap\b/.test(l)).length;
  } catch {
    return null;
  }
}

type Counted = { client: ImapFlow; persistent: boolean; pass: string | undefined };

function countingFactory() {
  const clients: Counted[] = [];
  const factory = (o: ImapFlowOptions) => {
    const client = new ImapFlow(o);
    clients.push({ client, persistent: o.disableAutoIdle === false, pass: o.auth?.pass });
    return client;
  };
  const live = (pass = lab.password) => clients.filter((c) => c.pass === pass && c.client.usable);
  return { factory, clients, live };
}

describe.skipIf(!url)('one IMAP connection set per real mailbox, shared by two users', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let other: OtherClient;
  const users: string[] = [];
  let a1 = ''; // user 1
  let a2 = ''; // user 2, same mailbox, same password
  let a3 = ''; // user 2, same mailbox, a wrong password

  async function addUser(): Promise<string> {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('shared-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    users.push(u.rows[0].id);
    return u.rows[0].id;
  }
  async function addAccount(userId: string, password: string): Promise<string> {
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'shared', $2, $3, $4, false, $5, $6) RETURNING id`,
      [userId, `${USER}@lab.test`, lab.host, lab.imap.port, USER, encrypt(password, KEY)],
    );
    return a.rows[0].id;
  }
  const rows = async (accountId: string, subject: string) =>
    (
      await pool.query(
        `SELECT id, account_id, category FROM messages WHERE account_id = $1 AND folder = 'INBOX' AND subject = $2`,
        [accountId, subject],
      )
    ).rows as Array<{ id: string; account_id: string; category: string | null }>;

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    await other.add('INBOX', mail('shared first'));
    const u1 = await addUser();
    const u2 = await addUser();
    a1 = await addAccount(u1, lab.password);
    a2 = await addAccount(u2, lab.password);
    a3 = await addAccount(u2, 'not-the-password');
  }, 120_000);

  afterAll(async () => {
    await other?.close();
    if (users.length)
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users]).catch(() => {});
    await pool.end();
  });

  it('shares the sessions, keeps rows, state and events apart, and survives one account leaving', async () => {
    const counter = countingFactory();
    const bus = new EventBus();
    const [u1, u2] = users as [string, string];
    const heard = new Map<string, EngineEvent[]>([
      [u1, []],
      [u2, []],
    ]);
    bus.subscribe((userId, e) => heard.get(userId)?.push(e));
    const engine: ImapMailEngine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      bus,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
      createClient: counter.factory,
    });
    try {
      await engine.start(a1);
      await engine.start(a2);
      // each account has its own row of the one message
      const r1 = await until(async () => (await rows(a1, 'shared first'))[0], 30_000, 'a1 row');
      const r2 = await until(async () => (await rows(a2, 'shared first'))[0], 30_000, 'a2 row');
      expect(r1.id).not.toBe(r2.id);
      expect(engine.health(a1)).toMatchObject({ connected: true, mode: 'idle' });
      expect(engine.health(a2)).toMatchObject({ connected: true, mode: 'idle' });

      // one IDLE session for the mailbox, not one per account; the server sees what the engine opened
      await until(() => engine.health(a2).idling, 15_000, 'IDLE');
      expect(counter.live().filter((c) => c.persistent)).toHaveLength(1);
      // the server side agrees: the engine's sessions, plus the test's own OtherClient
      if (dovecotSessions(USER) !== null)
        await until(() => dovecotSessions(USER) === counter.live().length + 1, 10_000, 'doveadm who');

      // local-only state stays with its account across a sync of the other
      await pool.query(`UPDATE messages SET category = 'shared-lab-local' WHERE id = $1`, [r1.id]);
      await engine.syncFolder(a2, 'INBOX');
      await engine.syncFolder(a1, 'INBOX');
      expect((await rows(a1, 'shared first'))[0]?.category).toBe('shared-lab-local');
      expect((await rows(a2, 'shared first'))[0]?.category).not.toBe('shared-lab-local');

      // new mail: IDLE on the one session; each user hears of it for their own account only
      for (const list of heard.values()) list.length = 0;
      await other.add('INBOX', mail('shared second'));
      const news = (userId: string) =>
        (heard.get(userId) ?? []).filter(
          (e) => e.type === 'new_messages' && 'folder' in e && e.folder === 'INBOX',
        );
      await until(() => news(u1).length > 0 && news(u2).length > 0, 30_000, 'new_messages for both users');
      const accountsOf = (userId: string) =>
        new Set(
          (heard.get(userId) ?? []).map((e) => ('accountId' in e ? e.accountId : null)).filter(Boolean),
        );
      expect([...accountsOf(u1)]).toEqual([a1]);
      expect([...accountsOf(u2)]).toEqual([a2]);
      expect(await rows(a1, 'shared second')).toHaveLength(1);
      expect(await rows(a2, 'shared second')).toHaveLength(1);

      // a wrong password never rides on the shared session: it logs in on its own, fails, and only its
      // owner hears of it
      for (const list of heard.values()) list.length = 0;
      await engine.start(a3);
      expect(counter.clients.some((c) => c.pass === 'not-the-password')).toBe(true);
      expect(engine.health(a3).connected).toBe(false);
      await until(
        () => (heard.get(u2) ?? []).some((e) => e.type === 'account_error' && e.accountId === a3),
        15_000,
        'account_error for a3',
      );
      expect((heard.get(u1) ?? []).some((e) => e.type === 'account_error')).toBe(false);
      expect(engine.health(a1).connected).toBe(true);
      expect(engine.health(a2).connected).toBe(true);
      const stored = await pool.query(
        'SELECT id, sync_error FROM email_accounts WHERE id = ANY($1::uuid[])',
        [[a1, a2]],
      );
      expect(stored.rows.map((r) => r.sync_error)).toEqual([null, null]);
      await engine.stop(a3);

      // user 1 removes the account: user 2's goes on on the same session
      const [idle] = counter.live().filter((c) => c.persistent);
      await engine.stop(a1);
      expect(idle?.client.usable).toBe(true);
      for (const list of heard.values()) list.length = 0;
      await other.add('INBOX', mail('shared third'));
      await until(() => news(u2).length > 0, 30_000, 'new_messages for user 2 after user 1 left');
      expect(news(u1)).toEqual([]);
      expect(await rows(a2, 'shared third')).toHaveLength(1);
      expect(await rows(a1, 'shared third')).toHaveLength(0);
    } finally {
      await engine.shutdown();
    }
    // nothing left open once the engine shut down
    expect(counter.live()).toEqual([]);
  }, 120_000);

  it('without sharing (IMAP_SHARED_CONNECTIONS=0) each account idles on a session of its own', async () => {
    const counter = countingFactory();
    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      env: { IMAP_SHARED_CONNECTIONS: '0' },
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      createClient: counter.factory,
    });
    try {
      await engine.start(a1);
      await engine.start(a2);
      await until(() => counter.live().filter((c) => c.persistent).length === 2, 15_000, 'two IDLE sessions');
    } finally {
      await engine.shutdown();
    }
  }, 60_000);
});
