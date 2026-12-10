// mailTransfer.export, mailTransfer.check and mailTransfer.import (specs/api/mail-transfer.md), on PGlite and a
// fake mail server.
import { randomUUID } from 'node:crypto';
import type { Flag } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import {
  MAIL_EXPORTS_PER_HOUR,
  MAIL_TRANSFER_IMPORTS_IN_FLIGHT,
  registerMailTransferRoutes,
} from './mailTransfer.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

async function insert(table: string, row: Row): Promise<string> {
  const cols = Object.keys(row);
  const { rows } = await t.pool.query(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row),
  );
  return rows[0]?.id as string;
}

/** What the mail server holds, per `account\nfolder`: the Message-ID header of each stored message. */
class FakeServer {
  readonly stored = new Map<string, Array<{ id: string | null; raw: string; flags: Flag[]; date?: Date }>>();
  /** Every IMAP call the routes made, by name. */
  readonly calls: string[] = [];
  delayMs = 0;
  failSearch = 0;
  failAppend = 0;

  private box(accountId: string, folder: string) {
    const key = `${accountId}\n${folder}`;
    const list = this.stored.get(key) ?? [];
    this.stored.set(key, list);
    return list;
  }

  put(accountId: string, folder: string, id: string) {
    this.box(accountId, folder).push({ id, raw: '', flags: [] });
  }

  install(deps: TestDeps) {
    const norm = (s: string | null) => (s ?? '').replace(/[<>\s]/g, '');
    deps.engine.findUidByMessageId = async (accountId, folder, messageId) => {
      this.calls.push('search');
      await new Promise((r) => setTimeout(r, this.delayMs));
      if (this.failSearch > 0) {
        this.failSearch--;
        throw new Error('connection lost');
      }
      const i = this.box(accountId, folder).findIndex((m) => norm(m.id) === norm(messageId));
      return i === -1 ? null : i + 1;
    };
    deps.engine.append = async (accountId, folder, raw, flags, date?: Date) => {
      this.calls.push('append');
      await new Promise((r) => setTimeout(r, this.delayMs));
      if (this.failAppend > 0) {
        this.failAppend--;
        throw new Error('NO [OVERQUOTA]');
      }
      const text = Buffer.from(raw).toString('latin1');
      const id = /^message-id:[ \t]*(\S+)/im.exec(text.split('\r\n\r\n')[0] ?? '')?.[1] ?? null;
      const list = this.box(accountId, folder);
      list.push({ id, raw: text, flags, ...(date ? { date } : {}) });
      return list.length;
    };
    for (const name of ['remove', 'move', 'emptyFolder', 'removeDraft', 'setFlags'] as const) {
      // biome-ignore lint/suspicious/noExplicitAny: every destructive call is refused the same way
      (deps.engine as any)[name] = async () => {
        this.calls.push(name);
        throw new Error(`${name} must never be called by an import`);
      };
    }
  }
}

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const server = new FakeServer();
  server.install(deps);
  const { app } = createTestApp(deps, { routes: [registerMailTransferRoutes] });
  async function user() {
    const tag = `mt-${++n}-${randomUUID().slice(0, 8)}`;
    const userId = await insert('users', { username: tag, password_hash: 'x', preferences: '{}' });
    deps.users.add(userId);
    const cookie = await loginCookie(deps, { userId });
    const accountId = await insert('email_accounts', {
      user_id: userId,
      name: 'Work',
      email_address: `${tag}@example.org`,
    });
    for (const path of ['INBOX', 'Archive'])
      await insert('folders', { account_id: accountId, path, name: path });
    await insert('folders', { account_id: accountId, path: '[Gmail]', name: '[Gmail]', no_select: true });
    return { userId, cookie, accountId };
  }
  const post = (cookie: string, path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'plimail' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const check = (cookie: string, body: unknown) => post(cookie, '/api/mail-transfer/check', body);
  const importBatch = (cookie: string, body: unknown) => post(cookie, '/api/mail-transfer/import', body);
  const exportFolder = (
    cookie: string,
    accountId: string,
    folder: string,
    headers: Record<string, string> = {},
  ) =>
    app.request(`/api/mail-transfer/export?${new URLSearchParams({ accountId, folder })}`, {
      headers: { cookie, ...headers },
    });
  return { deps, server, app, user, check, importBatch, exportFolder };
}

