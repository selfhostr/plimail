// A move to another account copies, checks the copy, and only then removes the source; any doubt keeps the source.
import type { MessageRef, RemoveResult } from '@plimail/contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { type MailContext, MailRuntime } from './context.ts';
import { MailOps } from './engine.ts';
import { moveToAccount, transferFlags } from './moveToAccount.ts';

let t: TestDb;
let user = '';
let other = '';
let src = '';
let dst = '';
let seq = 0;

const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const RAW = new TextEncoder().encode('Message-ID: <m@x>\r\nSubject: hi\r\n\r\nbody\r\n');

/** A scripted engine: every call lands in `log`, in order; each step's answer can be changed per test. */
function scriptedEngine() {
  const log: string[] = [];
  const s = {
    log,
    uidPlus: true as boolean | 'throws',
    fetchRaw: async (_ref: MessageRef): Promise<Uint8Array> => RAW,
    append: async (): Promise<number | null> => 77,
    fetchHeaders: async (_ref: MessageRef): Promise<Uint8Array> => new Uint8Array(),
    remove: async (refs: MessageRef[]): Promise<RemoveResult> =>
      refs.map((ref) => ({ ref, outcome: 'removed' })),
    move: async (refs: MessageRef[], _target: string) => ({
      moved: refs.map((from) => ({ from, newUid: 900 })),
      failed: [],
    }),
    appended: [] as Array<{ accountId: string; folder: string; flags: string[]; date: Date | undefined }>,
  };
  const engine = {
    async supportsUidExpunge(accountId: string) {
      log.push(`caps ${accountId === src ? 'A' : 'B'}`);
      if (s.uidPlus === 'throws') throw new Error('down');
      return s.uidPlus;
    },
    async fetchRaw(ref: MessageRef) {
      log.push(`fetchRaw ${ref.folder}/${ref.uid}`);
      return s.fetchRaw(ref);
    },
    async append(accountId: string, folder: string, _raw: Uint8Array, flags: string[], date?: Date) {
      log.push(`append ${accountId === dst ? 'B' : '?'}:${folder}`);
      s.appended.push({ accountId, folder, flags, date });
      return s.append();
    },
    async fetchHeaders(ref: MessageRef) {
      log.push(`verify ${ref.accountId === dst ? 'B' : '?'}:${ref.folder}/${ref.uid} ${ref.messageId}`);
      return s.fetchHeaders(ref);
    },
    async remove(refs: MessageRef[]) {
      log.push(`remove ${refs.map((r) => `${r.folder}/${r.uid}`).join(',')}`);
      return s.remove(refs);
    },
    async move(refs: MessageRef[], target: string) {
      log.push(`move ${refs.map((r) => `${r.folder}/${r.uid}`).join(',')} -> ${target}`);
      return s.move(refs, target);
    },
    guardMove(refs: MessageRef[]) {
      log.push(`guard ${refs.map((r) => `${r.folder}/${r.uid}`).join(',')}`);
      return { release: () => log.push('release') };
    },
    async syncFolder(accountId: string, folder: string) {
      log.push(`sync ${accountId === src ? 'A' : 'B'}:${folder}`);
    },
  };
  return { s, engine };
}

function context(engine: object) {
  const events: unknown[] = [];
  const runtime = new MailRuntime();
  const ctx = {
    db: t.db,
    ops: new MailOps(engine as never, silent),
    log: silent,
    notify: (_u: string, e: unknown) => events.push(e),
    runtime,
  } as unknown as MailContext;
  return { ctx, events, runtime };
}

async function seed(
  opts: { account?: string; messageId?: string | null; read?: boolean; flags?: string[] } = {},
) {
  const n = ++seq;
  const r = await t.pool.query(
    `INSERT INTO messages (account_id, folder, uid, message_id, subject, is_read, is_starred, flags, date)
     VALUES ($1, 'INBOX', $2, $3, 'hi', $4, true, $5::jsonb, '2019-04-01T10:00:00Z') RETURNING id`,
    [
      opts.account ?? src,
      n,
      opts.messageId === undefined ? `<m${n}@x>` : opts.messageId,
      opts.read ?? true,
      JSON.stringify(opts.flags ?? ['\\Seen', '\\Answered', '$Forwarded']),
    ],
  );
  return { id: r.rows[0].id as string, uid: n };
}

const rowExists = async (id: string) =>
  (await t.pool.query('SELECT folder FROM messages WHERE id = $1', [id])).rows[0]?.folder ?? null;

