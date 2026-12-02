import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import type { MessageRef } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { lab, labUser, OtherClient, toxiproxy } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine } from '../src/index.ts';

// The first user holds the one persistent connection of IMAP_MAX_PERSISTENT_PER_HOST=1, the other two poll. They
// reach Dovecot through a Toxiproxy proxy of this file's own, which nothing else uses, so every socket of this
// process open to that port is one of their engine sessions.
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const leases = [labUser('budget-lead'), labUser('budget-a'), labUser('budget-b')] as const;
const LEADER = leases[0].user;
const POLLED = [leases[1].user, leases[2].user] as const;
let proxy: toxiproxy.LabProxy;
const PER_ACCOUNT = 6;
// two poll ticks at once per host (backgroundConnMaxPerHost), plus the one command each account runs at a time
const BUDGET = 2 + POLLED.length;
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
const mail = (id: string, user: string) =>
  [
    `Message-ID: <${id}>`,
    'From: Other <other@lab.test>',
    `To: ${user}@lab.test`,
    `Subject: budget ${id}`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'hello',
    '',
  ].join('\r\n');

/** Sockets of this process connected to `port`, from /proc. */
function socketsTo(port: number): number {
  const inodes = new Set<string>();
  for (const fd of readdirSync('/proc/self/fd')) {
    try {
      const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/self/fd/${fd}`));
      if (m?.[1]) inodes.add(m[1]);
    } catch {
      // closed while listing
    }
  }
  let n = 0;
  for (const file of ['/proc/self/net/tcp', '/proc/self/net/tcp6']) {
    for (const line of readFileSync(file, 'utf8').split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      // st 01 = ESTABLISHED
      if (cols[3] !== '01' || !cols[9] || !inodes.has(cols[9])) continue;
      if (Number.parseInt(cols[2]?.split(':').at(-1) ?? '', 16) === port) n++;
    }
  }
  return n;
}

async function until<T>(
  get: () => Promise<T | undefined | null | false>,
  ms: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe.skipIf(!url)('poll-only accounts keep the per-host budget through user actions', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const ids = new Map<string, string>();
  const others = new Map<string, OtherClient>();
  const added: Array<[string, string, number]> = [];

  async function addAccount(user: string, port: number): Promise<string> {
    // a 15 s interval keeps the wait for the next tick short
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, preferences)
       VALUES ('budget-lab-' || gen_random_uuid(), 'x', '{"syncInterval":15}') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, $2, $3, $4, $5, false, $2, $6) RETURNING id`,
      [u.rows[0].id, user, `${user}@lab.test`, lab.host, port, encrypt(lab.password, KEY)],
    );
    return a.rows[0].id;
  }

  const refsIn = async (accountId: string, folder: string, messageIds: string[]): Promise<MessageRef[]> => {
    const rows = await db
      .selectFrom('messages as m')
      .innerJoin('folders as f', (j) =>
        j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
      )
      .select(['m.uid', 'm.message_id', 'f.uid_validity'])
      .where('m.account_id', '=', accountId)
      .where('m.folder', '=', folder)
      .where(
        'm.message_id',
        'in',
        messageIds.map((id) => `<${id}>`),
      )
      .execute();
    return rows.map((r) => ({
      accountId,
      folder,
      uid: Number(r.uid),
      uidValidity: Number(r.uid_validity),
      messageId: r.message_id,
    }));
  };

  beforeAll(async () => {
    // created in this order, so the leader is the oldest and holds the persistent connection
    proxy = await toxiproxy.createProxy('budget');
    ids.set(LEADER, await addAccount(LEADER, lab.imap.port));
    for (const user of POLLED) {
      ids.set(user, await addAccount(user, proxy.port));
      others.set(user, await OtherClient.open({ user }));
    }
  }, 120_000);

  afterAll(async () => {
    for (const [user, folder, uid] of added) await others.get(user)?.expunge(folder, uid);
    for (const other of others.values()) await other.close();
    await proxy?.remove();
    for (const l of leases) await l.dispose();
    await pool.end();
  });

  it('a burst of moves and copies opens no connection past the budget, and the next tick settles it', async () => {
    const seeded = new Map<string, string[]>();
    for (const user of POLLED) {
      const messageIds = Array.from({ length: PER_ACCOUNT }, unique);
      for (const id of messageIds) {
        const other = others.get(user) as OtherClient;
        added.push([user, 'INBOX', await other.add('INBOX', mail(id, user))]);
      }
      seeded.set(user, messageIds);
    }
    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      env: { IMAP_MAX_PERSISTENT_PER_HOST: '1' },
      timings: { maxTickJitterMs: 1_000 },
    });
    // the pool of each poll-only account: the actions run one at a time, so one session is all they need
    const conn = (engine as unknown as { conn: { health(id: string): { pool: { size: number } } } }).conn;
    let peak = 0;
    let peakPool = 0;
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        peak = Math.max(peak, socketsTo(proxy.port));
        for (const user of POLLED)
          peakPool = Math.max(peakPool, conn.health(ids.get(user) as string).pool.size);
        await new Promise((r) => setTimeout(r, 2));
      }
    })();
    try {
      for (const id of ids.values()) await engine.start(id);
      for (const user of POLLED)
        expect(engine.health(ids.get(user) as string)).toMatchObject({ mode: 'poll' });
      const inbox = new Map<string, MessageRef[]>();
      for (const user of POLLED) {
        const accountId = ids.get(user) as string;
        const messageIds = seeded.get(user) as string[];
        inbox.set(
          user,
          await until(
            async () => {
              const refs = await refsIn(accountId, 'INBOX', messageIds);
              return refs.length === PER_ACCOUNT && refs;
            },
            40_000,
            `the seeded INBOX of ${user}`,
          ),
        );
        // the first tick is over, folders it queued included: a big one (a Bulk left by another run)
        // would otherwise hold the burst's resyncs behind it until its backfill is done
        await until(
          async () => engine.health(accountId).lastSyncAt !== null,
          120_000,
          `the first tick of ${user}`,
        );
      }

      // Each account works through its messages one action at a time, the two accounts side by side.
      // Half the moves name a message another client already deleted, so the engine resyncs INBOX after
      // them; every copy resyncs its target.
      peak = 0;
      peakPool = 0;
      // a little latency, as a real server has, so a sync started beside the next action overlaps it
      await proxy.latency(20);
      const copied = new Map<string, string[]>();
      await Promise.all(
        POLLED.map(async (user) => {
          const refs = inbox.get(user) as MessageRef[];
          const other = others.get(user) as OtherClient;
          const done: string[] = [];
          copied.set(user, done);
          for (const [i, ref] of refs.entries()) {
            if (i % 2 === 1) await other.expunge('INBOX', ref.uid);
            const { moved } = await engine.move([ref], 'Archive');
            const newUid = moved[0]?.newUid;
            if (newUid) {
              added.push([user, 'Archive', newUid]);
              // the INBOX UIDVALIDITY says nothing of Archive's: the copy proves the message by its Message-ID
              const { uidValidity: _inbox, ...moved } = ref;
              const [copy] = await engine.copy([{ ...moved, folder: 'Archive', uid: newUid }], 'Trash');
              if (copy?.newUid) added.push([user, 'Trash', copy.newUid]);
              done.push((ref.messageId ?? '').slice(1, -1));
            }
          }
        }),
      );
      // background syncs started by the burst would still be running here
      await new Promise((r) => setTimeout(r, 1_000));
      await proxy.heal();
      expect(peakPool).toBe(1);
      expect(peak).toBeLessThanOrEqual(BUDGET);

      // the next tick syncs what the actions touched, on its own connection
      for (const user of POLLED) {
        const accountId = ids.get(user) as string;
        const messageIds = seeded.get(user) as string[];
        const moved = copied.get(user) as string[];
        expect(moved).toHaveLength(PER_ACCOUNT / 2);
        await until(
          async () =>
            (await refsIn(accountId, 'Trash', moved)).length === moved.length &&
            (await refsIn(accountId, 'INBOX', messageIds)).length === 0,
          60_000,
          `${user} settled after the burst`,
        );
      }
      expect(peak).toBeLessThanOrEqual(BUDGET);
    } finally {
      sampling = false;
      await sampler;
      await proxy.heal();
      await engine.shutdown();
    }
  }, 300_000);
});