const msg = (id: string | null, extra = '') =>
  Buffer.from(
    `From: a@example.org\n${id ? `Message-ID: <${id}>\n` : ''}Subject: s ${id}\n${extra}\nbody of ${id}\n`,
  ).toString('base64');

async function results(res: Response) {
  expect(res.status).toBe(200);
  return ((await res.json()) as { results: Array<{ index: number; status: string; code?: string }> }).results;
}

describe('mailTransfer.check', () => {
  it('answers the Message-IDs the folder holds in the cache, spelled as asked', async () => {
    const w = await world();
    const u = await w.user();
    const row = (folder: string, message_id: string, is_deleted = false) =>
      insert('messages', { account_id: u.accountId, uid: ++n, folder, message_id, is_deleted });
    await row('INBOX', '<a@x>');
    await row('INBOX', 'b@x');
    await row('Archive', '<c@x>');
    await row('INBOX', '<gone@x>', true);
    const res = await w.check(u.cookie, {
      accountId: u.accountId,
      folder: 'INBOX',
      messageIds: ['a@x', '<b@x>', 'c@x', 'gone@x', 'new@x'],
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { known: string[] }).known.sort()).toEqual(['<b@x>', 'a@x']);
    expect(w.server.calls).toEqual([]);
  });

  it("is 404 for another user's account and for a folder the account does not have", async () => {
    const w = await world();
    const a = await w.user();
    const b = await w.user();
    await insert('messages', { account_id: b.accountId, uid: 1, folder: 'INBOX', message_id: '<theirs@x>' });
    const theirs = await w.check(a.cookie, {
      accountId: b.accountId,
      folder: 'INBOX',
      messageIds: ['theirs@x'],
    });
    expect(theirs.status).toBe(404);
    expect(await theirs.json()).toEqual({ error: 'Account not found' });
    for (const folder of ['Nope', '[Gmail]']) {
      const res = await w.check(a.cookie, { accountId: a.accountId, folder, messageIds: [] });
      expect(res.status, folder).toBe(404);
      expect(await res.json()).toEqual({ error: 'Folder not found' });
    }
  });
});

