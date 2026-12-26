// The place of the Promotions folder in the engine: called by the inbox sync after the rules, and told of what every other
// sync of that folder brings.
import { createDb } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeClient } from '../actions/fakeClient.ts';
import { type ConnLike, ImapMailEngine } from '../engine/engine.ts';
import type { EngineStore } from '../engine/store.ts';
import type { StatusStore } from '../status/index.ts';
import type { FolderSyncResult } from '../sync/index.ts';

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
const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
const q = async (text: string, values: unknown[] = []) => (await pool.query(text, values)).rows;
let userId = '';
let accountId = '';

beforeAll(async () => {
  if (!url) return;
  [{ id: userId }] = await q(
    `INSERT INTO users (username, password_hash) VALUES ('promo-engine-' || gen_random_uuid(), 'x') RETURNING id`,
  );
  [{ id: accountId }] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address, imap_host) VALUES ($1, 'c', 'me@t.test', 'imap.t.test') RETURNING id`,
    [userId],
  );
  await q(
    `INSERT INTO folders (account_id, path, name) VALUES ($1, 'INBOX', 'INBOX'), ($1, 'Promotions', 'Promotions'), ($1, 'Shops', 'Shops')`,
    [accountId],
  );
  await q(
    `INSERT INTO account_promotions (account_id, mode, folder, enabled_at) VALUES ($1, 'on', 'Promotions', now() - interval '1 day')`,
    [accountId],
  );
  await q(
    `INSERT INTO inbox_rules (user_id, conditions, actions) VALUES
      ($1, '[{"field":"from","operator":"contains","value":"ruled"}]', '[{"type":"move","value":"Shops"}]')`,
    [userId],
  );
});
afterAll(async () => {
  if (url) await q('DELETE FROM users WHERE id = $1', [userId]);
  await db.destroy();
});

it.skipIf(!url)('files after the rules, and remembers what a sync finds in the folder', async () => {
  const mails = [
    { uid: 1, messageId: '<ruled@x>', from: 'ruled@shop.example' },
    { uid: 2, messageId: '<advert@x>', from: 'news@shop.example' },
    { uid: 3, messageId: '<plain@x>', from: 'lea@example.org', subject: 'Bonjour' },
  ].map((m) => ({ subject: 'Soldes : -50 %', ...m }));
  const ids: string[] = [];
  for (const m of mails) {
    const [row] = await q(
      `INSERT INTO messages (account_id, folder, uid, message_id, from_email, subject, date, is_bulk)
       VALUES ($1, 'INBOX', $2, $3, $4, $5, now(), true) RETURNING id`,
      [accountId, m.uid, m.messageId, m.from, m.subject],
    );
    ids.push(row.id);
  }
  let uid = 100;
  const { client } = fakeClient({
    capabilities: ['MOVE', 'UIDPLUS'],
    folders: { INBOX: mails },
    onMove: (uids, destination) => ({
      path: 'INBOX',
      destination,
      uidMap: new Map(uids.map((u) => [u, ++uid])),
    }),
  });
  const withClient = (async (_id: string, fn: (c: ImapFlow) => Promise<unknown>) =>
    fn(client)) as ConnLike['withClient'];
  let remaining: readonly string[] | undefined;
  const result = (folder: string, inserted: number): FolderSyncResult => ({
    folder,
    complete: true,
    incompleteReason: null,
    mode: 'incremental',
    resetReason: null,
    inserted,
    insertedIds: [],
    deleted: 0,
    flagsChanged: 0,
    omitted: 0,
    membershipVerified: false,
    uidValidity: 1,
    uidNext: 1,
    highestModSeq: null,
  });
  const engine = new ImapMailEngine({
    db,
    log: silent,
    store: {
      account: async (id: string) => ({
        userId,
        creds: { host: 'imap.t.test', port: 143, secure: false, user: id },
      }),
      setAccountError: async () => {},
      clearAccountError: async () => {},
      messageAt: async () => null,
      refOf: async () => null,
      setFlagMarker: async () => {},
    } as unknown as EngineStore,
    statusStore: {} as StatusStore,
    prefetchBodies: false,
    sync: {
      syncFolder: async (_deps, _accountId, folder, options) => {
        if (folder === 'INBOX' && !remaining) remaining = (await options?.screenNewMail?.(ids))?.remaining;
        return result(folder, folder === 'INBOX' ? 0 : 1);
      },
      syncFolderList: async () => ({ folders: [], pruned: [], roles: {} as never, changed: false }),
    },
    connect: () =>
      ({
        start: async () => true,
        stop: async () => {},
        shutdown: async () => {},
        withClient,
        withFreshLogin: withClient,
        probeState: () => ({ connection: null, syncRunningMs: null }),
        recycleStale: () => false,
        health: () => ({ mode: 'poll-only', connected: true, pool: { size: 0, idle: 0, waiting: 0 } }),
        on: () => () => {},
        forgetAccountError: () => {},
      }) as unknown as ConnLike,
  });
  await engine.syncFolder(accountId, 'INBOX');
  expect(remaining).toEqual([ids[2]]);
  const where = await q('SELECT folder FROM messages WHERE account_id = $1 ORDER BY message_id', [accountId]);
  expect(where.map((r) => r.folder)).toEqual(['Promotions', 'INBOX', 'Shops']);

  // put there by another application
  await q(
    `INSERT INTO messages (account_id, folder, uid, message_id, date) VALUES
      ($1, 'Promotions', 900, '<theirs@x>', now()), ($1, 'Shops', 901, '<elsewhere@x>', now())`,
    [accountId],
  );
  await engine.syncFolder(accountId, 'Shops');
  await engine.syncFolder(accountId, 'Promotions');
  expect(
    await q('SELECT message_id, by_person FROM promotion_moves WHERE account_id = $1 ORDER BY 1', [
      accountId,
    ]),
  ).toEqual([
    { message_id: '<advert@x>', by_person: false },
    { message_id: '<theirs@x>', by_person: true },
  ]);
  await engine.shutdown();
});
