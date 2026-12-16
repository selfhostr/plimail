import { createDb } from '@plimail/core';
import { connect, labUser, OtherClient } from '@plimail/lab';
import type { FlagsEvent, ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectFlagsPush, type FlagsPush } from '../src/conn/flagsPush.ts';
import {
  applyPushedFlags,
  type FlagResyncStore,
  type FolderSyncOptions,
  type SyncDeps,
  syncFolder,
  type WithClient,
  type WsEvent,
} from '../src/index.ts';

// Flags changed by another client without a usable modseq (Apple's profile, `trustChangedSince: false`)
// and through an IDLE push. A mailbox of this file's own; the database is the run's (labSetup.ts).
const lease = labUser('flagsync');
const USER = lease.user;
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
const COUNT = 120;

const withClient: WithClient = async (_account, fn) => {
  const client = await connect({ user: USER });
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
};

const noModseq: FolderSyncOptions = {
  backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 },
  trustChangedSince: false,
};

const mail = (i: number) =>
  `Message-ID: <flagsync.${i}.${Date.now()}@lab.test>\r\nFrom: Other <other@lab.test>\r\nTo: ${USER}@lab.test\r\nSubject: m${i}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

describe.skipIf(!url)('flags changed elsewhere, without CONDSTORE and over IDLE (Dovecot)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const events: WsEvent[] = [];
  let other: OtherClient;
  let uids: number[] = [];

  async function newAccount(): Promise<string> {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('flagsync-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'f', 'f@lab.test') RETURNING id`,
      [u.rows[0].id],
    );
    return a.rows[0].id;
  }

  const row = (accountId: string, uid: number) =>
    db
      .selectFrom('messages')
      .select(['is_read', 'is_starred', 'flags'])
      .where('account_id', '=', accountId)
      .where('folder', '=', 'INBOX')
      .where('uid', '=', String(uid))
      .executeTakeFirstOrThrow();
  const flagsOf = (r: { flags: unknown }): string[] =>
    typeof r.flags === 'string' ? JSON.parse(r.flags) : (r.flags as string[]);

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    for (let i = 1; i <= COUNT; i++) uids.push(await other.add('INBOX', mail(i)));
    uids = uids.sort((a, b) => a - b);
  }, 120_000);

  afterAll(async () => {
    await other?.close();
    await lease.dispose();
    await pool.end();
  });

  it('a star and a keyword set elsewhere on old mail show on the next sync, not only within the newest 50', async () => {
    const old = uids[2] as number;
    const kept = await newAccount();
    const plain = await newAccount();
    const flagResync: FlagResyncStore = new Map();
    const deps: SyncDeps = { db, withClient, log: silent, emit: (_a, e) => events.push(e), flagResync };
    const before: SyncDeps = { db, withClient, log: silent, emit: () => {} };
    expect(await syncFolder(deps, kept, 'INBOX', noModseq)).toMatchObject({
      complete: true,
      mode: 'initial',
    });
    expect(await syncFolder(before, plain, 'INBOX', noModseq)).toMatchObject({ complete: true });

    await other.flag('INBOX', old, ['\\Flagged', '$Work']);
    events.length = 0;
    const res = await syncFolder(deps, kept, 'INBOX', noModseq);
    expect(res).toMatchObject({ complete: true, flagsChanged: 1 });
    const r = await row(kept, old);
    expect(r.is_starred).toBe(true);
    expect(flagsOf(r)).toEqual(expect.arrayContaining(['\\Flagged', '$Work']));
    expect(events.map((e) => e.type)).toContain('flags_synced');
    expect(flagResync.get(`${kept}\u0000INBOX`)?.state).toMatchObject({ fullBelow: null });

    // the same sync without a kept state reads the newest 50 only: the old star stays unseen
    await syncFolder(before, plain, 'INBOX', noModseq);
    expect((await row(plain, old)).is_starred).toBe(false);
    await other.flag('INBOX', old, [], ['\\Flagged', '$Work']);
  });

  it('applies a flag push an idling session heard, without a folder sync', async () => {
    const accountId = await newAccount();
    const deps: SyncDeps = { db, withClient, log: silent, emit: (_a, e) => events.push(e) };
    await syncFolder(deps, accountId, 'INBOX', noModseq);
    const target = uids[5] as number;
    expect((await row(accountId, target)).is_read).toBe(false);

    const idler: ImapFlow = await connect({ user: USER });
    try {
      await idler.mailboxOpen('INBOX');
      let push: FlagsPush | null = null;
      const heard = new Promise<void>((resolve) =>
        idler.on('flags', (ev: FlagsEvent) => {
          push = collectFlagsPush(push, idler, ev);
          resolve();
        }),
      );
      void idler.idle();
      await new Promise((r) => setTimeout(r, 500));
      await other.flag('INBOX', target, ['\\Seen', '$Label1']);
      await Promise.race([heard, new Promise((_, no) => setTimeout(() => no(new Error('no push')), 10_000))]);
      const got = push as FlagsPush | null;
      expect(got).toMatchObject({ path: 'INBOX', overflow: false });
      expect(got?.uidValidity).toBeGreaterThan(0);
      console.info(`IDLE flag push: ${JSON.stringify(got?.changes)}`);
      events.length = 0;
      const done = await applyPushedFlags(deps, accountId, got as FlagsPush);
      expect(done).toMatchObject({ flagsChanged: 1 });
      const r = await row(accountId, target);
      expect(r.is_read).toBe(true);
      expect(flagsOf(r)).toEqual(expect.arrayContaining(['\\Seen', '$Label1']));
      expect(events.map((e) => e.type)).toEqual(['flags_synced']);
    } finally {
      await idler.logout().catch(() => {});
    }
  });
});