beforeAll(async () => {
  t = await createTestDb();
  user = (await t.pool.query("INSERT INTO users (username, password_hash) VALUES ('x', 'x') RETURNING id"))
    .rows[0].id;
  other = (await t.pool.query("INSERT INTO users (username, password_hash) VALUES ('y', 'x') RETURNING id"))
    .rows[0].id;
  const account = async (owner: string, name: string) =>
    (
      await t.pool.query(
        'INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, $2, $3) RETURNING id',
        [owner, name, `${name}@example.test`],
      )
    ).rows[0].id as string;
  src = await account(user, 'a');
  dst = await account(user, 'b');
  for (const [acc, path, special] of [
    [src, 'INBOX', null],
    [src, 'Trash', '\\Trash'],
    [dst, 'INBOX', null],
    [dst, 'Archives', null],
  ] as const)
    await t.pool.query(
      "INSERT INTO folders (account_id, name, path, delimiter, special_use) VALUES ($1, $2, $2, '/', $3)",
      [acc, path, special],
    );
  await t.pool.query(
    "INSERT INTO folders (account_id, name, path, delimiter, no_select) VALUES ($1, 'Box', 'Box', '/', true)",
    [dst],
  );
});
afterAll(() => t.close());

let e: ReturnType<typeof scriptedEngine>;
beforeEach(() => {
  e = scriptedEngine();
});

