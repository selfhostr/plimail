// sync.changes fed by the real mail engine (specs/api/sync.md#syncchanges): the first sync, a message that
// arrives while the account idles, a flag set and a removal all reach the feed through the triggers, with
// payloads that pass the contract (validateResponses). Lab Dovecot and Postgres; needs `pnpm lab:up`, runs with
// `pnpm --filter @plimail/api test:db`.
import type { SyncChange } from '@plimail/contract';
import { encrypt } from '@plimail/core';
import { createMailEngine } from '@plimail/imap';
import { deliver, lab, labUser } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
const lease = labUser('sync-changes');

const silent = {
  debug() {},
  info() {},
  warn: (...a: unknown[]) => console.warn('[warn]', ...a),
  error: (...a: unknown[]) => console.error('[error]', ...a),
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

type Body = { reset: boolean; cursor: string; hasMore: boolean; changes: SyncChange[] };

const raw = (subject: string, id: string) =>
  [
    'From: Sender <sender@lab.test>',
    `To: ${lease.user}@lab.test`,
    `Subject: ${subject}`,
    `Message-ID: <${id}>`,
    `Date: ${new Date().toUTCString()}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Body of ${subject}.`,
    '',
  ].join('\r\n');

describe.skipIf(!url)('sync.changes with the mail engine (lab)', () => {
  const { db, pool, close } = testDb;
  const engine = createMailEngine({
    db,
    config: { encryptionKey: TEST_ENCRYPTION_KEY },
    log: silent,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    timings: { poolSize: 2 },
    backfill: { batchSize: 500, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
  });
  const deps = createTestDeps({}, db);
  Object.assign(deps, { engine });
  const { app } = createTestApp(deps);
  let accountId = '';
  let cookie = '';
  let cursor = '';

  async function page(c: string): Promise<Body> {
    const res = await app.request(`/api/sync/changes?cursor=${encodeURIComponent(c)}&limit=500`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as Body;
  }
  /** Every change read so far, in feed order. */
  const feed: SyncChange[] = [];
  /** The latest change of the feed `found` accepts, reading on from `cursor` until there is one. */
  async function until(found: (c: SyncChange) => boolean, what: string, ms = 30_000): Promise<SyncChange> {
    const deadline = Date.now() + ms;
    for (;;) {
      const hit = feed.findLast(found);
      if (hit) return hit;
      const body = await page(cursor);
      expect(body.reset).toBe(false);
      cursor = body.cursor;
      feed.push(...body.changes);
      if (body.changes.some(found)) continue;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      if (!body.hasMore) await new Promise((r) => setTimeout(r, 200));
    }
  }

  beforeAll(async () => {
    await deliver(lease.user, raw('Before start', `before-${Date.now()}@lab.test`), {
      from: 'sender@lab.test',
    });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('sync-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const userId = u.rows[0].id as string;
    deps.users.add(userId);
    cookie = await loginCookie(deps, { userId });
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'lab', $2, $3, $4, false, $5, $6) RETURNING id`,
      [
        userId,
        `${lease.user}@lab.test`,
        lab.host,
        lab.imap.port,
        lease.user,
        encrypt(lab.password, TEST_ENCRYPTION_KEY),
      ],
    );
    accountId = a.rows[0].id;
    const first = await app.request('/api/sync/changes', { headers: { cookie } });
    const body = (await first.json()) as Body;
    expect(body.reset).toBe(true);
    cursor = body.cursor;
  }, 60_000);

  afterAll(async () => {
    await engine.stop(accountId).catch(() => {});
    await engine.shutdown().catch(() => {});
    await lease.dispose();
    await close?.();
  });

  it('the first sync brings the folders and the message already there', async () => {
    await engine.start(accountId);
    const inbox = await until(
      (c) => c.kind === 'folder' && c.op === 'upsert' && c.payload.path === 'INBOX',
      'INBOX',
    );
    expect(inbox).toMatchObject({ payload: { account_id: accountId } });
    const msg = await until(
      (c) => c.kind === 'message' && c.op === 'upsert' && c.payload.subject === 'Before start',
      'the first message',
      60_000,
    );
    expect(msg).toMatchObject({ payload: { account_id: accountId, folder: 'INBOX', is_read: false } });
  }, 90_000);

  it('a message that arrives while idling, its flag and its removal come through the feed', async () => {
    const deadline = Date.now() + 60_000;
    while (!engine.health(accountId).idling) {
      if (Date.now() > deadline) throw new Error('no IDLE after the first sync');
      await new Promise((r) => setTimeout(r, 100));
    }
    const subject = `Live ${Date.now()}`;
    await deliver(lease.user, raw(subject, `live-${Date.now()}@lab.test`), { from: 'sender@lab.test' });
    const added = await until(
      (c) => c.kind === 'message' && c.op === 'upsert' && c.payload.subject === subject,
      'the new message',
    );
    if (added.kind !== 'message' || added.op !== 'upsert') throw new Error('unreachable');
    const ref = {
      accountId,
      folder: 'INBOX',
      uid: Number(added.payload.uid),
      messageId: added.payload.message_id,
    };

    await engine.setFlags([ref], ['\\Seen'], 'add');
    feed.length = 0;
    await until(
      (c) => c.kind === 'message' && c.id === added.id && c.op === 'upsert' && c.payload.is_read,
      'the read flag',
    );

    await engine.remove([ref]);
    feed.length = 0;
    // A removal is a delete of the row, or the row moved to the Trash: either way it leaves INBOX.
    await until(
      (c) => c.kind === 'message' && c.id === added.id && (c.op === 'delete' || c.payload.folder !== 'INBOX'),
      'the removal',
    );
  }, 120_000);
});
