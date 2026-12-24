// The JMAP engine (packages/jmap) on a real schema (PGlite, or PLIMAIL_TEST_DATABASE_URL) against the fake
// JMAP server of @plimail/jmap/testing: the read model it writes, the state it keeps, what it refuses.
import type { MessageRef } from '@plimail/contract';
import { createLogger, encrypt, SharedBudget } from '@plimail/core';
import { JmapMailEngine, JmapReadOnlyError } from '@plimail/jmap';
import { FakeJmapServer, FakeMailStore } from '@plimail/jmap/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { TEST_ENCRYPTION_KEY } from '../testing.ts';

// Each test builds its schema: on a real Postgres the first one can take several seconds.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const log = createLogger({ logLevel: 'silent' });
const AUTH = `Basic ${Buffer.from('me@fake.test:pw').toString('base64')}`;
const FULL_CHECK_MS = 15 * 60_000;

const mail = (id: string, subject: string, extra = '') =>
  `Message-ID: <${id}@fake.test>\nFrom: Alice <alice@example.org>\nTo: me@fake.test\nSubject: ${subject}\nDate: Tue, 01 Dec 2026 10:00:00 +0000\n${extra}Content-Type: text/plain\n\nBody of ${subject}\n`;

let t: TestDb;
let server: FakeJmapServer;
let store: FakeMailStore;
let engine: JmapMailEngine;
let accountId: string;
let clock: number;
let events: Array<{ type: string }>;

beforeEach(async () => {
  t = await createTestDb();
  server = new FakeJmapServer();
  server.accepted.add(AUTH);
  store = new FakeMailStore(server);
  store.addMailbox('work', 'Work');
  store.addMailbox('sub', 'Sub', null, 'work');
  store.addMailbox('trash', 'Trash', 'trash');
  const { rows: u } = await t.pool.query(
    `INSERT INTO users (username, password_hash) VALUES ('jmap-' || gen_random_uuid(), 'x') RETURNING id`,
  );
  const { rows: a } = await t.pool.query(
    `INSERT INTO email_accounts (user_id, name, email_address, protocol, auth_user, auth_pass)
     VALUES ($1, 'J', 'me@fake.test', 'jmap', 'me@fake.test', $2) RETURNING id`,
    [u[0].id, encrypt('pw', TEST_ENCRYPTION_KEY)],
  );
  accountId = a[0].id;
  await t.pool.query(`INSERT INTO jmap_accounts (account_id, session_url) VALUES ($1, $2)`, [
    accountId,
    'https://jmap.fake.test/session',
  ]);
  clock = Date.UTC(2026, 11, 13, 12);
  engine = new JmapMailEngine({
    db: t.db,
    log,
    encryptionKey: TEST_ENCRYPTION_KEY,
    transport: server.transport,
    pollMs: 1e9,
    now: () => clock,
  });
  events = [];
  for (const type of [
    'new_messages',
    'sync_complete',
    'flags_synced',
    'folders_synced',
    'account_connected',
    'account_error',
  ] as const)
    engine.on(type, (e) => events.push(e));
});

afterEach(async () => {
  await engine.shutdown();
  await t.close();
});

async function cycle(): Promise<void> {
  await engine.syncNow(accountId);
}

async function start(): Promise<void> {
  await engine.start(accountId);
  // start() schedules its first cycle at 0 ms: let it fire, so the cycle below runs after it, not before
  await new Promise((r) => setTimeout(r, 5));
  await cycle();
}

const rows = async () =>
  (
    await t.pool.query(
      `SELECT folder, uid::int AS uid, message_id, flags, is_read, is_starred, subject FROM messages
       WHERE account_id = $1 ORDER BY uid, folder`,
      [accountId],
    )
  ).rows as Array<{
    folder: string;
    uid: number;
    message_id: string;
    flags: string[];
    is_read: boolean;
    subject: string;
  }>;