describe('moveToAccount', () => {
  it('reads the source, APPENDs, reads the copy back, and only then expunges the source (UIDPLUS)', async () => {
    const m = await seed();
    const { ctx, events } = context(e.engine);
    const res = await moveToAccount(ctx, user, [m.id], dst, 'Archives');
    expect(res).toEqual({ moved: [m.id], failed: [] });
    expect(e.s.log).toEqual([
      'caps A',
      `guard INBOX/${m.uid}`,
      `fetchRaw INBOX/${m.uid}`,
      'append B:Archives',
      `verify B:Archives/77 <m${m.uid}@x>`,
      `remove INBOX/${m.uid}`,
      'release',
    ]);
    // Read and starred from the row, \Answered from the stored server flags, the keyword left behind.
    expect(e.s.appended[0]?.flags).toEqual(['\\Seen', '\\Flagged', '\\Answered']);
    expect(e.s.appended[0]?.date?.toISOString()).toBe('2019-04-01T10:00:00.000Z');
    expect(await rowExists(m.id)).toBeNull();
    expect(events).toEqual([
      { type: 'folder_updated', accountId: src, folder: 'INBOX' },
      { type: 'folder_updated', accountId: dst, folder: 'Archives' },
    ]);
  });

  it('leaves the source untouched when the APPEND fails', async () => {
    const m = await seed();
    e.s.append = async () => {
      throw new Error('NO [OVERQUOTA]');
    };
    const { ctx } = context(e.engine);
    const res = await moveToAccount(ctx, user, [m.id], dst, 'Archives');
    expect(res).toEqual({ moved: [], failed: [{ id: m.id, reason: 'append_failed' }] });
    expect(e.s.log.some((l) => l.startsWith('remove') || l.startsWith('move'))).toBe(false);
    expect(await rowExists(m.id)).toBe('INBOX');
  });

  it('keeps the source when the copy cannot be found at the destination', async () => {
    const unknownUid = await seed();
    e.s.append = async () => null;
    let { ctx } = context(e.engine);
    expect(await moveToAccount(ctx, user, [unknownUid.id], dst, 'Archives')).toEqual({
      moved: [],
      failed: [{ id: unknownUid.id, reason: 'not_verified' }],
    });
    expect(e.s.log.some((l) => l.startsWith('verify'))).toBe(false);

    const otherMessage = await seed();
    e = scriptedEngine();
    e.s.fetchHeaders = async () => {
      throw Object.assign(new Error('another message'), { name: 'MessageMismatchError', code: 'mismatch' });
    };
    ({ ctx } = context(e.engine));
    expect(await moveToAccount(ctx, user, [otherMessage.id], dst, 'Archives')).toEqual({
      moved: [],
      failed: [{ id: otherMessage.id, reason: 'not_verified' }],
    });
    expect(e.s.log.some((l) => l.startsWith('remove') || l.startsWith('move'))).toBe(false);
    expect(await rowExists(unknownUid.id)).toBe('INBOX');
    expect(await rowExists(otherMessage.id)).toBe('INBOX');
  });

  it('copies nothing when the source UID no longer holds the message, and resyncs it', async () => {
    const m = await seed();
    e.s.fetchRaw = async () => {
      throw Object.assign(new Error('another message'), { name: 'MessageMismatchError', code: 'mismatch' });
    };
    const { ctx, runtime } = context(e.engine);
    expect(await moveToAccount(ctx, user, [m.id], dst, 'Archives')).toEqual({
      moved: [],
      failed: [{ id: m.id, reason: 'changed' }],
    });
    await runtime.idle();
    expect(e.s.log.some((l) => l.startsWith('append'))).toBe(false);
    expect(e.s.log).toContain('sync A:INBOX');
    expect(await rowExists(m.id)).toBe('INBOX');
  });

  it('reports the message in both accounts when the source refuses the expunge', async () => {
    const m = await seed();
    e.s.remove = async (refs) => refs.map((ref) => ({ ref, outcome: 'mismatch' }));
    const { ctx, events } = context(e.engine);
    expect(await moveToAccount(ctx, user, [m.id], dst, 'Archives')).toEqual({
      moved: [],
      failed: [{ id: m.id, reason: 'source_kept' }],
    });
    expect(await rowExists(m.id)).toBe('INBOX');
    expect(events).toEqual([{ type: 'folder_updated', accountId: dst, folder: 'Archives' }]);
  });

  it('sends the source to its Trash, never through a plain EXPUNGE, when its server has no UIDPLUS', async () => {
    const m = await seed();
    e.s.uidPlus = false;
    const { ctx } = context(e.engine);
    expect(await moveToAccount(ctx, user, [m.id], dst, 'Archives')).toEqual({ moved: [m.id], failed: [] });
    expect(e.s.log.filter((l) => !l.startsWith('caps'))).toEqual([
      `guard INBOX/${m.uid}`,
      `fetchRaw INBOX/${m.uid}`,
      'append B:Archives',
      `verify B:Archives/77 <m${m.uid}@x>`,
      `move INBOX/${m.uid} -> Trash`,
      'release',
    ]);
    expect(await rowExists(m.id)).toBeNull();
    const trashed = await t.pool.query(
      "SELECT 1 FROM messages WHERE account_id = $1 AND folder = 'Trash' AND uid = 900",
      [src],
    );
    expect(trashed.rows).toHaveLength(1);
  });

  it('keeps the source when its capabilities are unknown and it already is in Trash', async () => {
    e.s.uidPlus = 'throws';
    const r = await t.pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, date) VALUES ($1, 'Trash', 5000, '<t@x>', now()) RETURNING id`,
      [src],
    );
    const id = r.rows[0].id as string;
    const { ctx } = context(e.engine);
    expect(await moveToAccount(ctx, user, [id], dst, 'Archives')).toEqual({
      moved: [],
      failed: [{ id, reason: 'source_kept' }],
    });
    expect(e.s.log.some((l) => l.startsWith('remove') || l.startsWith('move'))).toBe(false);
  });

  it('refuses what it cannot or must not move, before any server call', async () => {
    const mine = await seed({ account: dst });
    const noId = await seed({ messageId: null });
    const missing = '00000000-0000-4000-8000-000000000000';
    const theirs = (
      await t.pool.query(
        "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'z', 'z@example.test') RETURNING id",
        [other],
      )
    ).rows[0].id;
    const foreign = await seed({ account: theirs });
    const { ctx } = context(e.engine);
    const res = await moveToAccount(ctx, user, [mine.id, noId.id, missing, foreign.id], dst, 'Archives');
    expect(res).toEqual({
      moved: [],
      failed: [
        { id: mine.id, reason: 'same_account' },
        { id: noId.id, reason: 'no_message_id' },
        { id: missing, reason: 'not_found' },
        { id: foreign.id, reason: 'not_found' },
      ],
    });
    expect(e.s.log).toEqual([]);
    expect(await moveToAccount(ctx, user, [noId.id], theirs, 'INBOX')).toEqual({
      status: 404,
      error: 'Account not found',
    });
    expect(await moveToAccount(ctx, user, [noId.id], dst, 'Nope')).toEqual({
      status: 400,
      error: 'Invalid destination folder',
    });
    expect(await moveToAccount(ctx, user, [noId.id], dst, 'Box')).toEqual({
      status: 400,
      error: 'Invalid destination folder',
    });
  });

  it('answers busy for a message whose delete or move is already running', async () => {
    const m = await seed();
    const { ctx, runtime } = context(e.engine);
    runtime.deleting.add(`${user}:${m.id}`);
    expect(await moveToAccount(ctx, user, [m.id], dst, 'Archives')).toEqual({
      moved: [],
      failed: [{ id: m.id, reason: 'busy' }],
    });
    expect(e.s.log).toEqual([]);
  });
});

describe('transferFlags', () => {
  it('takes read and star from the row and only \\Answered and \\Draft from the stored flags', () => {
    expect(
      transferFlags({ is_read: false, is_starred: false }, ['\\Seen', '\\Flagged', '\\answered', '$Label1']),
    ).toEqual(['\\Answered']);
    expect(transferFlags({ is_read: true, is_starred: false }, null)).toEqual(['\\Seen']);
  });
});
