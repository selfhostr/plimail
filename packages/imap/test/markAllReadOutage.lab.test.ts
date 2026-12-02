import { createDb, encrypt } from '@plimail/core';
import { connect, lab, OtherClient, toxiproxy } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine } from '../src/index.ts';

// A mark all read whose server pass hits an outage longer than its retries (0 s, +5 s, +30 s) and than the
// 30 s local-wins window. The engine reaches Dovecot through a Toxiproxy proxy of this file's own, so the
// cut touches neither the shared `imap` proxy nor another test. u3, in a folder of its own.
// PLIMAIL_LAB_PROXY_HOST: where the proxy's port is reachable when the lab does not publish 1150-1199.
const USER = 'u3';
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const PROXY_HOST = process.env.PLIMAIL_LAB_PROXY_HOST ?? lab.host;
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
const mail = (subject: string) =>
  `Message-ID: <${unique()}>\r\nFrom: other@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nhello ${subject}\r\n`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!url)('mark all read through an outage longer than its retries', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const folder = `MarkAllRead-${Date.now()}`;
  const proxy = `markallread-${process.pid}-${Date.now()}`;
  let port = 0;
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

  async function rows(): Promise<Array<{ uid: number; read: boolean; heldMs: number | null }>> {
    const r = await pool.query(
      `SELECT uid, is_read, EXTRACT(EPOCH FROM now() - read_changed_at) * 1000 AS age
         FROM messages WHERE account_id = $1 AND folder = $2 ORDER BY uid`,
      [accountId, folder],
    );
    return r.rows.map((x) => ({
      uid: Number(x.uid),
      read: x.is_read,
      heldMs: x.age === null ? null : Number(x.age),
    }));
  }

  beforeAll(async () => {
    // a free port in the published range: another file may hold one
    const start = Math.floor(Math.random() * 50);
    for (let i = 0; i < 50 && !port; i++) {
      const p = 1150 + ((start + i) % 50);
      await toxiproxy.createProxy(proxy, p).then(
        () => {
          port = p;
        },
        () => {},
      );
    }
    if (!port) throw new Error('no free Toxiproxy port in 1150-1199');
    other = await OtherClient.open({ user: USER });
    reader = await connect({ user: USER });
    await reader.mailboxCreate(folder);
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('markallread-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u3', 'u3@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [u.rows[0].id, PROXY_HOST, port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
    engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      env: { ALLOW_PRIVATE_IMAP_HOSTS: 'true' },
      backfill: { batchSize: 200, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
    await engine.start(accountId);
  }, 120_000);

  afterAll(async () => {
    await engine?.stop(accountId);
    await engine?.shutdown();
    if (port) await toxiproxy.deleteProxy(proxy).catch(() => {});
    await reader?.mailboxDelete(folder).catch(() => {});
    await other?.close();
    await reader?.logout().catch(() => {});
    await pool.end();
  });

  it('keeps the rows read through the outage and reaches the server after the reconnect', async () => {
    const uids = [
      await other.add(folder, mail('a')),
      await other.add(folder, mail('b')),
      await other.add(folder, mail('c')),
    ];
    await engine.syncFolder(accountId, folder);
    expect((await rows()).map((r) => r.read)).toEqual([false, false, false]);

    // what the API does first: the rows read, stamped now
    await pool.query(
      `UPDATE messages SET is_read = true, read_changed_at = now() WHERE account_id = $1 AND folder = $2`,
      [accountId, folder],
    );
    await toxiproxy.cut(proxy);
    const clickedAt = Date.now();
    // every retry (0 s, +5 s, +30 s) meets the cut: the call fails, the operation stays queued
    await expect(engine.markAllRead(accountId, folder)).rejects.toThrow();
    // arrives during the outage, after the click: never marked
    const late = await other.add(folder, mail('late'));
    // well past the 30 s window of the click's stamp
    await sleep(Math.max(0, clickedAt + 45_000 - Date.now()));
    for (const r of await rows()) {
      expect(r.read).toBe(true);
      // the stamp was renewed by the engine, so the next sync keeps the rows read
      expect(r.heldMs).toBeLessThan(30_000);
    }
    expect(await seen()).toEqual([]);

    await toxiproxy.heal(proxy);
    await engine.reconnect(accountId);
    for (let i = 0; i < 60 && (await seen()).length < uids.length; i++) await sleep(500);
    expect(await seen()).toEqual(uids);
    await engine.syncFolder(accountId, folder);
    const after = await rows();
    expect(after.filter((r) => uids.includes(r.uid)).every((r) => r.read)).toBe(true);
    expect(after.find((r) => r.uid === late)?.read).toBe(false);
  }, 180_000);
});