const state = async () =>
  (await t.pool.query('SELECT * FROM jmap_accounts WHERE account_id = $1', [accountId])).rows[0];

const ref = (r: { folder: string; uid: number; message_id: string }, epoch = 1): MessageRef => ({
  accountId,
  folder: r.folder,
  uid: r.uid,
  uidValidity: epoch,
  messageId: r.message_id,
});

describe('JMAP sync, first pass', () => {
  it('writes folders, one row per mailbox of each Email under one synthetic UID, flags from keywords', async () => {
    store.add(mail('a', 'One'), ['inbox'], ['$seen', '$hasnoattachment', '$Plimail_ABC']);
    store.add(mail('b', 'Two'), ['inbox', 'work'], ['$flagged']);
    store.add(mail('c', 'Three'), ['sub']);
    await start();

    const folders = (
      await t.pool.query(
        `SELECT path, special_use, uid_validity::int AS v, server_total_count::int AS total FROM folders
         WHERE account_id = $1 ORDER BY path`,
        [accountId],
      )
    ).rows;
    expect(folders).toEqual([
      { path: 'INBOX', special_use: null, v: 1, total: 2 },
      { path: 'Trash', special_use: '\\Trash', v: 1, total: 0 },
      { path: 'Work', special_use: null, v: 1, total: 1 },
      { path: 'Work/Sub', special_use: null, v: 1, total: 1 },
    ]);
    expect(await rows()).toEqual([
      expect.objectContaining({
        folder: 'INBOX',
        uid: 1,
        message_id: '<a@fake.test>',
        flags: ['\\Seen', '$plimail_abc'],
        is_read: true,
      }),
      expect.objectContaining({
        folder: 'INBOX',
        uid: 2,
        flags: ['\\Flagged'],
        is_starred: true,
        is_read: false,
      }),
      expect.objectContaining({ folder: 'Work', uid: 2, message_id: '<b@fake.test>' }),
      expect.objectContaining({ folder: 'Work/Sub', uid: 3, subject: 'Three' }),
    ]);
    const s = await state();
    expect(s.email_state).toBe('e4');
    expect(Number(s.next_uid)).toBe(4);
    expect(s.jmap_account_id).toBe('A1');
    expect(engine.health(accountId)).toMatchObject({
      state: 'idle',
      mode: 'poll',
      connected: true,
      problem: null,
    });
    expect(events.map((e) => e.type)).toContain('account_connected');
    // a first sync is not new mail
    expect(events.map((e) => e.type)).not.toContain('new_messages');
  });
});

