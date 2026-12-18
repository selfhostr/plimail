// The background body indexer (@plimail/imap body/indexer.ts) over the real schema (migration 0081), the real
// BodyService and a fake IMAP server: what it stores is what search reads.
import { Readable } from 'node:stream';
import {
  BodyIndexer,
  type BodyIndexerDeps,
  bodyIndexCounts,
  createBodyService,
  searchMessageIds,
} from '@plimail/imap';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';

type Node = {
  part?: string;
  type: string;
  parameters?: Record<string, string>;
  disposition?: string;
  dispositionParameters?: Record<string, string>;
  size?: number;
  childNodes?: Node[];
};
type ServerMessage = { structure: Node; parts: Record<string, string> };

const silent = { info() {}, warn() {}, debug() {}, error() {} };
const text = (body: string, size = body.length): Node => ({
  part: '1',
  type: 'text/plain',
  parameters: { charset: 'utf-8' },
  size,
});
const withPdf = (body: string): ServerMessage => ({
  structure: {
    type: 'multipart/mixed',
    childNodes: [
      text(body),
      {
        part: '2',
        type: 'application/pdf',
        disposition: 'attachment',
        dispositionParameters: { filename: 'invoice.pdf' },
        size: 900_000,
      },
    ],
  },
  parts: { '1': body, '2': '%PDF-1.7 never read' },
});
const plain = (body: string, size?: number): ServerMessage => ({
  structure: text(body, size),
  parts: { '1': body },
});

/** An imapflow stand-in for one account: per folder, UID to message. Records every command. */
function fakeServer(folders: Record<string, Record<number, ServerMessage>>) {
  const calls: string[] = [];
  let selected = '';
  const client = {
    mailbox: false,
    usable: true,
    async getMailboxLock(path: string) {
      selected = path;
      return { release() {} };
    },
    async fetchAll(range: string) {
      calls.push(`structures ${selected} ${range}`);
      return range
        .split(',')
        .map(Number)
        .filter((u) => folders[selected]?.[u])
        .map((u) => ({ uid: u, bodyStructure: folders[selected]?.[u]?.structure }));
    },
    async fetchOne(uid: string) {
      calls.push(`body ${selected} ${uid}`);
      const m = folders[selected]?.[Number(uid)];
      return m ? { uid: Number(uid), bodyStructure: m.structure, envelope: {} } : false;
    },
    async download(uid: string, part: string) {
      calls.push(`download ${selected} ${uid}:${part}`);
      const bytes = folders[selected]?.[Number(uid)]?.parts[part];
      return { meta: {}, content: bytes ? Readable.from([Buffer.from(bytes)]) : undefined };
    },
  };
  return { client, calls };
}