describe('mailTransfer.import', () => {
  it('appends new messages with their flags and date, and skips what the server holds though the cache does not', async () => {
    const w = await world();
    const u = await w.user();
    w.server.put(u.accountId, 'Archive', '<on-server@x>');
    const res = await w.importBatch(u.cookie, {
      accountId: u.accountId,
      folder: 'Archive',
      messages: [
        { raw: msg('one@x', 'Status: RO\nDate: Wed, 05 Mar 2014 10:00:00 +0000\n') },
        { raw: msg('on-server@x') },
        { raw: msg('one@x') },
      ],
    });
    expect(await results(res)).toEqual([
      { index: 0, status: 'imported' },
      { index: 1, status: 'skipped' },
      { index: 2, status: 'skipped' },
    ]);
    const stored = w.server.stored.get(`${u.accountId}\nArchive`) ?? [];
    expect(stored.map((m) => m.id)).toEqual(['<on-server@x>', '<one@x>']);
    expect(stored[1]?.flags).toEqual(['\\Seen']);
    expect(stored[1]?.date?.toISOString()).toBe('2014-03-05T10:00:00.000Z');
    expect(stored[1]?.raw).toContain('\r\nSubject: s one@x\r\n');
  });

  it('never adds a message twice when the same batch is sent again, with or without a Message-ID', async () => {
    const w = await world();
    const u = await w.user();
    const batch = {
      accountId: u.accountId,
      folder: 'INBOX',
      messages: [{ raw: msg('r1@x') }, { raw: msg(null) }, { raw: msg('r2@x') }],
    };
    expect((await results(await w.importBatch(u.cookie, batch))).map((r) => r.status)).toEqual([
      'imported',
      'imported',
      'imported',
    ]);
    expect((await results(await w.importBatch(u.cookie, batch))).map((r) => r.status)).toEqual([
      'skipped',
      'skipped',
      'skipped',
    ]);
    expect(w.server.stored.get(`${u.accountId}\nINBOX`)).toHaveLength(3);
  });

  it('runs two identical batches into one folder one after the other, so neither duplicates', async () => {
    const w = await world();
    const u = await w.user();
    w.server.delayMs = 5;
    const batch = { accountId: u.accountId, folder: 'INBOX', messages: [{ raw: msg('race@x') }] };
    const [a, b] = await Promise.all([w.importBatch(u.cookie, batch), w.importBatch(u.cookie, batch)]);
    const statuses = [...(await results(a)), ...(await results(b))].map((r) => r.status).sort();
    expect(statuses).toEqual(['imported', 'skipped']);
    expect(w.server.stored.get(`${u.accountId}\nINBOX`)).toHaveLength(1);
  });

  it('reports a bad message as failed with a reason, and imports the others', async () => {
    const w = await world();
    const u = await w.user();
    const res = await w.importBatch(u.cookie, {
      accountId: u.accountId,
      folder: 'INBOX',
      messages: [
        { raw: '%%%not base64%%%' },
        { raw: Buffer.from('no headers at all, just text\n').toString('base64') },
        { raw: msg('fine@x') },
      ],
    });
    const r = await results(res);
    expect(r.map((x) => [x.status, x.code])).toEqual([
      ['failed', 'invalid'],
      ['failed', 'invalid'],
      ['imported', undefined],
    ]);
  });

  it('does not append a message it could not search for, and stops after errors in a row', async () => {
    const w = await world();
    const u = await w.user();
    w.server.failSearch = 1;
    const first = await results(
      await w.importBatch(u.cookie, {
        accountId: u.accountId,
        folder: 'INBOX',
        messages: [{ raw: msg('s1@x') }, { raw: msg('s2@x') }],
      }),
    );
    expect(first.map((x) => [x.status, x.code])).toEqual([
      ['failed', 'check_failed'],
      ['imported', undefined],
    ]);
    expect(w.server.calls).toEqual(['search', 'search', 'append']);

    w.server.calls.length = 0;
    w.server.failAppend = 3;
    const second = await results(
      await w.importBatch(u.cookie, {
        accountId: u.accountId,
        folder: 'INBOX',
        messages: ['f1', 'f2', 'f3', 'f4'].map((id) => ({ raw: msg(`${id}@x`) })),
      }),
    );
    expect(second.map((x) => x.code)).toEqual([
      'append_failed',
      'append_failed',
      'append_failed',
      'not_tried',
    ]);
    expect(w.server.calls.filter((c) => c === 'append')).toHaveLength(3);
  });

  it("is 404 for another user's account or an unknown folder, and touches no server", async () => {
    const w = await world();
    const a = await w.user();
    const b = await w.user();
    const theirs = await w.importBatch(a.cookie, {
      accountId: b.accountId,
      folder: 'INBOX',
      messages: [{ raw: msg('x@x') }],
    });
    expect(theirs.status).toBe(404);
    const folder = await w.importBatch(a.cookie, {
      accountId: a.accountId,
      folder: 'Created by import',
      messages: [{ raw: msg('x@x') }],
    });
    expect(folder.status).toBe(404);
    expect(w.server.calls).toEqual([]);
  });

  it('refuses a body over 35 MB with 413, and a signed-out request with 401 first', async () => {
    const w = await world();
    const u = await w.user();
    const huge = `{"accountId":"${u.accountId}","folder":"INBOX","messages":[{"raw":"${'A'.repeat(36 * 1024 * 1024)}"}]}`;
    const res = await w.importBatch(u.cookie, huge);
    expect(res.status).toBe(413);
    const anon = await w.app.request('/api/mail-transfer/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'plimail' },
      body: huge,
    });
    expect(anon.status).toBe(401);
    expect(w.server.calls).toEqual([]);
  });

  it('answers 429 beyond the batches a user may run at once', async () => {
    const w = await world();
    const u = await w.user();
    w.server.delayMs = 30;
    const batch = (i: number) => ({
      accountId: u.accountId,
      folder: i % 2 ? 'INBOX' : 'Archive',
      messages: [{ raw: msg(`busy-${i}@x`) }],
    });
    const all = await Promise.all(
      Array.from({ length: MAIL_TRANSFER_IMPORTS_IN_FLIGHT + 1 }, (_, i) =>
        w.importBatch(u.cookie, batch(i)),
      ),
    );
    expect(all.map((r) => r.status).sort()).toEqual([
      ...Array(MAIL_TRANSFER_IMPORTS_IN_FLIGHT).fill(200),
      429,
    ]);
    // the slot is given back
    expect((await w.importBatch(u.cookie, batch(9))).status).toBe(200);
  });

  it('answers 429 once the rate limit is spent', async () => {
    const w = await world();
    const u = await w.user();
    w.deps.mailAccounts.rateLimiter.consume = () => ({ limited: true, resetMs: 12_000, count: 999 });
    const res = await w.importBatch(u.cookie, {
      accountId: u.accountId,
      folder: 'INBOX',
      messages: [{ raw: msg('limited@x') }],
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('12');
    const c = await w.check(u.cookie, { accountId: u.accountId, folder: 'INBOX', messageIds: [] });
    expect(c.status).toBe(429);
    expect(w.server.calls).toEqual([]);
  });
});

describe('mailTransfer.export', () => {
  /** Rows of the cache and what the server answers for each UID. */
  async function folderWith(
    w: Awaited<ReturnType<typeof world>>,
    accountId: string,
    msgs: Array<{ uid: number; raw: string | Error; read?: boolean; starred?: boolean; flags?: string[] }>,
  ) {
    for (const m of msgs)
      await insert('messages', {
        account_id: accountId,
        uid: m.uid,
        folder: 'INBOX',
        message_id: `<m${m.uid}@x>`,
        date: new Date(Date.UTC(2026, 0, m.uid, 8, 30)),
        is_read: m.read ?? false,
        is_starred: m.starred ?? false,
        flags: JSON.stringify(m.flags ?? []),
      });
    const byUid = new Map(msgs.map((m) => [m.uid, m.raw]));
    const order: string[] = [];
    w.deps.engine.syncFolder = async (_a, folder) => {
      order.push(`sync ${folder}`);
    };
    w.deps.engine.fetchRaw = async (ref) => {
      order.push(`fetch ${ref.uid}`);
      const r = byUid.get(ref.uid);
      if (r instanceof Error) throw r;
      return Buffer.from(r ?? '');
    };
    return order;
  }
  const gone = () => Object.assign(new Error('no message at UID'), { name: 'NotFoundError', code: 'gone' });

  it('streams the folder as mboxrd after syncing it, in UID order, with the flags the import reads back', async () => {
    const w = await world();
    const u = await w.user();
    const order = await folderWith(w, u.accountId, [
      {
        uid: 7,
        raw: 'Subject: two\r\nMessage-ID: <m7@x>\r\n\r\nFrom here on\r\n>From quoted\r\n',
        starred: true,
        flags: ['\\Answered'],
      },
      { uid: 3, raw: 'Subject: one\r\nMessage-ID: <m3@x>\r\n\r\nhello\r\n', read: true },
    ]);
    const res = await w.exportFolder(u.cookie, u.accountId, 'INBOX');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/mbox');
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="INBOX-\d{4}-\d\d-\d\d\.mbox"/,
    );
    expect(res.headers.get('x-message-count')).toBe('2');
    expect(await res.text()).toBe(
      'From MAILER-DAEMON Sat Jan  3 08:30:00 2026\nStatus: RO\nSubject: one\nMessage-ID: <m3@x>\n\nhello\n\n' +
        'From MAILER-DAEMON Wed Jan  7 08:30:00 2026\nStatus: O\nX-Status: AF\nSubject: two\nMessage-ID: <m7@x>\n\n' +
        '>From here on\n>>From quoted\n\n',
    );
    expect(order).toEqual(['sync INBOX', 'fetch 3', 'fetch 7']);
    expect(w.server.calls).toEqual([]);
  });

  it('leaves out a message the server no longer has, and cuts the download when a read fails', async () => {
    const w = await world();
    const u = await w.user();
    await folderWith(w, u.accountId, [
      { uid: 1, raw: 'Subject: a\r\n\r\na\r\n' },
      { uid: 2, raw: gone() },
      { uid: 3, raw: 'Subject: c\r\n\r\nc\r\n' },
    ]);
    const ok = await (await w.exportFolder(u.cookie, u.accountId, 'INBOX')).text();
    expect(ok.match(/^From MAILER-DAEMON /gm)).toHaveLength(2);

    const v = await w.user();
    await folderWith(w, v.accountId, [
      { uid: 1, raw: 'Subject: a\r\n\r\na\r\n' },
      { uid: 2, raw: new Error('connection lost') },
    ]);
    const cut = await w.exportFolder(v.cookie, v.accountId, 'INBOX');
    expect(cut.status).toBe(200);
    await expect(cut.text()).rejects.toThrow();
    // the slot is given back after a failed export
    w.deps.engine.fetchRaw = async () => Buffer.from('Subject: a\r\n\r\na\r\n');
    expect((await w.exportFolder(v.cookie, v.accountId, 'INBOX')).status).toBe(200);
  });

  it('answers 502 and ships nothing when the folder cannot be synced first', async () => {
    const w = await world();
    const u = await w.user();
    const order = await folderWith(w, u.accountId, [{ uid: 1, raw: 'Subject: a\r\n\r\na\r\n' }]);
    w.deps.engine.syncFolder = async () => {
      throw new Error('connection refused');
    };
    const res = await w.exportFolder(u.cookie, u.accountId, 'INBOX');
    expect(res.status).toBe(502);
    expect(order).toEqual([]);
  });

  it("is 404 for another user's account, an unknown or unselectable folder and an empty one", async () => {
    const w = await world();
    const a = await w.user();
    const b = await w.user();
    await folderWith(w, b.accountId, [{ uid: 1, raw: 'Subject: theirs\r\n\r\nx\r\n' }]);
    const theirs = await w.exportFolder(a.cookie, b.accountId, 'INBOX');
    expect(theirs.status).toBe(404);
    expect(await theirs.json()).toEqual({ error: 'Account not found' });
    for (const folder of ['Nope', '[Gmail]']) {
      const res = await w.exportFolder(a.cookie, a.accountId, folder);
      expect(res.status, folder).toBe(404);
      expect(await res.json()).toEqual({ error: 'Folder not found' });
    }
    const empty = await w.exportFolder(a.cookie, a.accountId, 'Archive');
    expect(empty.status).toBe(404);
    expect(await empty.json()).toEqual({ error: 'The folder has no messages' });
  });

  it('refuses a cross-site request, a second export while one runs, and more than the hourly budget', async () => {
    const w = await world();
    const u = await w.user();
    await folderWith(w, u.accountId, [{ uid: 1, raw: 'Subject: a\r\n\r\na\r\n' }]);
    const cross = await w.exportFolder(u.cookie, u.accountId, 'INBOX', { 'sec-fetch-site': 'cross-site' });
    expect(cross.status).toBe(403);

    const first = await w.exportFolder(u.cookie, u.accountId, 'INBOX');
    expect(first.status).toBe(200);
    // the first body is not read yet: its export still holds the slot
    expect((await w.exportFolder(u.cookie, u.accountId, 'INBOX')).status).toBe(429);
    await first.text();
    const again = await w.exportFolder(u.cookie, u.accountId, 'INBOX');
    expect(again.status).toBe(200);
    await again.text();

    let asked = 0;
    w.deps.mailAccounts.rateLimiter.consume = (_key, max) => {
      asked = max;
      return { limited: true, resetMs: 60_000, count: 999 };
    };
    const limited = await w.exportFolder(u.cookie, u.accountId, 'INBOX');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(asked).toBe(MAIL_EXPORTS_PER_HOUR);
  });
});