describe('JMAP sync, changes', () => {
  it('follows new mail, flags, moves and destroys, announcing new INBOX mail', async () => {
    const a = store.add(mail('a', 'One'));
    const b = store.add(mail('b', 'Two'));
    await start();
    events = [];
    store.add(mail('n', 'New'));
    store.setKeywords(a, ['$seen']);
    store.setMailboxes(b, ['work']);
    await cycle();
    expect(events.find((e) => e.type === 'new_messages')).toMatchObject({ folder: 'INBOX', count: 1 });
    expect(events.map((e) => e.type)).toContain('flags_synced');
    expect(await rows()).toEqual([
      expect.objectContaining({ folder: 'INBOX', uid: 1, is_read: true }),
      // the move keeps the UID
      expect.objectContaining({ folder: 'Work', uid: 2 }),
      expect.objectContaining({ folder: 'INBOX', uid: 3, subject: 'New' }),
    ]);
    store.destroy(a);
    await cycle();
    expect((await rows()).map((r) => r.uid)).toEqual([2, 3]);
  });

  it('never advances the state past rows it did not write: a failed page leaves it where it was', async () => {
    store.add(mail('a', 'One'));
    await start();
    const before = (await state()).email_state;
    store.add(mail('b', 'Two'));
    const get = server.methods.get('Email/get');
    server.methods.set('Email/get', () => ({ error: 'serverFail' }));
    await cycle();
    expect((await state()).email_state).toBe(before);
    const h = engine.health(accountId);
    expect(h.state).toBe('failed');
    expect(h.problem).toMatch(/JMAP sync failed/);
    expect(events.map((e) => e.type)).toContain('account_error');
    const account = (await t.pool.query('SELECT sync_error FROM email_accounts WHERE id = $1', [accountId]))
      .rows[0];
    expect(account.sync_error).toMatch(/serverFail/);
    // the server answers again: the next cycle catches up from the same state
    if (get) server.methods.set('Email/get', get);
    await cycle();
    expect((await rows()).map((r) => r.subject)).toEqual(['One', 'Two']);
    expect(engine.health(accountId)).toMatchObject({ state: 'idle', problem: null });
  });

  it('resyncs on cannotCalculateChanges, and a partial listing removes nothing', async () => {
    store.add(mail('a', 'One'));
    const b = store.add(mail('b', 'Two'));
    store.add(mail('c', 'Three'));
    await start();
    store.silently(() => store.destroy(b));
    store.forgetChanges();
    store.queryCap = 1;
    const kept = (await state()).email_state;
    await cycle();
    // b is gone on the server, but the listing was short: its row stays, the state does not move
    expect((await rows()).map((r) => r.uid)).toEqual([1, 2, 3]);
    expect((await state()).email_state).toBe(kept);
    expect(engine.health(accountId).problem).toMatch(/listed only part of INBOX/);
    store.queryCap = null;
    await cycle();
    expect((await rows()).map((r) => r.uid)).toEqual([1, 3]);
    expect(engine.health(accountId).problem).toBeNull();
  });

  it('checks membership every 15 minutes and repairs what the changes missed', async () => {
    const a = store.add(mail('a', 'One'));
    store.add(mail('b', 'Two'));
    await start();
    store.silently(() => store.setMailboxes(a, ['trash']));
    await cycle();
    expect((await rows()).find((r) => r.uid === 1)?.folder).toBe('INBOX');
    clock += FULL_CHECK_MS;
    await cycle();
    expect((await rows()).find((r) => r.uid === 1)?.folder).toBe('Trash');
  });

  it('renames a folder with its rows, and drops the rows of a mailbox that is gone', async () => {
    store.add(mail('a', 'One'), ['sub']);
    store.add(mail('b', 'Two'), ['trash']);
    await start();
    store.renameMailbox('work', 'Projects');
    await cycle();
    expect((await rows()).map((r) => r.folder)).toEqual(['Projects/Sub', 'Trash']);
    expect(events.map((e) => e.type)).toContain('folders_synced');
    store.destroyMailbox('trash');
    await cycle();
    expect((await rows()).map((r) => r.folder)).toEqual(['Projects/Sub']);
  });

  it('raises the epoch when the Email map is lost, so no old ref can name another Email', async () => {
    store.add(mail('a', 'One'));
    await start();
    await t.pool.query('DELETE FROM jmap_emails WHERE account_id = $1', [accountId]);
    await t.pool.query('UPDATE jmap_accounts SET email_state = NULL WHERE account_id = $1', [accountId]);
    await cycle();
    const s = await state();
    expect(s.epoch).toBe(2);
    const r = await rows();
    expect(r.map((x) => x.uid)).toEqual([2]);
    const folder = (await t.pool.query(`SELECT uid_validity::int AS v FROM folders WHERE path = 'INBOX'`))
      .rows[0];
    expect(folder.v).toBe(2);
    await expect(engine.fetchBody(ref({ ...r[0], uid: 1 } as never, 1))).rejects.toMatchObject({
      code: 'uidvalidity_changed',
    });
  });
});