describe('background body indexer (PGlite or Postgres)', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  const q = (sql: string, values: unknown[] = []) => t.pool.query(sql, values);

  async function user(name: string) {
    const u = (await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [name])).rows[0]
      ?.id as string;
    const a = (
      await q("INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', $2) RETURNING id", [
        u,
        `${name}@x.test`,
      ])
    ).rows[0]?.id as string;
    return { userId: u, accountId: a };
  }

  async function message(accountId: string, folder: string, uid: number, day: number, subject = 'hello') {
    return (
      await q(
        `INSERT INTO messages (account_id, uid, folder, subject, snippet, date)
         VALUES ($1, $2, $3, $4, '', $5) RETURNING id`,
        [accountId, uid, folder, subject, new Date(Date.UTC(2026, 0, day))],
      )
    ).rows[0]?.id as string;
  }

  /** An indexer over the server; `stopAfter` fetched bodies stops it (a restart), else its first sweep does. */
  function indexer(
    server: ReturnType<typeof fakeServer>,
    opts: { stopAfter?: number; tuning?: BodyIndexerDeps['tuning'] } = {},
  ) {
    const withClient = (async (_id: string, fn: (c: unknown) => Promise<unknown>) =>
      fn(server.client)) as never;
    const bodies = createBodyService({ db: t.db, withClient, log: silent });
    let fetched = 0;
    let stopping: Promise<void> | undefined;
    const ix: BodyIndexer = new BodyIndexer({
      db: t.db,
      bodies: {
        lastUserActivity: () => 0,
        fetchBody: async (ref, o) => {
          const out = await bodies.fetchBody(ref, o);
          if (opts.stopAfter !== undefined && ++fetched >= opts.stopAfter) stopping = ix.stopAll();
          return out;
        },
      },
      withClient,
      log: silent,
      cooldownUntil: () => null,
      syncBusy: () => false,
      tuning: { paceMs: 0, ...opts.tuning },
      sleep: async (ms) => {
        if (ms === 123_456) stopping = ix.stopAll();
      },
      sweepMs: 123_456,
    });
    return {
      ix,
      run: async (accountId: string) => {
        ix.start(accountId);
        await vi.waitFor(() => expect(stopping).toBeDefined(), { timeout: 10_000 });
        await stopping;
      },
    };
  }

  it('fills the bodies newest first, never downloads an attachment, and search then finds a word of the body', async () => {
    t = await createTestDb();
    const { userId, accountId } = await user('alice');
    await q(
      "INSERT INTO folders (account_id, path, name, special_use) VALUES ($1, 'Junk', 'Junk', '\\Junk')",
      [accountId],
    );
    const m1 = await message(accountId, 'INBOX', 1, 1);
    const m2 = await message(accountId, 'INBOX', 2, 2);
    const m3 = await message(accountId, 'INBOX', 3, 3);
    await message(accountId, 'Junk', 9, 9);
    const server = fakeServer({
      INBOX: {
        1: plain('first message'),
        2: plain('the quarterly zebrafish report'),
        3: withPdf('see the attached invoice'),
      },
      Junk: { 9: plain('spam') },
    });
    expect(await searchMessageIds(t.db, { userId, q: 'zebrafish', limit: 10, offset: 0 })).toEqual([]);

    const { ix, run } = indexer(server);
    await run(accountId);

    expect(server.calls.filter((c) => c.startsWith('body '))).toEqual([
      'body INBOX 3',
      'body INBOX 2',
      'body INBOX 1',
    ]);
    expect(server.calls).not.toContain('download INBOX 3:2');
    expect(server.calls.some((c) => c.includes('Junk'))).toBe(false);
    const rows = (await q('SELECT id, body_text FROM messages WHERE id = ANY($1)', [[m1, m2, m3]])).rows;
    expect(rows.every((r) => typeof r.body_text === 'string' && r.body_text.length > 0)).toBe(true);
    expect(await searchMessageIds(t.db, { userId, q: 'zebrafish', limit: 10, offset: 0 })).toEqual([m2]);
    expect(await bodyIndexCounts(t.db, accountId)).toEqual({ total: 3, filled: 3, skipped: 0 });
    expect(ix.progress(accountId)).toBeUndefined(); // stopped
  });

  it('resumes after a restart where it stopped, and never tries a message it left out again', async () => {
    t = await createTestDb();
    const { accountId } = await user('bob');
    for (const uid of [1, 2, 3, 4]) await message(accountId, 'INBOX', uid, uid);
    const server = fakeServer({
      INBOX: {
        1: plain('one'),
        2: plain('two'),
        3: plain('three'),
        4: plain('huge', 10 * 1024 * 1024),
      },
    });
    const tuning = { maxBytes: 1024 * 1024 };
    await indexer(server, { stopAfter: 1, tuning }).run(accountId);
    expect(server.calls.filter((c) => c.startsWith('body '))).toEqual(['body INBOX 3']);
    expect(await bodyIndexCounts(t.db, accountId)).toEqual({ total: 4, filled: 1, skipped: 1 });
    const skip = (await q('SELECT reason FROM body_index_skips')).rows;
    expect(skip).toEqual([{ reason: 'too_big' }]);

    server.calls.length = 0;
    await indexer(server, { tuning }).run(accountId);
    expect(server.calls.filter((c) => c.startsWith('body '))).toEqual(['body INBOX 2', 'body INBOX 1']);
    expect(server.calls.filter((c) => c.startsWith('structures '))).toEqual(['structures INBOX 2,1']);
    expect(await bodyIndexCounts(t.db, accountId)).toEqual({ total: 4, filled: 3, skipped: 1 });
  });

  it("touches only the account it runs for: another user's rows stay as they are", async () => {
    t = await createTestDb();
    const a = await user('carol');
    const b = await user('dave');
    await message(a.accountId, 'INBOX', 1, 1);
    const other = await message(b.accountId, 'INBOX', 1, 2);
    const server = fakeServer({ INBOX: { 1: plain('carol only') } });
    await indexer(server).run(a.accountId);
    expect(server.calls.filter((c) => c.startsWith('body '))).toEqual(['body INBOX 1']);
    expect((await q('SELECT body_text FROM messages WHERE id = $1', [other])).rows[0]?.body_text).toBeNull();
    expect(await bodyIndexCounts(t.db, b.accountId)).toEqual({ total: 1, filled: 0, skipped: 0 });
    expect(await searchMessageIds(t.db, { userId: b.userId, q: 'carol', limit: 10, offset: 0 })).toEqual([]);
  });
});
