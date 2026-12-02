import type { EngineEventOf } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient, toxiproxy } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type ImapMailEngine, type WithClient } from '../src/index.ts';

// Rule 37 end to end. The engine's live session (and its pool) goes through Toxiproxy, which is frozen
// while another client APPENDs straight to Dovecot: the EXISTS that Dovecot sends the idling session never
// arrives, and the connection still looks healthy. The probe's independent login goes straight to Dovecot,
// so it sees what the live session missed. u3 is shared with actions.lab.test.ts and sync.lab.test.ts (lab
// files run one at a time); this file only adds and removes its own messages.
const lease = labUser('staleness2');
const USER = lease.user;
afterAll(() => lease.dispose());
let proxy: toxiproxy.LabProxy;
afterAll(() => proxy?.remove());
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

const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test`;
const mail = (id: string) =>
  [
    `Message-ID: <${id}>`,
    'From: Other <other@lab.test>',
    `To: ${USER}@lab.test`,
    `Subject: stale ${id}`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    '',
    'body',
    '',
  ].join('\r\n');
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

describe.skipIf(!url)('INBOX staleness probe in the engine, on Dovecot through Toxiproxy', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, log);
  let accountId = '';
  let other: OtherClient;
  let engine: ImapMailEngine | undefined;
  const added: number[] = [];

  const row = (id: string) =>
    db
      .selectFrom('messages')
      .select(['id', 'uid'])
      .where('account_id', '=', accountId)
      .where('folder', '=', 'INBOX')
      .where('message_id', '=', `<${id}>`)
      .executeTakeFirst();

  beforeAll(async () => {
    proxy = await toxiproxy.createProxy('staleness');
    other = await OtherClient.open({ user: USER });
    // the longest interval: no interval tick (which would sync INBOX over the pool) during the test
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, preferences)
       VALUES ('stale-engine-lab-' || gen_random_uuid(), 'x', '{"syncInterval":120}') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, $2, $3, $4, $5, false, $2, $6) RETURNING id`,
      [u.rows[0].id, USER, `${USER}@lab.test`, lab.host, proxy.port, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await engine?.shutdown();
    await proxy.heal();
    for (const uid of added) await other.expunge('INBOX', uid);
    await other?.close();
    await pool.query('DELETE FROM email_accounts WHERE id = $1', [accountId]);
    await db.destroy();
  });

  it('a persistent session that missed an EXISTS is reported stale, recycled, and the message synced', async () => {
    const events: EngineEventOf<'new_messages'>[] = [];
    engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      // the first interval tick runs at once, the next one 120 s later
      timings: { maxTickJitterMs: 1 },
    });
    engine.on('new_messages', (e) => events.push(e));
    (engine as unknown as { conn: { withFreshLogin: WithClient } }).conn.withFreshLogin = async (_id, fn) => {
      const client = await connect({ user: USER });
      try {
        return await fn(client);
      } finally {
        client.close();
      }
    };

    // the probe needs a cached INBOX to compare with
    const seedId = unique();
    added.push(await other.add('INBOX', mail(seedId)));
    await engine.start(accountId);
    await until(() => row(seedId), 20_000, 'the initial INBOX sync');
    const live = engine;
    await until(() => live.health(accountId).idling, 10_000, 'IDLE');

    const id = unique();
    // a frozen transport: no byte gets through, and none is lost (healing delivers them)
    await proxy.latency(600_000);
    try {
      added.push(await other.add('INBOX', mail(id)));
      await sleep(2_000); // Dovecot tells the idling session at once
      // nothing looks wrong, and the cache does not have it
      expect(engine.health(accountId)).toMatchObject({ connected: true, mode: 'idle', idling: true });
      expect(await row(id)).toBeUndefined();

      await (engine as unknown as { staleness: { checkAll(): Promise<void> } }).staleness.checkAll();
      expect(engine.health(accountId).staleness).toMatchObject({
        lastMissed: 1,
        recycled: 1,
        lastError: null,
      });
      expect(warnings).toContainEqual(
        expect.objectContaining({ accountId, signal: 'staleness_missed_mail', missed: 1 }),
      );
    } finally {
      // the recycled connection reconnects through the proxy: let it through
      await proxy.heal();
    }

    // The new connection's tick syncs it, and the session idles again. A sync commits its rows batch by batch
    // and announces them once it settles (checkpoint, rules), so the row can be read a moment before its
    // new_messages: wait for the announcement, then check that the row it names is already in the cache.
    const announced = await until(
      () =>
        events.find(
          (e) =>
            e.accountId === accountId &&
            e.folder === 'INBOX' &&
            e.messages.some((m) => m.subject === `stale ${id}`),
        ),
      20_000,
      'the announcement of the missed message',
    );
    const cached = await row(id);
    expect(cached).toBeDefined();
    expect(announced.messages).toContainEqual(
      expect.objectContaining({ id: cached?.id, subject: `stale ${id}` }),
    );
    await until(() => live.health(accountId).idling, 10_000, 'IDLE on the new connection');
  }, 120_000);
});