describe('JMAP bodies', () => {
  const RICH = [
    'Message-ID: <rich@fake.test>',
    'From: Alice <alice@example.org>',
    'Subject: Rich',
    'Content-Type: multipart/mixed; boundary="b"',
    '',
    '--b',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p onclick="x()">Hello <b>there</b></p><script>alert(1)</script>',
    '--b',
    'Content-Type: application/pdf; name="doc.pdf"',
    'Content-Disposition: attachment; filename="doc.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('%PDF-1.4 hello').toString('base64'),
    '--b--',
    '',
  ].join('\n');

  it('reads the blob, sanitizes and stores the body like IMAP, and serves its parts', async () => {
    store.add(RICH);
    await start();
    const [row] = await rows();
    const body = await engine.fetchBody(ref(row as never));
    expect(body.html).toContain('Hello <b>there</b>');
    expect(body.html).not.toMatch(/script|onclick/);
    expect(body.attachments).toEqual([
      // encoded size, as IMAP gives it
      { partId: '2', filename: 'doc.pdf', contentType: 'application/pdf', size: 20, contentId: null },
    ]);
    const stored = (
      await t.pool.query('SELECT body_html, attachments FROM messages WHERE uid = $1', [row?.uid])
    ).rows[0];
    expect(stored.body_html).toContain('Hello');
    expect(stored.attachments[0].part).toBe('2');
    const [part] = await engine.fetchParts(ref(row as never), ['2', '9']);
    expect(Buffer.from(part?.data ?? []).toString()).toBe('%PDF-1.4 hello');
    const win = await engine.readPartWindow(ref(row as never), '2', { start: 5, length: 3, meta: true });
    expect(Buffer.from(win?.bytes ?? []).toString()).toBe('1.4');
    expect(win?.meta).toEqual({ type: 'application/pdf', encoding: null, size: 14 });
    const raw = await engine.fetchRaw(ref(row as never));
    expect(Buffer.from(raw).toString()).toContain('Subject: Rich');
  });

  it('keeps the images of a body apart, gives them back, and reads the blob again when one is lost', async () => {
    const logo = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(3000, 'logo')]);
    const uri = `data:image/png;base64,${logo.toString('base64')}`;
    const photo = `data:image/png;base64,${Buffer.concat([logo, logo]).toString('base64')}`;
    store.add(
      [
        'Message-ID: <img@fake.test>',
        'From: a@example.org',
        'Subject: Img',
        'Content-Type: text/html; charset=utf-8',
        '',
        `<p>Hi</p><img src="${uri}"><img src="${photo}">`,
        '',
      ].join('\n'),
    );
    await start();
    const [row] = await rows();
    const raw = async () =>
      (await t.pool.query('SELECT body_html FROM messages WHERE uid = $1', [row?.uid])).rows[0].body_html;
    const first = await engine.fetchBody(ref(row as never));
    expect(first.html).toContain(uri);
    expect(await raw()).toMatch(/plimail-inline:[0-9a-f]{64}/);
    expect(await raw()).not.toContain('base64');
    expect(await engine.fetchBody(ref(row as never))).toMatchObject({ html: first.html });
    // One of the two is lost: the guard is the row as stored, not the body half put back.
    await t.pool.query("UPDATE messages SET snippet = 'before' WHERE uid = $1", [row?.uid]);
    await t.pool.query('DELETE FROM mail_inline_images WHERE octet_length(content) < 5000');
    expect(await engine.fetchBody(ref(row as never))).toMatchObject({ html: first.html });
    expect((await t.pool.query('SELECT 1 FROM mail_inline_images')).rows).toHaveLength(2);
    const [now] = (await t.pool.query('SELECT snippet FROM messages WHERE uid = $1', [row?.uid])).rows;
    expect(now.snippet).toBe('Hi');
  });

  it('refuses a ref whose Message-ID is not the message at that UID', async () => {
    store.add(mail('a', 'One'));
    await start();
    const [row] = await rows();
    await expect(engine.fetchRaw({ ...ref(row as never), messageId: '<other@x>' })).rejects.toMatchObject({
      code: 'mismatch',
    });
  });
});

describe('JMAP writes', () => {
  it('refuses every write before anything reaches the server', async () => {
    store.add(mail('a', 'One'));
    await start();
    const [row] = await rows();
    const r = ref(row as never);
    const before = server.requests.length;
    const writes: Array<() => Promise<unknown>> = [
      () => engine.setFlags([r], ['\\Seen'], 'add'),
      () => engine.move([r], 'Trash'),
      () => engine.remove([r]),
      () => engine.removeDraft(accountId, 'Drafts', 1),
      () => engine.emptyFolder(accountId, 'INBOX'),
      () => engine.append(accountId, 'INBOX', new Uint8Array([1]), []),
      () => engine.markAllRead(accountId, 'INBOX'),
      () => engine.applyInboxRules(accountId, []),
      () => engine.copy([r], 'Trash'),
      () => engine.setKeywords([r], ['$x'], 'add'),
      () => engine.createFolder(accountId, 'New'),
      () => engine.renameFolder(accountId, 'INBOX', 'X'),
      () => engine.deleteFolder(accountId, 'INBOX'),
    ];
    for (const w of writes) await expect(w()).rejects.toBeInstanceOf(JmapReadOnlyError);
    expect(server.requests.length).toBe(before);
    // over the whole life of the account: only reads, never an upload or a /set, /import, /copy
    expect(server.requests.some((q) => q.url.includes('/upload/'))).toBe(false);
    expect(store.ran.every((m) => /\/(get|changes|query)$/.test(m))).toBe(true);
    expect((await rows())[0]?.is_read).toBe(false);
  });

  it('reports a wrong password as a failed account, never as fine', async () => {
    server.accepted.clear();
    await start();
    const h = engine.health(accountId);
    expect(h).toMatchObject({ state: 'failed', connected: false });
    expect(h.problem).toMatch(/authentication|401/i);
    const a = (await t.pool.query('SELECT sync_error_code FROM email_accounts WHERE id = $1', [accountId]))
      .rows[0];
    expect(a.sync_error_code).toBe('auth_failed');
  });
});

// The server decides what it answers, not how long a cycle lasts nor what it keeps in memory.
describe('JMAP sync, a server that never ends', () => {
  const newEngine = (memory: SharedBudget) =>
    new JmapMailEngine({
      db: t.db,
      log,
      encryptionKey: TEST_ENCRYPTION_KEY,
      transport: server.transport,
      pollMs: 1e9,
      now: () => clock,
      memory,
    });
  const MB = 1024 * 1024;

  it('stops listing when the share of the user is full, says so, and gives the memory back', async () => {
    const memory = new SharedBudget({ what: 'test', perOwner: MB, total: 2 * MB });
    engine = newEngine(memory);
    let seq = 0;
    let peak = 0;
    let queries = 0;
    server.methods.set('Email/query', (a) => {
      queries++;
      peak = Math.max(peak, memory.heldBy());
      if (queries > 500) throw new Error('the listing goes on');
      const ids = Array.from({ length: 500 }, () => `x${seq++}`);
      return { accountId: 'A1', ids, position: a.position, total: 1e9 };
    });
    server.methods.set('Email/get', (a) => ({ state: 'e1', list: [], notFound: a.ids ?? [] }));
    await start();
    expect(engine.health(accountId).problem).toMatch(/listed only part/);
    expect(peak).toBeLessThanOrEqual(MB);
    expect(memory.heldBy()).toBe(0);

    // it would end the same way a minute later: not before 15 minutes, and the problem stays shown meanwhile
    const listings = queries;
    clock += 60_000;
    await cycle();
    expect(queries).toBe(listings);
    expect(engine.health(accountId).problem).toMatch(/listed only part/);
    clock += FULL_CHECK_MS;
    queries = 0;
    await cycle();
    expect(queries).toBeGreaterThan(0);
  });

  it('ends a listing on a page that brings nothing new', async () => {
    store.add(mail('a', 'One'));
    let queries = 0;
    server.methods.set('Email/query', (a) => {
      if (++queries > 50) throw new Error('the listing goes on');
      return { accountId: 'A1', ids: ['E1'], position: a.position };
    });
    await start();
    // two pages for each of the four mailboxes, in the scheduled cycle and in the asked one
    expect(queries).toBeLessThanOrEqual(16);
    expect((await rows()).map((r) => r.subject)).toEqual(['One']);
  });

  it('takes a bounded number of change pages in one cycle and goes on in the next', async () => {
    await start();
    let n = 0;
    let max = 250;
    server.methods.set('Email/changes', () => {
      n++;
      return { newState: `s${n}`, hasMoreChanges: n < max, created: [], updated: [], destroyed: [] };
    });
    await cycle();
    expect(n).toBe(200);
    expect((await state()).email_state).toBe('s200');
    await cycle();
    expect(n).toBe(250);
    max = 0;
    expect(engine.health(accountId)).toMatchObject({ state: 'idle', problem: null });
  });

  it('takes an answer too large to read as too many changes: a full resync', async () => {
    store.add(mail('a', 'One'));
    await start();
    store.add(mail('b', 'Two'));
    server.methods.set('Email/changes', () => ({ newState: 'x', created: ['y'.repeat(9 * MB)] }));
    await cycle();
    expect((await rows()).map((r) => r.subject)).toEqual(['One', 'Two']);
    expect(engine.health(accountId)).toMatchObject({ state: 'idle', problem: null });
  });

  it('stop() ends the cycle under way, even inside an exchange the server never finishes', async () => {
    let asked = () => {};
    const waiting = new Promise<void>((r) => {
      asked = r;
    });
    engine = new JmapMailEngine({
      db: t.db,
      log,
      encryptionKey: TEST_ENCRYPTION_KEY,
      transport: (req) => {
        if (!req.url.pathname.startsWith('/api')) return server.transport(req);
        asked();
        return new Promise((_, no) => req.signal.addEventListener('abort', () => no(new Error('aborted'))));
      },
      pollMs: 1e9,
      now: () => clock,
    });
    await engine.start(accountId);
    await waiting;
    const from = performance.now();
    await engine.stop(accountId);
    expect(performance.now() - from).toBeLessThan(2_000);
  });

  it('refuses ids and answers no honest server sends', async () => {
    store.add(mail('a', 'One'));
    server.methods.set('Email/query', () => ({ ids: ['x'.repeat(300)], total: 1 }));
    await start();
    expect(engine.health(accountId).problem).toMatch(/an id that is not one/);
  });

  it('lists a mailbox of 200,000 mails within the default share', async () => {
    await start();
    await engine.stop(accountId);
    const memory = new SharedBudget({ what: 'test', perOwner: 256 * MB, total: 768 * MB });
    engine = newEngine(memory);
    const all = Array.from({ length: 200_000 }, (_, i) => `Mf8a1b2c3d4e5f60718293a4b${i}`);
    server.methods.set('Email/query', (a) => {
      const position = a.position as number;
      const inbox = (a.filter as { inMailbox: string }).inMailbox === 'inbox';
      return {
        ids: inbox ? all.slice(position, position + 500) : [],
        total: inbox ? all.length : 0,
        position,
      };
    });
    // what is measured is the listing: the mails themselves are gone by the time they are fetched
    let fetched = 0;
    server.methods.set('Email/get', (a) => {
      fetched += (a.ids as string[]).length;
      return { state: 'e1', list: [], notFound: a.ids ?? [] };
    });
    await t.pool.query('UPDATE jmap_accounts SET email_state = NULL WHERE account_id = $1', [accountId]);
    await start();
    expect(fetched).toBe(200_000);
    expect(engine.health(accountId)).toMatchObject({ state: 'idle', problem: null });
    expect(memory.heldBy()).toBe(0);
  }, 120_000);
});
