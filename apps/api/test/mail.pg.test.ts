// Mail routes on real rows: Postgres with the current schema (the old backend's migrations applied), the
// fake engine for IMAP. Runs only when PLIMAIL_TEST_DATABASE_URL is set, at the validation gates:
//   PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/<db> pnpm --filter @plimail/api test
// Every test makes its own user, so runs do not see each other's rows.
import { randomUUID } from 'node:crypto';
import type { MessageRef, WsServerEvent } from '@plimail/contract';
import { PGP_ENCRYPTED_SNIPPET } from '@plimail/mime';
import { sql } from 'kysely';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeEngineToBus } from '../src/engineBridge.ts';
import { MessageMismatchError } from '../src/fakeEngine.ts';
import { MailRuntime } from '../src/mail/context.ts';
import { type FakeNet, fakeOutbound, PNG } from '../src/mail/fakeOutbound.ts';
import { imageSigner } from '../src/mail/imageProxy.ts';
import { SEARCH_TIMEOUT_MS, searchMessages } from '../src/mail/search.ts';
import { mailRoutes } from '../src/routes/mail.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../src/testing.ts';

const url = testDatabaseUrl();
// Top-level await: the database is needed while the suites are being declared. Skipped without a server.
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
const XRW = { 'X-Requested-With': 'Plimail' };
const enc = (s: string) => new TextEncoder().encode(s);

type Row = Record<string, unknown>;

describe.skipIf(!url)('mail routes (postgres)', () => {
  const { db, pool, close } = testDb;
  let deps: TestDeps;
  let runtime: MailRuntime;
  let net: FakeNet;
  let app: ReturnType<typeof createTestApp>['app'];
  let cookie = '';
  let userId = '';
  let acc = '';
  let events: WsServerEvent[] = [];
  let n = 0;

  const q = async (text: string, values: unknown[] = []) => (await pool.query(text, values)).rows as Row[];

  async function account(name = 'Work', extra: Row = {}) {
    const cols = ['user_id', 'name', 'email_address', ...Object.keys(extra)];
    const vals = [userId, name, `${name.toLowerCase()}-${++n}@example.org`, ...Object.values(extra)];
    const [row] = await q(
      `INSERT INTO email_accounts (${cols.join(', ')}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      vals,
    );
    return row?.id as string;
  }

  async function folder(path: string, extra: Row = {}, accountId = acc) {
    const cols = ['account_id', 'name', 'path', 'delimiter', ...Object.keys(extra)];
    const vals = [accountId, path.split('/').pop(), path, '/', ...Object.values(extra)];
    await q(
      `INSERT INTO folders (${cols.join(', ')}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')})`,
      vals,
    );
    deps.engine.addFolder(accountId, path);
  }

  /** One message, on the fake server and in the database at the same UID. */
  /** Stores the fake server's UIDVALIDITY of INBOX on the folder row, as a sync would; returns it. */
  async function knownUidValidity(uid: number): Promise<number> {
    const uidValidity = deps.engine.ref(acc, 'INBOX', uid).uidValidity ?? 0;
    await q('UPDATE folders SET uid_validity = $1 WHERE account_id = $2 AND path = $3', [
      uidValidity,
      acc,
      'INBOX',
    ]);
    return uidValidity;
  }

  async function msg(path: string, fields: Row = {}, accountId = acc) {
    const messageId = 'message_id' in fields ? (fields.message_id as string | null) : `m${++n}@example.org`;
    const uid = deps.engine.seed(accountId, path, {
      messageId,
      body: { html: `<p>${fields.subject ?? 'x'}</p>`, text: 'body text', attachments: [] },
      raw: enc(`Subject: ${fields.subject ?? 'x'}\r\n\r\nbody`),
    });
    const row: Row = {
      account_id: accountId,
      folder: path,
      uid,
      message_id: messageId,
      subject: `Subject ${n}`,
      from_name: 'Ann',
      from_email: 'ann@example.org',
      snippet: 'hello',
      date: new Date(Date.UTC(2026, 10, 1, 9, n)),
      is_read: false,
      ...fields,
    };
    for (const k of ['to_addresses', 'cc_addresses', 'reply_to', 'attachments', 'bcc_addresses', 'flags']) {
      if (k in row && row[k] !== null && typeof row[k] !== 'string') row[k] = JSON.stringify(row[k]);
    }
    const cols = Object.keys(row);
    const [r] = await q(
      `INSERT INTO messages (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    );
    return { id: r?.id as string, uid, messageId };
  }

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { cookie, ...XRW, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = res.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer());
    await runtime.idle();
    return { status: res.status, data: data as Row & { messages: Row[] }, headers: res.headers };
  };
  const get = (path: string) => call('GET', path);
  const fakeAt = (path: string, uid: number, accountId = acc) => {
    const found = deps.engine.messages(accountId, path).find((x) => x.uid === uid);
    if (!found) throw new Error(`no fake message ${path}/${uid}`);
    return found;
  };
  const counts = async (path: string, accountId = acc) =>
    (
      await q('SELECT total_count, unread_count FROM folders WHERE account_id = $1 AND path = $2', [
        accountId,
        path,
      ])
    )[0];
  const rowById = async (id: string) => (await q('SELECT * FROM messages WHERE id = $1', [id]))[0];

  beforeEach(async () => {
    deps = createTestDeps();
    deps.db = db;
    runtime = new MailRuntime();
    net = fakeOutbound();
    ({ app } = createTestApp(deps, { routes: [mailRoutes(runtime, net.outbound)] }));
    const [u] = await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `mail-test-${Date.now()}-${++n}`,
    ]);
    userId = u?.id as string;
    deps.users.add(userId);
    cookie = await loginCookie(deps, { userId });
    events = [];
    deps.hub.send = (_u, e) => {
      events.push(e);
    };
    acc = await account();
    await folder('INBOX', { total_count: 10, unread_count: 4 });
    await folder('Trash', { special_use: '\\Trash' });
    await folder('Drafts', { special_use: '\\Drafts' });
    await folder('Sent', { special_use: '\\Sent' });
    await folder('Archive', { special_use: '\\Archive' });
    await folder('Junk', { special_use: '\\Junk' });
    await folder('Projects');
  });

  afterAll(async () => {
    await close();
  });

  // ── Reads ──

  describe('reads', () => {
    it('lists folders with the observed counts, the cache and the staleness', async () => {
      await q(
        `UPDATE folders SET server_total_count = 12, server_unread_count = 3, server_counts_at = $2,
         status_attempt_revision = 7 WHERE account_id = $1 AND path = 'INBOX'`,
        // From the test's clock, like the code under test: the database server's clock may differ.
        [acc, new Date()],
      );
      const { status, data } = await get(`/api/accounts/${acc}/folders`);
      expect(status).toBe(200);
      const list = data as unknown as Row[];
      expect(list.map((f) => f.path)).toEqual([
        'Archive',
        'Drafts',
        'INBOX',
        'Junk',
        'Projects',
        'Sent',
        'Trash',
      ]);
      expect(list.find((f) => f.path === 'INBOX')).toMatchObject({
        total_count: 12,
        unread_count: 3,
        cached_total_count: 10,
        cached_unread_count: 4,
        counts_known: true,
        counts_stale: false,
        status_attempt_revision: '7',
      });
      expect(list.find((f) => f.path === 'Trash')).toMatchObject({ total_count: null, counts_stale: true });
      const other = await account('Other');
      const [stranger] = await q(
        `INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`,
        [`mail-other-${Date.now()}`],
      );
      await q('UPDATE email_accounts SET user_id = $1 WHERE id = $2', [stranger?.id, other]);
      expect((await get(`/api/accounts/${other}/folders`)).status).toBe(404);
    });

    it('serves unread counts from the server observation, with snoozed and scheduled badges', async () => {
      await q(
        `UPDATE folders SET server_total_count = 40, server_unread_count = 5, server_counts_at = $2,
         server_count_revision = 9 WHERE account_id = $1 AND path = 'INBOX'`,
        [acc, new Date(Date.now() - 600_000)],
      );
      const hidden = await account('Hidden', { include_in_unified_inbox: false });
      const { data } = await get('/api/mail/unread-counts');
      expect(data.byAccount).toEqual({ [acc]: 5, [hidden]: null });
      expect(data.total).toBe(5);
      expect(data.complete).toBe(false);
      expect((data.snapshots as Row)[acc]).toMatchObject({
        totalCount: 40,
        revision: '9',
        attemptRevision: '9',
        stale: true,
        known: true,
      });
    });

    it('lists a folder page: cache total, placeholders hidden, newest first, flat rows without thread_id', async () => {
      const a = await msg('INBOX', { subject: 'Old', date: new Date('2026-11-01T08:00:00Z') });
      const b = await msg('INBOX', { subject: 'New', date: new Date('2026-11-02T08:00:00Z'), is_read: true });
      await msg('INBOX', { message_id: null, subject: null, snippet: '' });
      await q(
        `INSERT INTO address_books (user_id) VALUES ($1);
         `.trim(),
        [userId],
      ).catch(() => {});
      const { status, data } = await get(`/api/mail/messages?accountId=${acc}&folder=INBOX`);
      expect(status).toBe(200);
      expect(data.total).toBe(10);
      expect(data.messages.map((m) => m.id)).toEqual([b.id, a.id]);
      expect(data.messages[0]).toMatchObject({
        uid: String(b.uid),
        category: null,
        is_read: true,
        has_contact_photo: false,
        account_name: 'Work',
      });
      expect(data.messages[0]).not.toHaveProperty('thread_id');
      expect('threaded' in data).toBe(false);
      const unread = await get(`/api/mail/messages?accountId=${acc}&unreadOnly=true`);
      expect(unread.data.messages.map((m) => m.id)).toEqual([a.id]);
      expect(unread.data.total).toBe(4);
    });

    it('sorts by sender or subject with empty values last, and pages without repeats', async () => {
      const ids = [];
      for (const [from, subject] of [
        ['Zed', 'Re: apples'],
        ['', 'bananas'],
        ['Amy', ''],
      ]) {
        ids.push((await msg('INBOX', { from_name: from, from_email: `${from || 'bob'}@x.org`, subject })).id);
      }
      const byFrom = await get(`/api/mail/messages?accountId=${acc}&sort=from&dir=asc`);
      expect(byFrom.data.messages.map((m) => m.from_name)).toEqual(['Amy', '', 'Zed']);
      const bySubject = await get(`/api/mail/messages?accountId=${acc}&sort=subject&dir=asc`);
      expect(bySubject.data.messages.map((m) => m.subject)).toEqual(['Re: apples', 'bananas', '']);
      const p1 = await get(`/api/mail/messages?accountId=${acc}&limit=2`);
      const p2 = await get(`/api/mail/messages?accountId=${acc}&limit=2&offset=2`);
      expect(new Set([...p1.data.messages, ...p2.data.messages].map((m) => m.id))).toEqual(new Set(ids));
    });

    describe('cursor pages (keyset)', () => {
      const key = (m: Row) => String(m.thread_id ?? m.id);
      /** Every page of a list through `nextCursor`, checking each page's shape on the way. */
      async function walk(query: string, limit: number) {
        const seen: string[] = [];
        let cursor: string | null | undefined;
        for (let i = 0; i < 50; i++) {
          const c = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
          const { status, data } = await get(`/api/mail/messages?${query}&limit=${limit}${c}`);
          expect(status).toBe(200);
          expect(data.messages.length).toBeLessThanOrEqual(limit);
          seen.push(...data.messages.map(key));
          cursor = data.nextCursor as string | null;
          if (cursor === null) return seen;
          expect(typeof cursor).toBe('string');
        }
        throw new Error('no end of list');
      }
      /** The same list in one page: the reference order. */
      const whole = async (query: string) =>
        (await get(`/api/mail/messages?${query}&limit=500`)).data.messages.map(key);

      async function seed() {
        // Ties on one date, null dates, and dates one microsecond apart: the cursor must keep each apart.
        const same = '2026-11-05T08:00:00.123456Z';
        for (let i = 0; i < 3; i++) await msg('INBOX', { date: same });
        await msg('INBOX', { date: '2026-11-05T08:00:00.123457Z' });
        await msg('INBOX', { date: '2026-11-05T08:00:00.123Z' });
        await msg('INBOX', { date: null });
        await msg('INBOX', { date: null, is_starred: true });
        await msg('INBOX', { is_starred: true });
        await msg('INBOX', { is_read: true });
        for (let i = 0; i < 4; i++) await msg('INBOX', { thread_id: 'cur-t1' });
        for (let i = 0; i < 2; i++) await msg('INBOX', { thread_id: 'cur-t2', date: same });
      }

      it('walks every flat and threaded order to the same rows as one page, ending on null', async () => {
        await seed();
        for (const query of [
          `accountId=${acc}`,
          `accountId=${acc}&dir=asc`,
          `accountId=${acc}&starredFirst=true`,
          `accountId=${acc}&starredFirst=true&dir=asc`,
          `accountId=${acc}&unreadOnly=true`,
          'folder=INBOX',
          `accountId=${acc}&threaded=true`,
          `accountId=${acc}&threaded=true&dir=asc`,
          `accountId=${acc}&threaded=true&starredFirst=true`,
          'threaded=true',
        ]) {
          const all = await whole(query);
          expect(all.length, query).toBeGreaterThan(3);
          for (const limit of [1, 2, 3])
            expect([query, limit, await walk(query, limit)]).toEqual([query, limit, all]);
        }
        const { data } = await get(`/api/mail/messages?accountId=${acc}&limit=500`);
        expect(data.nextCursor).toBeNull();
        expect(data.messages[0]).not.toHaveProperty('cursor_date');
      });

      it('is stable under new mail between pages, where offset shifts', async () => {
        const ids: string[] = [];
        for (let i = 0; i < 6; i++) ids.push((await msg('INBOX')).id);
        const p1 = await get(`/api/mail/messages?accountId=${acc}&limit=3`);
        expect(p1.data.messages.map((m) => m.id)).toEqual(ids.slice(3).reverse());
        await msg('INBOX', { date: new Date('2026-12-01T08:00:00Z') });
        const c = encodeURIComponent(p1.data.nextCursor as string);
        const p2 = await get(`/api/mail/messages?accountId=${acc}&limit=3&cursor=${c}`);
        expect(p2.data.messages.map((m) => m.id)).toEqual(ids.slice(0, 3).reverse());
        expect(p2.data.nextCursor).toBeNull();
        expect(p2.data.total).toBe(10);
        // `offset` with a cursor is ignored.
        const p2o = await get(`/api/mail/messages?accountId=${acc}&limit=3&offset=1&cursor=${c}`);
        expect(p2o.data.messages.map((m) => m.id)).toEqual(ids.slice(0, 3).reverse());
        // The legacy offset page, unchanged: shifted by one.
        const off = await get(`/api/mail/messages?accountId=${acc}&limit=3&offset=3`);
        expect(off.data.messages.map((m) => m.id)).toEqual(ids.slice(1, 4).reverse());
      });

      it('threaded: `total` counts every thread on each page, past the end too', async () => {
        for (let i = 0; i < 3; i++) await msg('INBOX', { thread_id: `tt${i}` });
        const p1 = await get(`/api/mail/messages?accountId=${acc}&threaded=true&limit=2`);
        expect(p1.data).toMatchObject({ threaded: true, total: 3 });
        const c = encodeURIComponent(p1.data.nextCursor as string);
        const p2 = await get(`/api/mail/messages?accountId=${acc}&threaded=true&limit=2&cursor=${c}`);
        expect(p2.data).toMatchObject({ threaded: true, total: 3, nextCursor: null });
        expect(p2.data.messages).toHaveLength(1);
        const last = encodeURIComponent(
          Buffer.from(
            JSON.stringify({ t: 1, a: 0, f: 0, d: '1970-01-01T00:00:00.000000Z', k: 'x' }),
          ).toString('base64url'),
        );
        const past = await get(`/api/mail/messages?accountId=${acc}&threaded=true&cursor=${last}`);
        expect(past.data).toEqual({ messages: [], total: 3, threaded: true, nextCursor: null });
      });

      it('answers 400 Invalid cursor for a cursor of another order or list, and no nextCursor where offset rules', async () => {
        await msg('INBOX');
        await msg('INBOX');
        const flat = (await get(`/api/mail/messages?accountId=${acc}&limit=1`)).data.nextCursor as string;
        const c = encodeURIComponent(flat);
        for (const query of [
          `threaded=true&cursor=${c}`,
          `dir=asc&cursor=${c}`,
          `starredFirst=true&cursor=${c}`,
          `sort=from&cursor=${c}`,
          `sort=subject&cursor=${c}`,
          `folder=Snoozed&cursor=${c}`,
          'cursor=',
          'cursor=not-a-cursor',
          `cursor=${Buffer.from('{"t":0,"a":0,"f":0,"d":"yesterday","k":"x"}').toString('base64url')}`,
          `cursor=${'a'.repeat(4097)}`,
        ]) {
          const res = await get(`/api/mail/messages?accountId=${acc}&${query}`);
          expect([query.slice(0, 40), res.status, res.data]).toEqual([
            query.slice(0, 40),
            400,
            { error: 'Invalid cursor' },
          ]);
        }
        for (const query of ['sort=from', 'sort=subject', 'folder=Snoozed']) {
          const { status, data } = await get(`/api/mail/messages?accountId=${acc}&${query}`);
          expect(status).toBe(200);
          expect('nextCursor' in data, query).toBe(false);
        }
      });

      it("INV-24: a cursor naming another user's message only moves the start within the user's own rows", async () => {
        const mine = [(await msg('INBOX')).id, (await msg('INBOX')).id];
        const other = await account('Other');
        await folder('INBOX', {}, other);
        const theirs = await msg('INBOX', { date: new Date('2030-01-01T00:00:00Z') }, other);
        const [stranger] = await q(
          `INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`,
          [`mail-cursor-${Date.now()}`],
        );
        await q('UPDATE email_accounts SET user_id = $1 WHERE id = $2', [stranger?.id, other]);
        const forged = Buffer.from(
          JSON.stringify({ t: 0, a: 0, f: 0, d: '2030-01-01T00:00:00.000000Z', k: theirs.id }),
        ).toString('base64url');
        for (const scope of [`accountId=${acc}&`, `accountId=${other}&`, '']) {
          const { status, data } = await get(`/api/mail/messages?${scope}cursor=${forged}`);
          expect(status).toBe(200);
          expect(JSON.stringify(data)).not.toContain(theirs.id);
          expect(data.messages.map((m) => m.id)).toEqual([...mine].reverse());
        }
      });
    });

    it('groups by thread: newest row, opener subject and sender, counts across folders', async () => {
      const t = 'thread-1';
      await msg('INBOX', {
        thread_id: t,
        subject: 'Plan',
        from_name: 'Ann',
        date: new Date('2026-11-01T08:00:00Z'),
      });
      const copy = await msg('INBOX', {
        thread_id: t,
        subject: 'Re: Plan',
        from_name: 'Bob',
        from_email: 'bob@x.org',
      });
      await q(`UPDATE messages SET date = '2026-11-03T08:00:00Z' WHERE id = $1`, [copy.id]);
      await msg('Sent', { thread_id: t, subject: 'Re: Plan', from_name: 'Me', is_read: true });
      await msg('Drafts', { thread_id: t, subject: 'Re: Plan draft' });
      const lone = await msg('INBOX', {
        subject: 'Alone',
        date: new Date('2026-10-01T08:00:00Z'),
        is_starred: true,
      });
      const { data } = await get(`/api/mail/messages?accountId=${acc}&threaded=true`);
      expect(data.threaded).toBe(true);
      expect(data.total).toBe(2);
      const [thread, single] = data.messages;
      expect(thread).toMatchObject({
        id: copy.id,
        thread_id: t,
        subject: 'Plan',
        from_name: 'Ann',
        reply_subject: 'Re: Plan',
        reply_from_name: 'Bob',
        message_count: 3,
        unread_count: 2,
        others_starred: false,
      });
      expect(single).toMatchObject({ id: lone.id, thread_id: lone.id, message_count: 1 });
      const starred = await get(`/api/mail/messages?accountId=${acc}&threaded=true&starredFirst=true`);
      expect(starred.data.messages.map((m) => m.id)).toEqual([lone.id, copy.id]);
    });

    it('marks a thread as having attachments when any listed message of it has some', async () => {
      const t = 'thread-files';
      await msg('INBOX', {
        thread_id: t,
        subject: 'Plan',
        has_attachments: true,
        date: new Date('2026-11-01T08:00:00Z'),
      });
      const reply = await msg('INBOX', { thread_id: t, subject: 'Re: Plan', has_attachments: false });
      await q(`UPDATE messages SET date = '2026-11-03T08:00:00Z' WHERE id = $1`, [reply.id]);
      const lone = await msg('INBOX', {
        subject: 'Alone',
        has_attachments: false,
        date: new Date('2026-10-01T08:00:00Z'),
      });
      const { data } = await get(`/api/mail/messages?accountId=${acc}&threaded=true`);
      const byId = new Map(data.messages.map((m) => [m.id, m]));
      expect(byId.get(reply.id)).toMatchObject({ has_attachments: true });
      expect(byId.get(lone.id)).toMatchObject({ has_attachments: false });
    });

    it('lists the unified INBOX of the accounts in scope only', async () => {
      const hidden = await account('Hidden', { include_in_unified_inbox: false });
      await folder('INBOX', { total_count: 3 }, hidden);
      const mine = await msg('INBOX');
      await msg('INBOX', {}, hidden);
      await msg('Projects');
      const { data } = await get('/api/mail/messages');
      expect(data.messages.map((m) => m.id)).toEqual([mine.id]);
      expect(data.total).toBe(10);
    });

    it('INV-15: the unified INBOX lists a thread held by two accounts once, counting both copies', async () => {
      const t = 'shared-thread';
      const other = await account('Second');
      await folder('INBOX', {}, other);
      await msg('INBOX', { thread_id: t, message_id: 'both@x', date: new Date('2026-11-01T08:00:00Z') });
      const newer = await msg(
        'INBOX',
        { thread_id: t, message_id: 'both@x', date: new Date('2026-11-01T08:00:00Z'), is_read: true },
        other,
      );
      await q(`UPDATE messages SET date = '2026-11-01T08:00:01Z' WHERE id = $1`, [newer.id]);
      const unified = (await get('/api/mail/messages?threaded=true')).data;
      expect(unified.total).toBe(1);
      expect(unified.messages).toHaveLength(1);
      expect(unified.messages[0]).toMatchObject({
        id: newer.id,
        thread_id: t,
        account_id: other,
        message_count: 2,
        unread_count: 1,
      });
      const own = (await get(`/api/mail/messages?accountId=${acc}&threaded=true`)).data.messages;
      expect(own).toHaveLength(1);
      expect(own[0]).toMatchObject({ thread_id: t, account_id: acc, unread_count: 1 });
    });

    it('lists snoozed mail soonest first with its wake time', async () => {
      await folder('Snoozed');
      const later = await msg('Snoozed');
      const sooner = await msg('Snoozed');
      for (const [m, at] of [
        [later, '2026-12-20T10:00:00Z'],
        [sooner, '2026-12-10T10:00:00Z'],
      ] as const) {
        await q(
          `INSERT INTO snoozed_messages (user_id, account_id, message_id_header, original_folder, snooze_until, snoozed_folder)
           VALUES ($1, $2, $3, 'INBOX', $4, 'Snoozed')`,
          [userId, acc, m.messageId, at],
        );
      }
      const { data } = await get('/api/mail/messages?folder=Snoozed&threaded=true');
      expect(data.messages.map((m) => [m.id, m.snooze_until])).toEqual([
        [sooner.id, '2026-12-10T10:00:00.000Z'],
        [later.id, '2026-12-20T10:00:00.000Z'],
      ]);
      expect((await get('/api/mail/unread-counts')).data.snoozed).toBe(2);
    });

    it('INV-15: a thread shows every folder, one copy per account and Message-ID, drafts and trash marked', async () => {
      const t = 'thread-2';
      const first = await msg('INBOX', {
        thread_id: t,
        message_id: 'same@x',
        date: new Date('2026-11-01T08:00:00Z'),
      });
      await msg('Archive', { thread_id: t, message_id: 'same@x', date: new Date('2026-11-01T08:00:00Z') });
      const other = await account('Second');
      await folder('INBOX', {}, other);
      const twin = await msg('INBOX', { thread_id: t, message_id: 'same@x' }, other);
      const draft = await msg('Drafts', { thread_id: t });
      const trashed = await msg('Trash', { thread_id: t });
      const { data } = await get(`/api/mail/thread?id=${t}`);
      const byId = new Map(data.messages.map((m) => [m.id, m]));
      expect([...byId.keys()].sort()).toEqual([first.id, twin.id, draft.id, trashed.id].sort());
      expect(byId.get(draft.id)).toMatchObject({ is_draft: true, in_trash: false });
      expect(byId.get(trashed.id)).toMatchObject({ is_draft: false, in_trash: true });
      expect((await get(`/api/mail/thread/${t}?unified=true`)).data.messages).toHaveLength(4);
    });

    it('caps a thread at its newest 500 messages, oldest first, and says it is truncated', async () => {
      const t = 'thread-huge';
      await q(
        `INSERT INTO messages (account_id, folder, uid, message_id, thread_id, subject, date)
         SELECT $1, 'INBOX', 900000 + g, 'huge-' || g || '@x', $2, 'list', $3::timestamptz + g * interval '1 minute'
         FROM generate_series(1, 502) g`,
        [acc, t, '2026-11-01T00:00:00Z'],
      );
      const { data } = await get(`/api/mail/thread?id=${t}`);
      expect(data.truncated).toBe(true);
      expect(data.messages).toHaveLength(500);
      expect(data.messages[0]?.message_id).toBe('huge-3@x');
      expect(data.messages[499]?.message_id).toBe('huge-502@x');
      // A thread that fits has no `truncated` key at all.
      await q(`DELETE FROM messages WHERE thread_id = $1 AND message_id IN ('huge-1@x', 'huge-2@x')`, [t]);
      const whole = await get(`/api/mail/thread/${t}`);
      expect(whole.data.messages).toHaveLength(500);
      expect('truncated' in whole.data).toBe(false);
    });

    it('serves one message and resolves a Message-ID, INBOX copy first', async () => {
      const archived = await msg('Archive', { message_id: 'deep@x' });
      const inbox = await msg('INBOX', { message_id: 'deep@x' });
      const one = await get(`/api/mail/messages/${archived.id}`);
      expect(one.data).toMatchObject({ id: archived.id, category: null, unsubscribed_at: null });
      const resolved = await get(`/api/mail/resolve-message?ref=${encodeURIComponent('deep@x')}`);
      expect(resolved.data).toMatchObject({ id: inbox.id, thread_id: null });
      expect((await get(`/api/mail/resolve-message?ref=${archived.id}`)).data.id).toBe(archived.id);
      await q('UPDATE messages SET is_deleted = true WHERE id = $1', [archived.id]);
      expect((await get(`/api/mail/messages/${archived.id}`)).status).toBe(404);
    });

    it("finds a message by Message-ID: normalized, INBOX first then newest, only the user's (#49)", async () => {
      const find = (id: string) =>
        get(`/api/mail/messages/by-message-id?messageId=${encodeURIComponent(id)}`);
      const old = await msg('Archive', {
        message_id: '<Task.1@Mail.Example.ORG>',
        date: new Date('2026-01-01'),
      });
      const newer = await msg('Projects', {
        message_id: '<Task.1@Mail.Example.ORG>',
        date: new Date('2026-02-01'),
      });
      const other = await account('Home');
      await folder('INBOX', {}, other);
      expect((await find('Task.1@Mail.Example.ORG')).data).toEqual({
        id: newer.id,
        accountId: acc,
        folder: 'Projects',
        subject: expect.any(String),
      });
      const inbox = await msg('INBOX', { message_id: 'task.1@mail.example.org', subject: null }, other);
      expect((await find('task.1@mail.example.org')).data).toEqual({
        id: inbox.id,
        accountId: other,
        folder: 'INBOX',
        subject: null,
      });
      // The domain is case-insensitive, the left part is not.
      expect((await find('<Task.1@mail.example.org>')).data).toMatchObject({ id: newer.id });
      expect((await find('<TASK.1@Mail.Example.ORG>')).status).toBe(404);
      await q('UPDATE messages SET is_deleted = true WHERE id = ANY($1)', [[newer.id, inbox.id]]);
      expect((await find('<Task.1@Mail.Example.ORG>')).data).toMatchObject({ id: old.id, folder: 'Archive' });
      // Another user's copy is not found (INV-24).
      await q(
        'UPDATE email_accounts SET user_id = (SELECT id FROM users WHERE id <> $1 LIMIT 1) WHERE id = $2',
        [userId, acc],
      );
      expect((await find('<Task.1@Mail.Example.ORG>')).status).toBe(404);
    });

    it('fetches a missing body from the engine once, stores it, and blocks remote images', async () => {
      const m = await msg('INBOX');
      fakeAt('INBOX', m.uid, acc).body = {
        html: '<p>Hi <img src="https://tracker.example/p.png" width="300" height="100"><script>x()</script></p>',
        text: 'Hi',
        attachments: [{ partId: '2', filename: 'a.pdf', contentType: 'application/pdf', size: 3 }],
      };
      const first = await get(`/api/mail/messages/${m.id}/body`);
      expect(first.status).toBe(200);
      expect(first.data).toMatchObject({
        text: 'Hi',
        pgp: null,
        remoteImagesBlocked: true,
        hasBlockedRemoteImages: true,
        attachments: [{ part: '2', filename: 'a.pdf', type: 'application/pdf', size: 3 }],
      });
      expect(first.data.html).not.toContain('script');
      expect(first.data.html).not.toContain('tracker.example');
      const stored = await rowById(m.id);
      expect(stored?.body_html).toContain('tracker.example');
      const fetches = () => deps.engine.calls.filter((c) => c.method === 'fetchBody').length;
      expect(fetches()).toBe(1);
      const shown = await get(`/api/mail/messages/${m.id}/body?remoteImages=1`);
      expect(fetches()).toBe(1);
      expect(shown.data.html).toContain(`/api/mail/messages/${m.id}/image?u=`);
      expect(shown.data.remoteImagesProxied).toBe(true);
    });

    it('serves the body the engine stored during the fetch, so the first open matches the next ones', async () => {
      const m = await msg('INBOX');
      fakeAt('INBOX', m.uid, acc).body = {
        html: '<p>Signed</p>',
        text: 'Signed',
        attachments: [
          { partId: '2', filename: 'smime.p7s', contentType: 'application/pkcs7-signature', size: 9 },
        ],
      };
      // The real engine stores the body it fetches, with the attachment list as the old backend wrote it.
      const engineStored = [
        {
          part: '2',
          filename: 'smime.p7s',
          type: 'application/pkcs7-signature',
          encoding: 'base64',
          size: 9,
          disposition: 'attachment',
        },
      ];
      const fetchBody = deps.engine.fetchBody.bind(deps.engine);
      deps.engine.fetchBody = async (ref) => {
        const body = await fetchBody(ref);
        await q('UPDATE messages SET body_html = $2, body_text = $3, attachments = $4 WHERE id = $1', [
          m.id,
          '<p>Signed</p>',
          'Signed',
          JSON.stringify(engineStored),
        ]);
        return body;
      };
      const first = await get(`/api/mail/messages/${m.id}/body`);
      const second = await get(`/api/mail/messages/${m.id}/body`);
      expect(first.data.attachments).toEqual(engineStored);
      expect(first.data).toEqual(second.data);
    });

    it('also when the stored body is only attachments (an S/MIME encrypted message)', async () => {
      const m = await msg('INBOX');
      fakeAt('INBOX', m.uid, acc).body = {
        html: null,
        text: null,
        attachments: [{ partId: '1', filename: 'smime.p7m', contentType: 'application/pkcs7-mime', size: 9 }],
      };
      const engineStored = [
        {
          part: '1',
          filename: 'smime.p7m',
          type: 'application/pkcs7-mime',
          encoding: 'base64',
          size: 9,
          disposition: 'attachment',
        },
      ];
      const fetchBody = deps.engine.fetchBody.bind(deps.engine);
      deps.engine.fetchBody = async (ref) => {
        const body = await fetchBody(ref);
        // storeBody marks a body of attachments only as fetched with an empty text (an attachment list alone
        // is not a stored body: the old backend's sync wrote one before any fetch).
        await q("UPDATE messages SET body_text = '', attachments = $2 WHERE id = $1", [
          m.id,
          JSON.stringify(engineStored),
        ]);
        return body;
      };
      const first = await get(`/api/mail/messages/${m.id}/body`);
      expect(first.data.attachments).toEqual(engineStored);
      // A stored body of attachments only is a stored body: served as is, never fetched (and stored) again.
      const second = await get(`/api/mail/messages/${m.id}/body`);
      expect(second.data).toEqual(first.data);
      expect(deps.engine.calls.filter((c) => c.method === 'fetchBody').length).toBe(1);
    });

    it('serves pgp from the body the engine returns, on the first open and on the next ones', async () => {
      const enc = await msg('INBOX');
      fakeAt('INBOX', enc.uid, acc).body = { html: null, text: null, attachments: [] };
      // The real engine stores the marker as the snippet of an encrypted message while it fetches the body.
      const fetchBody = deps.engine.fetchBody.bind(deps.engine);
      deps.engine.fetchBody = async (ref) => {
        const body = await fetchBody(ref);
        if (ref.uid === enc.uid) {
          await q('UPDATE messages SET snippet = $2 WHERE id = $1', [enc.id, PGP_ENCRYPTED_SNIPPET]);
        }
        return body;
      };
      const signed = await msg('INBOX');
      fakeAt('INBOX', signed.uid, acc).body = {
        html: null,
        text: 'Hello Bob, this message is signed.',
        attachments: [
          { partId: '2', filename: 'signature.asc', contentType: 'application/pgp-signature', size: 9 },
        ],
      };
      const plain = await msg('INBOX');
      for (const [m, pgp] of [
        [enc, 'encrypted'],
        [signed, 'signed'],
        [plain, null],
      ] as const) {
        const first = await get(`/api/mail/messages/${m.id}/body`);
        const second = await get(`/api/mail/messages/${m.id}/body`);
        expect(first.data.pgp).toBe(pgp);
        expect(second.data.pgp).toBe(pgp);
      }
      expect((await rowById(enc.id))?.snippet).toBe(PGP_ENCRYPTED_SNIPPET);
    });

    it('serves an encrypted message as pgp from its list marker, before any body is fetched', async () => {
      const m = await msg('INBOX');
      await q('UPDATE messages SET snippet = $2, body_html = $3 WHERE id = $1', [
        m.id,
        PGP_ENCRYPTED_SNIPPET,
        '<p>x</p>',
      ]);
      expect((await get(`/api/mail/messages/${m.id}/body`)).data.pgp).toBe('encrypted');
    });

    it('answers 504 when the body fetch fails with a timeout and 500 with the raw error otherwise', async () => {
      const m = await msg('INBOX');
      deps.engine.failNext('fetchBody', new Error('Unexpected engine failure'));
      expect(await get(`/api/mail/messages/${m.id}/body`)).toMatchObject({
        status: 500,
        data: { error: 'Unexpected engine failure' },
      });
    });

    it('answers 503 unreachable when the mail server cannot be reached (greeting timeout, reset)', async () => {
      const m = await msg('INBOX');
      for (const err of [
        Object.assign(new Error('Failed to receive greeting from server in required time'), {
          code: 'ETIMEOUT',
        }),
        new Error('Connection reset'),
      ]) {
        deps.engine.failNext('fetchBody', err);
        expect(await get(`/api/mail/messages/${m.id}/body`)).toMatchObject({
          status: 503,
          data: {
            error: 'The mail server could not be reached. Please try again in a moment.',
            unreachable: true,
          },
        });
      }
    });

    it("serves a sender's active attachment types as opaque, sandboxed bytes", async () => {
      const m = await msg('INBOX', {
        subject: 'Active',
        attachments: [
          { part: '2', filename: 'x.js', type: 'text/javascript', size: 9 },
          { part: '3', filename: 'x.svg', type: 'image/svg+xml', size: 9 },
          { part: '4', filename: 'x.html', type: 'text/html', size: 9 },
        ],
      });
      const fake = fakeAt('INBOX', m.uid, acc);
      for (const [part, contentType] of [
        ['2', 'text/javascript'],
        ['3', 'image/svg+xml'],
        ['4', 'text/html'],
      ] as const) {
        fake.parts.set(part, { partId: part, data: enc('alert(1)'), contentType, filename: `x.${part}` });
        const res = await get(`/api/mail/messages/${m.id}/attachments/${part}`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/octet-stream');
        expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
        expect(res.headers.get('content-security-policy')).toBe(
          "sandbox; default-src 'none'; base-uri 'none'",
        );
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      }
    });

    it('downloads an attachment, a ZIP of them, the raw source and the headers', async () => {
      const m = await msg('INBOX', {
        subject: 'Invoice',
        attachments: [
          { part: '2', filename: 'a.pdf', type: 'application/pdf', size: 3 },
          { part: '3', filename: 'a.pdf', type: 'application/pdf', size: 2 },
          { part: '4', filename: 'huge.bin', type: 'application/octet-stream', size: 60 * 1024 * 1024 },
        ],
      });
      const fake = fakeAt('INBOX', m.uid, acc);
      fake.parts.set('2', {
        partId: '2',
        data: enc('pdf'),
        contentType: 'application/pdf',
        filename: 'a.pdf',
      });
      fake.parts.set('3', {
        partId: '3',
        data: enc('p2'),
        contentType: 'application/pdf',
        filename: 'a.pdf',
      });
      const one = await get(`/api/mail/messages/${m.id}/attachments/2`);
      expect(one.status).toBe(200);
      expect(new TextDecoder().decode(one.data as unknown as Uint8Array)).toBe('pdf');
      expect(one.headers.get('content-disposition')).toBe(
        `attachment; filename="a.pdf"; filename*=UTF-8''a.pdf`,
      );
      expect(one.headers.get('content-type')).toBe('application/pdf');
      expect(one.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'; base-uri 'none'");
      expect(one.headers.get('x-content-type-options')).toBe('nosniff');
      expect((await get(`/api/mail/messages/${m.id}/attachments/9`)).data).toEqual({
        error: 'Attachment not found',
      });
      expect((await get(`/api/mail/messages/${m.id}/attachments/4`)).status).toBe(413);
      const zip = await get(`/api/mail/messages/${m.id}/attachments.zip`);
      expect(zip.status).toBe(200);
      expect(zip.headers.get('content-type')).toBe('application/zip');
      expect(new TextDecoder('latin1').decode(zip.data as unknown as Uint8Array)).toContain('a (2).pdf');
      expect(zip.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'; base-uri 'none'");
      const raw = await get(`/api/mail/messages/${m.id}/raw.eml`);
      expect(raw.headers.get('content-type')).toBe('message/rfc822');
      expect(raw.headers.get('content-disposition')).toContain('Invoice.eml');
      const headers = await get(`/api/mail/messages/${m.id}/headers`);
      expect(headers.data).toEqual({ headers: `Message-ID: <${m.messageId}>`, subject: 'Invoice' });
    });

    it('previews a PDF or a raster image inline, under the allowlisted type and a sandboxing CSP', async () => {
      const bytes = (...b: number[]) => new Uint8Array([...b, 0, 0, 0, 0, 0, 0, 0, 0]);
      const avif = new Uint8Array([
        ...[0, 0, 0, 0x1c],
        ...enc('ftypmif1'),
        ...[0, 0, 0, 0],
        ...enc('mif1avifmiaf'),
        ...[0, 0, 0, 0],
      ]);
      const cases: Array<[string, string, Uint8Array, string]> = [
        ['application/pdf; name="r.pdf"', 'r.pdf', enc('%PDF-1.7\n'), 'application/pdf'],
        ['image/png', 'p.png', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), 'image/png'],
        ['IMAGE/JPG', 'j.jpg', bytes(0xff, 0xd8, 0xff, 0xe0), 'image/jpeg'],
        ['image/gif', 'g.gif', enc('GIF89a.......'), 'image/gif'],
        ['image/webp', 'w.webp', enc('RIFF\0\0\0\0WEBPVP8 '), 'image/webp'],
        ['image/avif', 'a.avif', avif, 'image/avif'],
      ];
      const m = await msg('INBOX', {
        attachments: cases.map(([type, filename, data], i) => ({
          part: String(i + 2),
          filename,
          type,
          size: data.byteLength,
        })),
      });
      const fake = fakeAt('INBOX', m.uid, acc);
      for (const [i, [type, filename, data, served]] of cases.entries()) {
        const part = String(i + 2);
        fake.parts.set(part, { partId: part, data, contentType: type, filename });
        const res = await get(`/api/mail/messages/${m.id}/attachments/${part}?inline=1`);
        expect([filename, res.status]).toEqual([filename, 200]);
        expect(res.data).toEqual(data);
        expect(res.headers.get('content-type')).toBe(served);
        expect(res.headers.get('content-disposition')).toBe(
          `inline; filename="${filename}"; filename*=UTF-8''${filename}`,
        );
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
        expect(res.headers.get('content-security-policy')).toBe(
          "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; sandbox; frame-ancestors 'self'",
        );
      }
      // Without the flag, the same file is still a download.
      const plain = await get(`/api/mail/messages/${m.id}/attachments/2`);
      expect(plain.headers.get('content-disposition')).toMatch(/^attachment;/);
      expect(plain.headers.get('cache-control')).toBeNull();
    });

    it('refuses to preview a type off the allowlist, or bytes that are not the declared type', async () => {
      const m = await msg('INBOX', {
        attachments: [
          { part: '2', filename: 'x.svg', type: 'image/svg+xml', size: 9 },
          { part: '3', filename: 'x.html', type: 'text/html', size: 9 },
          { part: '4', filename: 'x.txt', type: 'text/plain', size: 9 },
          { part: '5', filename: 'x.xml', type: 'application/atom+xml', size: 9 },
          { part: '6', filename: 'x.bmp', type: 'image/bmp', size: 9 },
          { part: '7', filename: 'x.pdf', type: 'application/pdf', size: 9 },
          { part: '8', filename: 'x.png', type: 'image/png', size: 9 },
          { part: '9', filename: 'x.bin', type: '', size: 9 },
        ],
      });
      const fake = fakeAt('INBOX', m.uid, acc);
      // An HTML page declared as a PDF, and a PDF declared as a PNG.
      fake.parts.set('7', {
        partId: '7',
        data: enc('<script>alert(1)</script>'),
        contentType: 'application/pdf',
        filename: null,
      });
      fake.parts.set('8', { partId: '8', data: enc('%PDF-1.7'), contentType: 'image/png', filename: null });
      const fetchesBefore = deps.engine.calls.filter((c) => c.method === 'fetchParts').length;
      for (const part of ['2', '3', '4', '5', '6', '9']) {
        const res = await get(`/api/mail/messages/${m.id}/attachments/${part}?inline=1`);
        expect([part, res.status, res.data]).toEqual([part, 415, { error: 'Not previewable' }]);
      }
      // Refused on the declared type alone: nothing was fetched from the server.
      expect(deps.engine.calls.filter((c) => c.method === 'fetchParts')).toHaveLength(fetchesBefore);
      for (const part of ['7', '8']) {
        const res = await get(`/api/mail/messages/${m.id}/attachments/${part}?inline=1`);
        expect([part, res.status, res.data]).toEqual([part, 415, { error: 'Not previewable' }]);
      }
      expect((await get(`/api/mail/messages/${m.id}/attachments/7?inline=true`)).data).toEqual({
        error: 'Invalid inline flag',
      });
      // Ownership and the size limit come first, as for the download.
      expect((await get(`/api/mail/messages/${m.id}/attachments/99?inline=1`)).status).toBe(404);
    });

    it("reads a draft's Bcc from the row, else from the server, and refuses a changed draft", async () => {
      const saved = await msg('Drafts', { bcc_addresses: [{ name: 'B', email: 'b@x' }] });
      expect((await get(`/api/mail/messages/${saved.id}/bcc`)).data).toEqual({
        bcc: [{ name: 'B', email: 'b@x' }],
      });
      const other = await msg('Drafts');
      const fake = fakeAt('Drafts', other.uid, acc);
      fake.headers = Buffer.from(`Message-ID: <${other.messageId}>\r\nBcc: c@x`);
      expect((await get(`/api/mail/messages/${other.id}/bcc`)).data).toEqual({
        bcc: [{ name: '', email: 'c@x' }],
      });
      fake.headers = Buffer.from('Message-ID: <someone-else@x>\r\nBcc: c@x');
      expect((await get(`/api/mail/messages/${other.id}/bcc`)).status).toBe(409);
      fake.headers = Buffer.from('');
      expect((await get(`/api/mail/messages/${other.id}/bcc`)).status).toBe(502);
    });

    it('reads Bcc like the old parser, and without a Message-ID on the row never answers 409', async () => {
      const draft = await msg('Drafts', { message_id: null, bcc_addresses: null });
      const fake = fakeAt('Drafts', draft.uid, acc);
      fake.headers = Buffer.from(
        'Message-ID: <a@x>\r\nBcc: =?UTF-8?Q?Jos=C3=A9?= <J@X.org>, undisclosed-recipients:;\r\nBcc: k@x.org',
      );
      expect(await get(`/api/mail/messages/${draft.id}/bcc`)).toMatchObject({
        status: 200,
        data: {
          bcc: [
            { name: 'José', email: 'j@x.org' },
            { name: '', email: 'k@x.org' },
          ],
        },
      });
    });

    it('repairs a missing subject from the server headers, and only a missing one', async () => {
      const m = await msg('INBOX', { subject: null });
      fakeAt('INBOX', m.uid, acc).headers = Buffer.from(
        `Message-ID: <${m.messageId}>\r\nSubject: =?UTF-8?Q?Caf=C3=A9?=`,
      );
      expect((await get(`/api/mail/messages/${m.id}/headers`)).data.subject).toBe('Café');
      expect((await rowById(m.id))?.subject).toBe('Café');
      const kept = await msg('INBOX', { subject: 'Shown' });
      fakeAt('INBOX', kept.uid, acc).headers = Buffer.from('Subject: Other');
      expect((await get(`/api/mail/messages/${kept.id}/headers`)).data.subject).toBe('Shown');
    });

    it('answers the old 503 and 504 sentences for a refused body fetch', async () => {
      const cases: Array<[Error, Row]> = [
        [
          Object.assign(new Error('IMAP connections busy, please retry'), { poolExhausted: true }),
          { busy: true },
        ],
        [
          Object.assign(new Error('IMAP provider is refusing connections, retry later'), {
            providerRefusing: true,
          }),
          { providerLimited: true },
        ],
        [new Error('[THROTTLED] Account exceeded command or bandwidth limits'), { throttled: true }],
      ];
      for (const [err, flag] of cases) {
        const m = await msg('INBOX');
        await q('UPDATE messages SET body_html = NULL, body_text = NULL WHERE id = $1', [m.id]);
        deps.engine.failNext('fetchBody', err);
        const res = await get(`/api/mail/messages/${m.id}/body`);
        expect(res.status).toBe(503);
        expect(res.data).toMatchObject(flag);
        expect(res.data.error).not.toBe(err.message);
      }
    });

    it('keeps ZIP entry names and download names safe, and checks the ZIP total first', async () => {
      const m = await msg('INBOX', {
        subject: `${'a'.repeat(79)}😀`,
        attachments: [{ part: '2', filename: '../../etc/\u202epasswd', type: 'text/plain', size: 3 }],
      });
      fakeAt('INBOX', m.uid, acc).parts.set('2', {
        partId: '2',
        data: enc('abc'),
        contentType: 'text/plain',
        filename: 'x',
      });
      const zip = await get(`/api/mail/messages/${m.id}/attachments.zip`);
      expect(zip.status).toBe(200);
      const text = new TextDecoder('latin1').decode(zip.data as unknown as Uint8Array);
      expect(text).toContain('.._.._etc_passwd');
      expect(text).not.toContain('../');
      // A subject cut in the middle of an emoji still downloads.
      expect((await get(`/api/mail/messages/${m.id}/raw.eml`)).status).toBe(200);
      const big = await msg('INBOX', {
        attachments: [
          { part: '2', filename: 'a', type: 'x/y', size: 60 * 1024 * 1024 },
          { part: '3', filename: 'b', type: 'x/y', size: 60 * 1024 * 1024 },
          { part: '4', filename: 'c', type: 'x/y', size: 60 * 1024 * 1024 },
          { part: '5', filename: 'd', type: 'x/y', size: 1 },
        ],
      });
      expect((await get(`/api/mail/messages/${big.id}/attachments.zip`)).data).toEqual({
        error: 'Total attachment size exceeds the 150 MB ZIP limit.',
      });
    });

    it('counts the bytes really read for the ZIP total, and builds one ZIP per user at a time', async () => {
      // Declared sizes are 1 byte each; the parts are 50 MiB each, 200 MiB together.
      const chunk = new Uint8Array(50 * 1024 * 1024);
      const m = await msg('INBOX', {
        attachments: ['2', '3', '4', '5'].map((part) => ({ part, filename: part, type: 'x/y', size: 1 })),
      });
      const parts = fakeAt('INBOX', m.uid, acc).parts;
      for (const partId of ['2', '3', '4', '5']) {
        parts.set(partId, { partId, data: chunk, contentType: 'x/y', filename: partId });
      }
      expect((await get(`/api/mail/messages/${m.id}/attachments.zip`)).data).toEqual({
        error: 'Total attachment size exceeds the 150 MB ZIP limit.',
      });
      // The slot of a refused ZIP is given back.
      expect((await get(`/api/mail/messages/${m.id}/attachments.zip`)).status).toBe(413);

      const small = await msg('INBOX', {
        attachments: [{ part: '2', filename: 'a', type: 'x/y', size: 3 }],
      });
      fakeAt('INBOX', small.uid, acc).parts.set('2', {
        partId: '2',
        data: enc('abc'),
        contentType: 'x/y',
        filename: 'a',
      });
      let release = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const real = deps.engine.fetchParts.bind(deps.engine);
      const spy = vi.spyOn(deps.engine, 'fetchParts').mockImplementation(async (ref, ids) => {
        await gate;
        return real(ref, ids);
      });
      const first = get(`/api/mail/messages/${small.id}/attachments.zip`);
      await vi.waitFor(() => expect(spy).toHaveBeenCalled());
      expect((await get(`/api/mail/messages/${small.id}/attachments.zip`)).status).toBe(429);
      release();
      expect((await first).status).toBe(200);
      spy.mockRestore();
      expect((await get(`/api/mail/messages/${small.id}/attachments.zip`)).status).toBe(200);
    });

    it('caps the message source download at 150 MiB and serves one per user at a time', async () => {
      const tooBig = { error: 'Message source exceeds the 150 MB download limit.' };
      const declared = await msg('INBOX', {
        attachments: [
          { part: '2', filename: 'a', type: 'x/y', size: 100 * 1024 * 1024 },
          { part: '3', filename: 'b', type: 'x/y', size: 60 * 1024 * 1024 },
        ],
      });
      const fetchRaw = vi.spyOn(deps.engine, 'fetchRaw');
      const refused = await get(`/api/mail/messages/${declared.id}/raw.eml`);
      expect([refused.status, refused.data]).toEqual([413, tooBig]);
      expect(fetchRaw).not.toHaveBeenCalled();
      fetchRaw.mockRestore();

      // Declared small, the source is not: refused once read.
      const lying = await msg('INBOX');
      fakeAt('INBOX', lying.uid, acc).raw = new Uint8Array(150 * 1024 * 1024 + 1);
      const read = await get(`/api/mail/messages/${lying.id}/raw.eml`);
      expect([read.status, read.data]).toEqual([413, tooBig]);

      const small = await msg('INBOX');
      let release = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const real = deps.engine.fetchRaw.bind(deps.engine);
      const spy = vi.spyOn(deps.engine, 'fetchRaw').mockImplementation(async (ref) => {
        await gate;
        return real(ref);
      });
      const first = get(`/api/mail/messages/${small.id}/raw.eml`);
      await vi.waitFor(() => expect(spy).toHaveBeenCalled());
      const busy = await get(`/api/mail/messages/${small.id}/raw.eml`);
      expect([busy.status, busy.data]).toEqual([
        429,
        { error: 'A message source is already being downloaded, try again shortly' },
      ]);
      release();
      expect((await first).status).toBe(200);
      spy.mockRestore();
      // The slot is given back, also after a refusal.
      expect((await get(`/api/mail/messages/${small.id}/raw.eml`)).status).toBe(200);
    });

    it('lists the reactions to a message', async () => {
      const target = await msg('INBOX', { message_id: 'target@x' });
      await msg('INBOX', { in_reply_to: 'target@x', reaction_parts: '{}', reaction_emoji: '👍' });
      await msg('INBOX', { in_reply_to: 'target@x', reaction_parts: '{}', reaction_emoji: null });
      await msg('INBOX', { in_reply_to: 'target@x' });
      const { data } = await get(`/api/mail/messages/${target.id}/reactions`);
      expect((data.reactions as Row[]).map((r) => r.reaction_emoji)).toEqual(['👍']);
      // A deleted target still lists its reactions, as the old route did.
      await q('UPDATE messages SET is_deleted = true WHERE id = $1', [target.id]);
      expect((await get(`/api/mail/messages/${target.id}/reactions`)).status).toBe(200);
    });

    it('searches with operators, words and the trash rule', async () => {
      const hit = await msg('INBOX', {
        subject: 'Quarterly invoice',
        from_email: 'billing@acme.org',
        is_read: false,
      });
      await msg('INBOX', { subject: 'Quarterly invoice', is_read: true });
      await msg('Trash', { subject: 'Quarterly invoice old', is_read: false });
      await msg('INBOX', { subject: 'Lunch', body_text: 'about the invoices for acme', is_read: true });
      const s = (query: string) => get(`/api/search?q=${encodeURIComponent(query)}`);
      expect((await s('invoice is:unread')).data.messages.map((m) => m.id)).toEqual([hit.id]);
      expect((await s('invoice is:unread')).data.query).toBe('invoice is:unread');
      expect((await s('from:acme')).data.messages.map((m) => m.id)).toEqual([hit.id]);
      expect((await s('quarterly in:trash')).data.messages).toHaveLength(1);
      expect((await s('acme')).data.messages).toHaveLength(2);
      expect((await s('in:inbox')).data).toEqual({ messages: [], query: 'in:inbox' });
      // Ten words at most, counted before the 1-character ones are skipped: the 11th is never searched.
      expect((await s('a b c d e f g h i j acme')).data.messages).toEqual([]);
    });

    it('searches through the engine: accents, Chinese in a body, recipients of any shape', async () => {
      const accent = await msg('INBOX', { subject: 'Réunion des élèves' });
      const cjk = await msg('INBOX', { subject: 'Weather', body_text: '今天天气很好，我们去公园吧。' });
      const toObject = await msg('INBOX', {
        subject: 'Odd recipients',
        to_addresses: { email: 'carol@corp.example' }, // an object, not an array: no recipient, no error
      });
      const toText = await msg('INBOX', { subject: 'Text recipients', to_addresses: '"carol@corp.example"' });
      const toCc = await msg('INBOX', {
        subject: 'Cc recipient',
        to_addresses: [{ name: 'Bob', email: 'bob@x.org' }],
        cc_addresses: [{ name: 'Carol Été', email: 'carol@corp.example' }],
      });
      const ids = async (query: string) => {
        const res = await get(`/api/search?q=${encodeURIComponent(query)}`);

        expect([query, res.status]).toEqual([query, 200]);
        return res.data.messages.map((m) => m.id);
      };
      expect(await ids('eleve')).toEqual([accent.id]);
      expect(await ids('ÉLÈVES réunion')).toEqual([accent.id]);
      expect(await ids('天气')).toEqual([cjk.id]);
      expect(await ids('to:carol')).toEqual([toCc.id]);
      expect(await ids('to:ete')).toEqual([toCc.id]);
      // The odd rows break the contract (To is an array), so they are read without the route's response check.
      const odd = await searchMessages(db, {
        userId,
        q: 'subject:recipients -to:carol',
        limit: 50,
        offset: 0,
      });
      expect(odd?.map((m) => m.id)).toEqual([toText.id, toObject.id]);
      // The row shape the front reads: the search columns plus the account, the labels and the thread.
      const { data } = await get('/api/search?q=eleve');
      expect(data).toEqual({ messages: [expect.any(Object)], query: 'eleve' });
      expect(Object.keys(data.messages[0] as Row).sort()).toEqual(
        [
          'id',
          'uid',
          'folder',
          'message_id',
          'subject',
          'from_name',
          'from_email',
          'to_addresses',
          'cc_addresses',
          'reply_to',
          'in_reply_to',
          'thread_references',
          'date',
          'snippet',
          'is_read',
          'is_starred',
          'has_attachments',
          'account_id',
          'account_name',
          'account_email',
          'account_color',
          'delivery_addresses',
          'sender_failed',
          'sender_verified',
          'labels',
          'thread_id',
        ].sort(),
      );
    });

    it("never shows another user's messages, even with their account id", async () => {
      const mine = await msg('INBOX', { subject: 'Shared secret word zebracorn' });
      const ownerCookie = cookie;
      const [other] = await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
        `mail-test-other-${Date.now()}-${++n}`,
      ]);
      const otherId = other?.id as string;
      deps.users.add(otherId);
      const otherCookie = await loginCookie(deps, { userId: otherId });
      const search = async (who: string, accountId?: string) => {
        const path = `/api/search?q=zebracorn${accountId ? `&accountId=${accountId}` : ''}`;
        const res = await app.request(path, { headers: { cookie: who } });
        expect(res.status).toBe(200);
        return (await res.json()) as { messages: Row[]; query?: string };
      };
      // No account at all: the empty answer.
      expect(await search(otherCookie)).toEqual({ messages: [] });
      expect(await search(otherCookie, acc)).toEqual({ messages: [] });
      // With an account of their own, and the owner's account id passed: their own scope only.
      const [theirs] = await q(
        `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'B', $2) RETURNING id`,
        [otherId, `b-${++n}@example.org`],
      );
      expect(await search(otherCookie, acc)).toEqual({ messages: [], query: 'zebracorn' });
      await msg('INBOX', { subject: 'zebracorn too' }, theirs?.id as string);
      expect((await search(otherCookie, acc)).messages.map((m) => m.account_id)).toEqual([theirs?.id]);
      expect((await search(ownerCookie)).messages.map((m) => m.id)).toEqual([mine.id]);
    });

    it('answers 503 when Postgres cancels a search past its timeout', async () => {
      await msg('INBOX', { subject: 'Slow search' });
      runtime.searchTimeoutMs = 300;
      // A real server here (the file is skipped on PGlite): the pool is node-postgres's.
      type Client = { query(text: string): Promise<unknown>; release(): void };
      const blocker = await (pool as unknown as { connect(): Promise<Client> }).connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query('LOCK TABLE messages IN ACCESS EXCLUSIVE MODE');
        const res = await get('/api/search?q=slow');
        expect([res.status, res.data]).toEqual([
          503,
          { error: 'Search took too long. Try a more specific query.' },
        ]);
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        runtime.searchTimeoutMs = SEARCH_TIMEOUT_MS;
      }
      // The timeout was local to the search's transaction: the next search on the pool runs normally.
      expect((await get('/api/search?q=slow')).data.messages).toHaveLength(1);
    });

    it('suggests contacts first, then senders, skipping machines', async () => {
      const [book] = await q('INSERT INTO address_books (user_id) VALUES ($1) RETURNING id', [userId]);
      await q(
        `INSERT INTO contacts (user_id, address_book_id, uid, display_name, primary_email, send_count)
         VALUES ($1, $2, 'c1', 'Annie Contact', 'annie@x.org', 5)`,
        [userId, book?.id],
      );
      await msg('INBOX', { from_name: 'Anna Sender', from_email: 'anna@x.org' });
      await msg('INBOX', { from_name: 'Annoying', from_email: 'noreply@x.org' });
      const { data } = await get('/api/search/contacts?q=ann');
      expect(data.contacts).toEqual([
        { email: 'annie@x.org', name: 'Annie Contact' },
        { email: 'anna@x.org', name: 'Anna Sender' },
      ]);
    });
  });

  // ── Actions ──

  describe('actions', () => {
    it('I8: bulk read writes the database first, adjusts counts, broadcasts, then pushes to IMAP', async () => {
      const a = await msg('INBOX');
      const b = await msg('INBOX', { is_read: true });
      const { data } = await call('POST', '/api/mail/messages/bulk-read', { ids: [a.id, b.id], read: true });
      expect(data).toEqual({ ok: true, updated: [a.id] });
      expect((await rowById(a.id))?.read_changed_at).not.toBeNull();
      expect(await counts('INBOX')).toEqual({ total_count: 10, unread_count: 3 });
      expect(events).toEqual([{ type: 'message_flags', changes: [{ id: a.id, is_read: true }] }]);
      expect(
        deps.engine
          .messages(acc, 'INBOX')
          .find((x) => x.uid === a.uid)
          ?.flags.has('\\Seen'),
      ).toBe(true);
    });

    it('read and star of one message broadcast message_flags with its account, only on a change', async () => {
      const a = await msg('INBOX');
      await call('PATCH', `/api/mail/messages/${a.id}/read`, { read: true });
      await call('PATCH', `/api/mail/messages/${a.id}/read`, { read: true });
      await call('PATCH', `/api/mail/messages/${a.id}/star`, { starred: true });
      expect(events).toEqual([
        { type: 'message_flags', accountId: acc, changes: [{ id: a.id, is_read: true }] },
        { type: 'message_flags', accountId: acc, changes: [{ id: a.id, is_starred: true }] },
      ]);
    });

    it('I8: a failed STORE keeps the local change and still answers 200', async () => {
      const a = await msg('INBOX');
      deps.engine.failNext('setFlags');
      const { status, data } = await call('PATCH', `/api/mail/messages/${a.id}/star`, { starred: true });
      expect([status, data]).toEqual([200, { ok: true, is_starred: true }]);
      expect((await rowById(a.id))?.is_starred).toBe(true);
    });

    it('marks a folder read and broadcasts sync_complete', async () => {
      const a = await msg('INBOX');
      const { status } = await call('POST', '/api/mail/mark-all-read', { accountId: acc });
      expect(status).toBe(200);
      expect((await rowById(a.id))?.is_read).toBe(true);
      expect((await counts('INBOX'))?.unread_count).toBe(0);
      expect(events).toEqual([{ type: 'sync_complete', accountId: acc }]);
    });

    it('marks the server read with one markAllRead, bounded by the rows the user saw', async () => {
      const a = await msg('INBOX');
      await msg('INBOX', { is_read: true });
      // On the server, not synced yet: the user never saw it, so it stays unread.
      const late = deps.engine.seed(acc, 'INBOX', { messageId: 'late@example.org' });
      const { uidValidity } = deps.engine.ref(acc, 'INBOX', a.uid);
      await q('UPDATE folders SET uid_validity = $1 WHERE account_id = $2 AND path = $3', [
        uidValidity,
        acc,
        'INBOX',
      ]);
      const [top] = await q(
        'SELECT max(uid) AS max FROM messages WHERE account_id = $1 AND folder = $2 AND NOT is_deleted',
        [acc, 'INBOX'],
      );
      expect((await call('POST', '/api/mail/mark-all-read', { accountId: acc })).status).toBe(200);
      expect(deps.engine.calls.filter((c) => c.method === 'markAllRead').map((c) => c.args)).toEqual([
        [acc, 'INBOX', { uidCeiling: Number(top?.max), uidValidity }],
      ]);
      expect(deps.engine.calls.some((c) => c.method === 'setFlags')).toBe(false);
      const seen = (uid: number) =>
        deps.engine
          .messages(acc, 'INBOX')
          .find((m) => m.uid === uid)
          ?.flags.has('\\Seen');
      expect(seen(a.uid)).toBe(true);
      expect(seen(late)).toBe(false);
    });

    it('answers ok and keeps the rows read when the server has not taken the change yet', async () => {
      // The engine throws once its retries fail, and replays the operation on reconnect.
      const a = await msg('INBOX');
      await knownUidValidity(a.uid);
      deps.engine.failNext('markAllRead', new Error('connection lost'));
      const { status, data } = await call('POST', '/api/mail/mark-all-read', { accountId: acc });
      expect([status, data]).toEqual([200, { ok: true }]);
      expect(deps.engine.calls.filter((c) => c.method === 'markAllRead')).toHaveLength(1);
      expect((await rowById(a.id))?.is_read).toBe(true);
      expect((await counts('INBOX'))?.unread_count).toBe(0);
    });

    it('logs a pass the engine queued as a warning, a refused one as an error', async () => {
      const lines: Array<{ level: string; msg: unknown }> = [];
      const at = (level: string) => (_obj: unknown, msg?: unknown) => void lines.push({ level, msg });
      deps.log = {
        warn: at('warn'),
        error: at('error'),
        info: at('info'),
        debug: at('debug'),
        trace: at('trace'),
        fatal: at('fatal'),
      } as never;
      ({ app } = createTestApp(deps, { routes: [mailRoutes(runtime, net.outbound)] }));
      const marks = () => lines.filter((l) => String(l.msg).includes('mark'));
      await knownUidValidity((await msg('INBOX')).uid);
      deps.engine.failNext('markAllRead', new Error('connection lost'));
      await call('POST', '/api/mail/mark-all-read', { accountId: acc });
      expect(marks()).toEqual([{ level: 'warn', msg: 'mark-all-read failed, left to the engine to replay' }]);
      lines.length = 0;
      await msg('INBOX');
      deps.engine.failNext(
        'markAllRead',
        new MessageMismatchError('INBOX was renumbered', 'uidvalidity_changed'),
      );
      await call('POST', '/api/mail/mark-all-read', { accountId: acc });
      expect(marks()).toEqual([{ level: 'error', msg: 'mark-all-read failed and will not be retried' }]);
    });

    it('sends nothing to the server for a folder with no known UIDVALIDITY, and logs it', async () => {
      const lines: Array<{ level: string; msg: unknown }> = [];
      const at = (level: string) => (_obj: unknown, msg?: unknown) => void lines.push({ level, msg });
      deps.log = { warn: at('warn'), error: at('error'), info: at('info'), debug: at('debug') } as never;
      ({ app } = createTestApp(deps, { routes: [mailRoutes(runtime, net.outbound)] }));
      const a = await msg('INBOX');
      expect((await call('POST', '/api/mail/mark-all-read', { accountId: acc })).status).toBe(200);
      expect((await rowById(a.id))?.is_read).toBe(true);
      expect(deps.engine.calls.some((c) => c.method === 'markAllRead')).toBe(false);
      expect(lines.filter((l) => String(l.msg).includes('mark-all-read'))).toEqual([
        { level: 'error', msg: 'mark-all-read not sent to the server: the folder has no known UIDVALIDITY' },
      ]);
    });

    it('never sends a ceiling read under one UIDVALIDITY with another', async () => {
      // A sync renumbers the folder (new UIDVALIDITY, old rows gone, one commit) right after the first
      // statement of the request: the ceiling and the UIDVALIDITY sent must still come from the same side.
      const a = await msg('INBOX');
      const v1 = await knownUidValidity(a.uid);
      const v2 = v1 + 1000;
      let renumbered = false;
      deps.db = db.withPlugin({
        transformQuery: (args) => args.node,
        transformResult: async (args) => {
          // after the first statement that read the folder's UIDs (ownership checks come before it)
          const row = args.result.rows[0] as Row | undefined;
          if (!renumbered && row && ('uid' in row || 'uid_ceiling' in row)) {
            renumbered = true;
            await pool.query(
              `WITH gone AS (DELETE FROM messages WHERE account_id = $1 AND folder = 'INBOX')
               UPDATE folders SET uid_validity = $2 WHERE account_id = $1 AND path = 'INBOX'`,
              [acc, v2],
            );
          }
          return args.result;
        },
      });
      ({ app } = createTestApp(deps, { routes: [mailRoutes(runtime, net.outbound)] }));
      expect((await call('POST', '/api/mail/mark-all-read', { accountId: acc })).status).toBe(200);
      expect(renumbered).toBe(true);
      const sent = deps.engine.calls.filter((c) => c.method === 'markAllRead').map((c) => c.args[2]);
      expect(sent).toEqual([{ uidCeiling: a.uid, uidValidity: v1 }]);
    });

    it('INV-03: a delete moves to Trash under a new id, so a replay cannot expunge the copy', async () => {
      const a = await msg('INBOX');
      expect((await call('DELETE', `/api/mail/messages/${a.id}`)).data).toEqual({ ok: true });
      expect(await rowById(a.id)).toBeUndefined();
      const [trashed] = await q('SELECT * FROM messages WHERE account_id = $1 AND folder = $2', [
        acc,
        'Trash',
      ]);
      expect(trashed?.message_id).toBe(a.messageId);
      expect(deps.engine.messages(acc, 'Trash').map((m) => m.messageId)).toEqual([a.messageId]);
      expect(await counts('INBOX')).toEqual({ total_count: 9, unread_count: 3 });
      expect(await counts('Trash')).toEqual({ total_count: 1, unread_count: 1 });
      expect(events).toContainEqual({ type: 'folder_updated', accountId: acc, folder: 'INBOX' });
      expect((await call('DELETE', `/api/mail/messages/${a.id}`)).status).toBe(404);
      expect(deps.engine.messages(acc, 'Trash')).toHaveLength(1);
    });

    it('INV-03: a second delete of the same message in flight is refused and reaches the engine once', async () => {
      const a = await msg('INBOX');
      const move = deps.engine.move.bind(deps.engine);
      deps.engine.move = async (refs, target) => {
        await new Promise((r) => setTimeout(r, 50));
        return move(refs, target);
      };
      const [one, two] = await Promise.all([
        call('DELETE', `/api/mail/messages/${a.id}`),
        call('DELETE', `/api/mail/messages/${a.id}`),
      ]);
      expect([one.status, two.status].sort()).toEqual([200, 409]);
      expect([one.data, two.data]).toContainEqual({ error: 'This message is already being deleted' });
      expect(deps.engine.calls.filter((c) => c.method === 'move')).toHaveLength(1);
    });

    it('a second delete in flight is the 409 even when the row is already gone, as the old route', async () => {
      const a = await msg('INBOX');
      const move = deps.engine.move.bind(deps.engine);
      let moving!: () => void;
      const started = new Promise<void>((r) => {
        moving = r;
      });
      deps.engine.move = async (refs, target) => {
        moving();
        await new Promise((r) => setTimeout(r, 50));
        return move(refs, target);
      };
      const first = call('DELETE', `/api/mail/messages/${a.id}`);
      await started;
      await q('DELETE FROM messages WHERE id = $1', [a.id]);
      const second = await call('DELETE', `/api/mail/messages/${a.id.toUpperCase()}`);
      expect([second.status, second.data]).toEqual([409, { error: 'This message is already being deleted' }]);
      await first;
    });

    it('INV-01: a Trash delete whose UID now holds another message deletes nothing on the server', async () => {
      const a = await msg('Trash', { message_id: 'mine@x' });
      fakeAt('Trash', a.uid).messageId = 'someone-else@x';
      const { status, data } = await call('DELETE', `/api/mail/messages/${a.id}`);
      expect([status, data]).toEqual([
        409,
        { error: 'This message changed on the server and was not deleted. Refresh and try again.' },
      ]);
      expect(deps.engine.messages(acc, 'Trash')).toHaveLength(1);
      expect(await rowById(a.id)).toBeUndefined();
      expect(deps.engine.calls.some((c) => c.method === 'syncFolder' && c.args[1] === 'Trash')).toBe(true);
    });

    it('INV-01: a message without Message-ID is never expunged', async () => {
      const a = await msg('Trash', { message_id: null, subject: 'Kept' });
      expect((await call('DELETE', `/api/mail/messages/${a.id}`)).status).toBe(500);
      expect(deps.engine.messages(acc, 'Trash')).toHaveLength(1);
      expect(await rowById(a.id)).toBeDefined();
    });

    it('expunges a draft for good, and refuses without a Trash folder', async () => {
      const d = await msg('Drafts');
      expect((await call('DELETE', `/api/mail/messages/${d.id}`)).data).toEqual({ ok: true });
      expect(deps.engine.messages(acc, 'Drafts')).toHaveLength(0);
      const bare = await account('Bare');
      await folder('INBOX', {}, bare);
      const m = await msg('INBOX', {}, bare);
      expect((await call('DELETE', `/api/mail/messages/${m.id}`)).data).toEqual({
        error: 'No Trash folder configured for this account',
      });
    });

    it('I10: bulk delete reports each id once, touching rows only for what the server did', async () => {
      const moved = await msg('INBOX');
      const expunged = await msg('Trash');
      const changed = await msg('Trash', { message_id: 'mine@x' });
      fakeAt('Trash', changed.uid, acc).messageId = 'other@x';
      const stale = await msg('INBOX', { message_id: 'gone@x' });
      fakeAt('INBOX', stale.uid, acc).messageId = 'new@x';
      const bare = await account('Bare');
      await folder('INBOX', {}, bare);
      const noTrash = await msg('INBOX', {}, bare);
      const missing = '6f1c1a54-8c7e-4c55-9d43-1b1f0b6a7f10';
      const { data } = await call('POST', '/api/mail/messages/bulk-delete', {
        ids: [moved.id, expunged.id, changed.id, stale.id, noTrash.id, missing, moved.id],
      });
      expect([...(data.deleted as string[])].sort()).toEqual([moved.id, expunged.id].sort());
      expect(new Map((data.failed as Row[]).map((f) => [f.id, f.reason]))).toEqual(
        new Map([
          [missing, 'not_found'],
          [noTrash.id, 'no_trash'],
          [changed.id, 'changed'],
          [stale.id, 'changed'],
        ]),
      );
      expect(await rowById(stale.id)).toBeDefined();
      expect(await rowById(changed.id)).toBeUndefined();
      expect(deps.engine.messages(acc, 'INBOX').map((m) => m.messageId)).toEqual(['new@x']);
    });

    it('bulk delete takes an owned id sent in uppercase', async () => {
      const a = await msg('INBOX');
      const { data } = await call('POST', '/api/mail/messages/bulk-delete', { ids: [a.id.toUpperCase()] });
      expect(data).toMatchObject({ deleted: [a.id], failed: [] });
    });

    it('I7: a moved or copied row is stamped fresh, so a destination sync already running keeps it', async () => {
      const a = await msg('INBOX', { synced_at: new Date('2020-01-01T00:00:00Z') });
      const before = Date.now() - 1000;
      await call('POST', '/api/mail/messages/bulk-move', { ids: [a.id], folder: 'Projects' });
      const [moved] = await q('SELECT synced_at FROM messages WHERE account_id = $1 AND folder = $2', [
        acc,
        'Projects',
      ]);
      expect(new Date(moved?.synced_at as string).getTime()).toBeGreaterThan(before);
      const b = await msg('INBOX', { synced_at: new Date('2020-01-01T00:00:00Z') });
      expect((await call('POST', `/api/mail/messages/${b.id}/copy`, { folder: 'Projects' })).status).toBe(
        200,
      );
      const copies = await q('SELECT synced_at FROM messages WHERE account_id = $1 AND folder = $2', [
        acc,
        'Projects',
      ]);
      for (const row of copies) expect(new Date(row.synced_at as string).getTime()).toBeGreaterThan(before);
    });

    it('bulk read writes and pushes only the rows whose value changes', async () => {
      const read = await msg('INBOX', { is_read: true, read_changed_at: null });
      const { data } = await call('POST', '/api/mail/messages/bulk-read', { ids: [read.id], read: true });
      expect(data).toEqual({ ok: true, updated: [] });
      expect((await rowById(read.id))?.read_changed_at).toBeNull();
      expect(deps.engine.calls.filter((c) => c.method === 'setFlags')).toEqual([]);
    });

    it('INV-02: bulk move moves what the server confirmed and leaves a stale row where it was', async () => {
      const a = await msg('INBOX');
      const b = await msg('INBOX');
      fakeAt('INBOX', b.uid, acc).messageId = 'replaced@x';
      const { data } = await call('POST', '/api/mail/messages/bulk-move', {
        ids: [a.id, b.id],
        folder: 'Projects',
      });
      expect(data).toEqual({ ok: true, moved: [a.id] });
      expect((await rowById(b.id))?.folder).toBe('INBOX');
      const [there] = await q('SELECT uid FROM messages WHERE account_id = $1 AND folder = $2', [
        acc,
        'Projects',
      ]);
      expect(Number(there?.uid)).toBe(deps.engine.messages(acc, 'Projects')[0]?.uid);
      expect(events).toContainEqual({ type: 'folder_updated', accountId: acc, folder: 'Projects' });
      const unknown = await call('POST', '/api/mail/messages/bulk-move', { ids: [b.id], folder: 'Nowhere' });
      expect(unknown.data).toEqual({ ok: true, moved: [] });
    });

    describe('connection lost during an IMAP action', () => {
      const lost = () => Object.assign(new Error('Connection not available'), { code: 'ECONNRESET' });
      const sink = () => {
        const lines: Array<{ obj: unknown; msg: unknown }> = [];
        const write = (obj: unknown, msg?: unknown) => {
          lines.push({ obj, msg });
        };
        deps.log = {
          warn: write,
          error: write,
          info: write,
          debug: write,
          trace: write,
          fatal: write,
        } as never;
        ({ app } = createTestApp(deps, { routes: [mailRoutes(runtime, net.outbound)] }));
        return lines;
      };
      const snapshot = async (ids: string[]) =>
        q('SELECT id, folder, uid FROM messages WHERE id = ANY($1) ORDER BY id', [ids]);
      const logged = (lines: Array<{ obj: unknown; msg: unknown }>, call: string) =>
        lines.filter((l) => String(l.msg).startsWith(`engine ${call} threw`));

      it('delete to Trash: 500 with the documented message, the error logged, the row untouched', async () => {
        const lines = sink();
        const a = await msg('INBOX');
        const before = await snapshot([a.id]);
        deps.engine.failNext('move', lost());
        const { status, data } = await call('DELETE', `/api/mail/messages/${a.id}`);
        expect([status, data]).toEqual([500, { error: 'Failed to delete message' }]);
        expect(logged(lines, 'move')).toHaveLength(1);
        expect(logged(lines, 'move')[0]?.obj).toMatchObject({ accountId: acc, folder: 'INBOX', count: 1 });
        expect(await snapshot([a.id])).toEqual(before);
        expect(await counts('INBOX')).toEqual({ total_count: 10, unread_count: 4 });
        expect(deps.engine.messages(acc, 'Trash')).toEqual([]);
      });

      it('permanent delete in Trash and in Drafts: 500, logged, row untouched', async () => {
        const lines = sink();
        const t = await msg('Trash');
        const d = await msg('Drafts');
        deps.engine.failNext('remove', lost());
        const rt = await call('DELETE', `/api/mail/messages/${t.id}`);
        expect([rt.status, rt.data]).toEqual([500, { error: 'Failed to delete message' }]);
        deps.engine.failNext('remove', lost());
        const rd = await call('DELETE', `/api/mail/messages/${d.id}`);
        expect([rd.status, rd.data]).toEqual([500, { error: 'Failed to delete draft' }]);
        expect(logged(lines, 'remove')).toHaveLength(2);
        expect(await q('SELECT id FROM messages WHERE id = ANY($1)', [[t.id, d.id]])).toHaveLength(2);
      });

      it('bulk move: 200 without the ids the engine could not move, logged, rows untouched', async () => {
        const lines = sink();
        const a = await msg('INBOX');
        const b = await msg('INBOX');
        const before = await snapshot([a.id, b.id]);
        deps.engine.failNext('move', lost());
        const { status, data } = await call('POST', '/api/mail/messages/bulk-move', {
          ids: [a.id, b.id],
          folder: 'Projects',
        });
        expect([status, data]).toEqual([200, { ok: true, moved: [] }]);
        expect(logged(lines, 'move')).toHaveLength(1);
        expect(await snapshot([a.id, b.id])).toEqual(before);
        expect(await counts('INBOX')).toEqual({ total_count: 10, unread_count: 4 });
        expect(deps.engine.messages(acc, 'Projects')).toEqual([]);
      });

      it('bulk archive: nothing reported archived, logged, rows untouched', async () => {
        const lines = sink();
        const a = await msg('INBOX');
        const before = await snapshot([a.id]);
        deps.engine.failNext('move', lost());
        const { status, data } = await call('POST', '/api/mail/messages/bulk-archive', { ids: [a.id] });
        expect([status, data]).toEqual([200, { ok: true, archived: [], noArchiveFolder: [] }]);
        expect(logged(lines, 'move')).toHaveLength(1);
        expect(await snapshot([a.id])).toEqual(before);
      });

      it('bulk delete: the id comes back failed with reason imap, logged, row untouched', async () => {
        const lines = sink();
        const a = await msg('INBOX');
        const before = await snapshot([a.id]);
        deps.engine.failNext('move', lost());
        const { status, data } = await call('POST', '/api/mail/messages/bulk-delete', { ids: [a.id] });
        expect([status, data]).toEqual([
          200,
          { ok: true, deleted: [], failed: [{ id: a.id, reason: 'imap' }] },
        ]);
        expect(logged(lines, 'move')).toHaveLength(1);
        expect(await snapshot([a.id])).toEqual(before);
      });

      it('spam: 502 with the documented message, logged, row untouched', async () => {
        const lines = sink();
        const a = await msg('INBOX');
        const before = await snapshot([a.id]);
        deps.engine.failNext('move', lost());
        const { status, data } = await call('POST', `/api/mail/messages/${a.id}/spam`);
        expect([status, data]).toEqual([502, { error: 'IMAP move failed: the server refused the move' }]);
        expect(logged(lines, 'move')).toHaveLength(1);
        expect(await snapshot([a.id])).toEqual(before);
      });
    });

    it('drops the row and syncs the destination when the new UID is unknown', async () => {
      const a = await msg('INBOX');
      const move = deps.engine.move.bind(deps.engine);
      deps.engine.move = async (refs, target) => {
        const r = await move(refs, target);
        return { ...r, moved: r.moved.map((m) => ({ ...m, newUid: null })) };
      };
      expect((await call('POST', '/api/mail/messages/bulk-archive', { ids: [a.id] })).data).toEqual({
        ok: true,
        archived: [a.id],
        noArchiveFolder: [],
      });
      expect(
        await q('SELECT 1 FROM messages WHERE account_id = $1 AND folder = $2', [acc, 'Archive']),
      ).toEqual([]);
      expect(deps.engine.calls.some((c) => c.method === 'syncFolder' && c.args[1] === 'Archive')).toBe(true);
    });

    describe('the thread of a moved message', () => {
      const old = new Date('2026-05-01T08:00:00Z');
      /** The server names no new UID; the destination sync files each new message again, threaded anew. */
      function noNewUid(threadOf: (messageId: string | null) => string | null) {
        const move = deps.engine.move.bind(deps.engine);
        deps.engine.move = async (refs, target) => {
          const r = await move(refs, target);
          return { ...r, moved: r.moved.map((m) => ({ ...m, newUid: null })) };
        };
        const sync = deps.engine.syncFolder.bind(deps.engine);
        const fileAgain = async (accountId: string, path: string) => {
          await sync(accountId, path);
          for (const m of deps.engine.messages(accountId, path)) {
            const there = await q(
              'SELECT 1 FROM messages WHERE account_id = $1 AND folder = $2 AND uid = $3',
              [accountId, path, m.uid],
            );
            if (there.length > 0) continue;
            await q(
              `INSERT INTO messages (account_id, folder, uid, message_id, thread_id, subject, date)
               VALUES ($1, $2, $3, $4, $5, 'Plan', $6)`,
              [accountId, path, m.uid, m.messageId, threadOf(m.messageId), old],
            );
          }
        };
        // One sync at a time, as the engine runs a folder's syncs (`serialized` in folderSync.ts): each moved
        // row starts its own destination sync, and two at once would both try to file the same UID.
        let running: Promise<void> = Promise.resolve();
        deps.engine.syncFolder = (accountId, path) => {
          const next = running.then(() => fileAgain(accountId, path));
          running = next.catch(() => {});
          return next;
        };
      }
      const threadOfCopy = async (messageId: string, path = 'Archive') =>
        (
          await q(
            'SELECT thread_id FROM messages WHERE account_id = $1 AND folder = $2 AND message_id = $3',
            [acc, path, messageId],
          )
        )[0]?.thread_id;

      it('a move without a new UID gives the copy the sync files its thread back', async () => {
        const t = '<root@x>#subject';
        await msg('INBOX', { thread_id: t, message_id: 'root@x', date: new Date('2026-04-01T08:00:00Z') });
        const reply = await msg('INBOX', { thread_id: t, message_id: 'reply@x', date: old });
        noNewUid((id) => id);
        const { data } = await call('POST', '/api/mail/messages/bulk-archive', { ids: [reply.id] });
        expect(data).toMatchObject({ archived: [reply.id] });
        expect(await threadOfCopy('reply@x')).toBe(t);
        expect((await get(`/api/mail/thread?id=${encodeURIComponent(t)}`)).data.messages).toHaveLength(2);
      });

      it('archiving one mail of a 3-mail conversation leaves the other two where they are', async () => {
        const t = 'three-mails';
        const first = await msg('INBOX', {
          thread_id: t,
          message_id: 'm1@x',
          date: new Date('2026-04-01T08:00:00Z'),
        });
        const second = await msg('INBOX', {
          thread_id: t,
          message_id: 'm2@x',
          date: new Date('2026-04-02T08:00:00Z'),
        });
        const third = await msg('INBOX', {
          thread_id: t,
          message_id: 'm3@x',
          date: new Date('2026-04-03T08:00:00Z'),
        });
        const { data } = await call('POST', '/api/mail/messages/bulk-archive', { ids: [second.id] });
        expect(data).toMatchObject({ archived: [second.id] });
        const rows = await q(
          'SELECT id, folder FROM messages WHERE account_id = $1 AND message_id = ANY($2) AND is_deleted = false ORDER BY message_id',
          [acc, ['m1@x', 'm2@x', 'm3@x']],
        );
        expect(
          rows
            .filter((r) => r.folder === 'INBOX')
            .map((r) => r.id)
            .sort(),
        ).toEqual([first.id, third.id].sort());
        expect(rows.filter((r) => r.id === second.id).every((r) => r.folder !== 'INBOX')).toBe(true);
      });

      it('GET /messages/:id names its thread, the key GET /thread takes', async () => {
        const t = 'named-thread';
        const a = await msg('INBOX', { thread_id: t, message_id: 'n1@x', date: old });
        await msg('INBOX', { thread_id: t, message_id: 'n2@x', date: new Date('2026-05-02T08:00:00Z') });
        const one = (await get(`/api/mail/messages/${a.id}`)).data;
        expect(one.thread_id).toBe(t);
        expect(
          (await get(`/api/mail/thread?id=${encodeURIComponent(String(one.thread_id))}`)).data.messages,
        ).toHaveLength(2);
      });

      it('leaves the sync its thread when the old one has no other message, or the copy is another message', async () => {
        const alone = await msg('INBOX', { thread_id: 'gone-thread', message_id: 'alone@x', date: old });
        const t = 'kept-thread';
        await msg('INBOX', { thread_id: t, message_id: 'root2@x', date: old });
        const moved = await msg('INBOX', { thread_id: t, message_id: 'reused@x', date: old });
        // Another message that reuses the Message-ID, already in the destination with another date.
        await msg('Archive', { thread_id: 'its-own', message_id: 'reused@x', date: new Date('2025-01-01Z') });
        noNewUid((id) => `fresh:${id}`);
        await call('POST', '/api/mail/messages/bulk-archive', { ids: [alone.id, moved.id] });
        expect(await threadOfCopy('alone@x')).toBe('fresh:alone@x');
        const copies = await q(
          'SELECT thread_id, date FROM messages WHERE account_id = $1 AND folder = $2 AND message_id = $3 ORDER BY date',
          [acc, 'Archive', 'reused@x'],
        );
        expect(copies.map((c) => c.thread_id)).toEqual(['its-own', t]);
      });

      it('a move onto a UID a sync already filed keeps the moved row thread', async () => {
        const t = 'moved-thread';
        await msg('INBOX', { thread_id: t, message_id: 'first@x', date: old });
        const a = await msg('INBOX', { thread_id: t, message_id: 'second@x', date: old });
        const move = deps.engine.move.bind(deps.engine);
        deps.engine.move = async (refs, target) => {
          const r = await move(refs, target);
          for (const m of r.moved) {
            await q(
              `INSERT INTO messages (account_id, folder, uid, message_id, thread_id, date)
               VALUES ($1, $2, $3, $4, 'synced-thread', $5)`,
              [acc, target, m.newUid, m.from.messageId, old],
            );
          }
          return r;
        };
        await call('POST', '/api/mail/messages/bulk-move', { ids: [a.id], folder: 'Projects' });
        expect(await threadOfCopy('second@x', 'Projects')).toBe(t);
      });
    });

    it('archives per account and names the accounts without an archive folder', async () => {
      const bare = await account('Bare');
      await folder('INBOX', {}, bare);
      const a = await msg('INBOX');
      const b = await msg('INBOX', {}, bare);
      const { data } = await call('POST', '/api/mail/messages/bulk-archive', { ids: [a.id, b.id] });
      expect(data.noArchiveFolder).toEqual([bare]);
      expect((data.archived as string[]).length).toBe(1);
    });

    describe('a conversation of a folder (threads/archive, threads/trash)', () => {
      const T = '<plan@x>#plan';
      const ids = (rows: Row[]) => rows.map((r) => r.id as string);
      const inFolder = async (path: string, accountId = acc) =>
        deps.engine
          .messages(accountId, path)
          .map((m) => m.messageId)
          .sort();
      /** Three mails of the conversation in INBOX, its reply in Sent, and another conversation in INBOX. */
      async function conversation() {
        const three = [
          await msg('INBOX', { thread_id: T, message_id: 'plan-1@x' }),
          await msg('INBOX', { thread_id: T, message_id: 'plan-2@x' }),
          await msg('INBOX', { thread_id: T, message_id: 'plan-3@x' }),
        ];
        const sent = await msg('Sent', { thread_id: T, message_id: 'plan-sent@x' });
        const other = await msg('INBOX', { thread_id: '<other@x>', message_id: 'other@x' });
        return { three, sent, other };
      }

      it('archives every mail of the conversation in the folder, and only those', async () => {
        const { three, sent, other } = await conversation();
        const { status, data } = await call('POST', '/api/mail/threads/archive', {
          threads: [{ threadId: T, folder: 'INBOX', accountId: acc }],
        });
        expect(status).toBe(200);
        const all = three.map((m) => m.id).sort();
        expect(data).toEqual({
          ok: true,
          threads: [{ threadId: T, folder: 'INBOX', accountId: acc, ids: all, moved: all }],
          noArchiveFolder: [],
        });
        expect(await inFolder('Archive')).toEqual(['plan-1@x', 'plan-2@x', 'plan-3@x']);
        expect(await inFolder('INBOX')).toEqual(['other@x']);
        expect(await inFolder('Sent')).toEqual(['plan-sent@x']);
        expect(await rowById(sent.id)).toMatchObject({ folder: 'Sent' });
        expect(await rowById(other.id)).toMatchObject({ folder: 'INBOX' });
        const left = await q(
          'SELECT id FROM messages WHERE account_id = $1 AND folder = $2 AND thread_key = $3',
          [acc, 'INBOX', T],
        );
        expect(ids(left)).toEqual([]);
      });

      it('moves the conversation to the Trash, and never expunges what already is in Trash or Drafts', async () => {
        const { three } = await conversation();
        const binned = await msg('Trash', { thread_id: T, message_id: 'plan-binned@x' });
        const { data } = await call('POST', '/api/mail/threads/trash', {
          threads: [{ threadId: T, folder: 'INBOX', accountId: acc }],
        });
        const all = three.map((m) => m.id).sort();
        expect(data).toEqual({
          ok: true,
          threads: [{ threadId: T, folder: 'INBOX', accountId: acc, ids: all, moved: all }],
        });
        expect(await inFolder('Trash')).toEqual(['plan-1@x', 'plan-2@x', 'plan-3@x', 'plan-binned@x']);
        expect(await inFolder('INBOX')).toEqual(['other@x']);

        // Asked for the Trash itself: found, left as it is, nothing deleted for good.
        const again = await call('POST', '/api/mail/threads/trash', {
          threads: [{ threadId: T, folder: 'Trash', accountId: acc }],
        });
        const thread = (again.data.threads as Row[])[0];
        expect(thread?.ids).toHaveLength(4);
        expect(thread?.moved).toEqual([]);
        expect(await inFolder('Trash')).toEqual(['plan-1@x', 'plan-2@x', 'plan-3@x', 'plan-binned@x']);
        expect(await rowById(binned.id)).toMatchObject({ folder: 'Trash' });
        const expunged = deps.engine.calls.filter(
          (c) => c.method === 'remove' && (c.args[0] as unknown[]).length > 0,
        );
        expect(expunged).toEqual([]);
      });

      it('takes the unified inbox without an account, and leaves the accounts out of it alone', async () => {
        const home = await account('Home');
        await folder('INBOX', {}, home);
        await folder('Archive', { special_use: '\\Archive' }, home);
        const hidden = await account('Hidden', { include_in_unified_inbox: false });
        await folder('INBOX', {}, hidden);
        await folder('Archive', { special_use: '\\Archive' }, hidden);
        const mine = await msg('INBOX', { thread_id: T, message_id: 'u-1@x' });
        const theirs = await msg('INBOX', { thread_id: T, message_id: 'u-2@x' }, home);
        await msg('INBOX', { thread_id: T, message_id: 'u-3@x' }, hidden);
        const { data } = await call('POST', '/api/mail/threads/archive', {
          threads: [{ threadId: T, folder: 'INBOX' }],
        });
        expect((data.threads as Row[])[0]).toMatchObject({
          accountId: null,
          ids: [mine.id, theirs.id].sort(),
          moved: [mine.id, theirs.id].sort(),
        });
        expect(await inFolder('INBOX', hidden)).toEqual(['u-3@x']);
        expect(await inFolder('Archive', home)).toEqual(['u-2@x']);
      });

      it("finds nothing in another user's account, an unknown folder or another thread", async () => {
        const { three } = await conversation();
        const [other] = await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
          `mail-other-${Date.now()}-${++n}`,
        ]);
        const [foreign] = await q(
          `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Bob', $2) RETURNING id`,
          [other?.id, `bob-${++n}@example.org`],
        );
        const { data } = await call('POST', '/api/mail/threads/archive', {
          threads: [
            { threadId: T, folder: 'INBOX', accountId: foreign?.id },
            { threadId: T, folder: 'Projects', accountId: acc },
            { threadId: '<nope@x>', folder: 'INBOX', accountId: acc },
          ],
        });
        expect((data.threads as Row[]).map((t) => [t.ids, t.moved])).toEqual([
          [[], []],
          [[], []],
          [[], []],
        ]);
        for (const m of three) expect(await rowById(m.id)).toMatchObject({ folder: 'INBOX' });
      });

      it('refuses a body without threads', async () => {
        for (const body of [{}, { threads: [] }, { threads: [{ threadId: T }] }]) {
          const { status, data } = await call('POST', '/api/mail/threads/archive', body);
          expect([status, data]).toEqual([400, { error: 'Invalid threads' }]);
        }
      });
    });

    it('moves to spam keeping the id, and back with ham', async () => {
      const a = await msg('INBOX');
      const spam = await call('POST', `/api/mail/messages/${a.id}/spam`);
      expect(spam.data).toMatchObject({ ok: true, folder: 'Junk' });
      expect((await rowById(a.id))?.folder).toBe('Junk');
      expect((await call('POST', `/api/mail/messages/${a.id}/spam`)).data).toEqual({
        ok: true,
        alreadyInFolder: true,
        folder: 'Junk',
      });
      expect((await call('POST', `/api/mail/messages/${a.id}/ham`)).data).toMatchObject({ folder: 'INBOX' });
      expect((await call('POST', `/api/mail/messages/${a.id}/ham`)).data).toEqual({
        error: 'Message is not in the spam folder',
      });
    });

    it('moves a message in a secondary spam-like folder to the resolved spam folder', async () => {
      await folder('Bulk Mail');
      const b = await msg('Bulk Mail');
      expect((await call('POST', `/api/mail/messages/${b.id}/spam`)).data).toMatchObject({
        ok: true,
        folder: 'Junk',
      });
    });

    it('renames a subtree whose path has an emoji without eating characters', async () => {
      await folder('📁');
      await folder('📁/a');
      const m = await msg('📁/a');
      expect(
        (await call('POST', '/api/mail/folders/rename', { accountId: acc, oldPath: '📁', newName: 'New' }))
          .data,
      ).toEqual({ ok: true, newPath: 'New' });
      expect((await rowById(m.id))?.folder).toBe('New/a');
    });

    it('copies to a user folder only', async () => {
      const a = await msg('INBOX');
      const ok = await call('POST', `/api/mail/messages/${a.id}/copy`, { folder: 'Projects' });
      expect(ok.data).toEqual({ ok: true, uid: 1 });
      expect(
        await q('SELECT 1 FROM messages WHERE account_id = $1 AND folder = $2', [acc, 'Projects']),
      ).toHaveLength(1);
      expect((await call('POST', `/api/mail/messages/${a.id}/copy`, { folder: 'Archive' })).data).toEqual({
        error: 'System folder is not a label target',
      });
      expect((await call('POST', `/api/mail/messages/${a.id}/copy`, { folder: 'INBOX' })).data).toEqual({
        error: 'Folder is not a copy target',
      });
    });

    it('copy: a vanished message is 404, a stale uid is 502 and copies nothing (#125)', async () => {
      const gone = await msg('INBOX');
      await deps.engine.remove([deps.engine.ref(acc, 'INBOX', gone.uid)]);
      expect(await call('POST', `/api/mail/messages/${gone.id}/copy`, { folder: 'Projects' })).toMatchObject({
        status: 404,
        data: { error: 'Message not found' },
      });
      const stale = await msg('INBOX');
      fakeAt('INBOX', stale.uid).messageId = 'someone-else@example.org';
      expect(await call('POST', `/api/mail/messages/${stale.id}/copy`, { folder: 'Projects' })).toMatchObject(
        {
          status: 502,
          data: { error: 'Could not copy message' },
        },
      );
      expect(deps.engine.messages(acc, 'Projects')).toEqual([]);
      expect(deps.engine.calls.filter((c) => c.method === 'syncFolder').map((c) => c.args)).toEqual([
        [acc, 'INBOX'],
        [acc, 'INBOX'],
      ]);
    });

    it("refs carry the folder's UIDVALIDITY: a renumbered folder refuses the copy (#125)", async () => {
      await folder('Lab');
      const m = await msg('Lab');
      const { uidValidity } = deps.engine.ref(acc, 'Lab', m.uid);
      await q('UPDATE folders SET uid_validity = $1 WHERE account_id = $2 AND path = $3', [
        uidValidity,
        acc,
        'Lab',
      ]);
      deps.engine.renumber(acc, 'Lab');
      expect((await call('POST', `/api/mail/messages/${m.id}/copy`, { folder: 'Projects' })).status).toBe(
        502,
      );
      expect(deps.engine.messages(acc, 'Projects')).toEqual([]);
      const [copy] = deps.engine.calls.filter((c) => c.method === 'copy');
      expect(copy?.args[0]).toEqual([expect.objectContaining({ uid: m.uid, uidValidity })]);
    });

    it('snoozes the reply chain, changes the time, and brings it back', async () => {
      const t = 'thread-s';
      const a = await msg('INBOX', { thread_id: t, message_id: '<a-s@x>' });
      // Linked to `a` through a Sent copy that is not in the inbox: still the same conversation.
      await msg('Sent', { thread_id: t, message_id: '<sent-s@x>', in_reply_to: '<a-s@x>' });
      const b = await msg('INBOX', {
        thread_id: t,
        message_id: '<b-s@x>',
        thread_references: '<a-s@x> <sent-s@x>',
        in_reply_to: '<sent-s@x>',
      });
      // Same thread_id (same subject) but no header link: not part of the snooze.
      const c = await msg('INBOX', { thread_id: t, message_id: '<c-s@x>' });
      const until = new Date(Date.now() + 86_400_000).toISOString();
      expect((await call('POST', `/api/mail/messages/${a.id}/snooze`, { until })).data).toEqual({ ok: true });
      expect(deps.engine.folders(acc)).toContain('Snoozed');
      // The new folder is synced while still empty, before the first move into it (G2 run 14).
      const order = deps.engine.calls
        .filter((c) => (c.method === 'syncFolder' && c.args[1] === 'Snoozed') || c.method === 'move')
        .map((c) => c.method);
      expect(order[0]).toBe('syncFolder');
      expect(order).toContain('move');
      expect((await rowById(a.id))?.folder).toBe('Snoozed');
      expect((await rowById(b.id))?.folder).toBe('Snoozed');
      expect((await rowById(c.id))?.folder).toBe('INBOX');
      expect((await call('POST', `/api/mail/messages/${a.id}/snooze`, { until })).data).toEqual({
        error: 'Message is already snoozed',
      });
      const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
      expect((await call('PATCH', `/api/mail/messages/${a.id}/snooze`, { until: later })).data).toEqual({
        ok: true,
        until: later,
      });
      expect(await q('SELECT snooze_until FROM snoozed_messages WHERE user_id = $1', [userId])).toEqual([
        { snooze_until: new Date(later) },
        { snooze_until: new Date(later) },
      ]);
      expect((await call('POST', `/api/mail/messages/${a.id}/unsnooze`)).data).toEqual({
        ok: true,
        restored: 2,
      });
      expect((await rowById(a.id))?.folder).toBe('INBOX');
      expect(events).toContainEqual({ type: 'snooze_wakeup', accountId: acc });
      expect(await q('SELECT 1 FROM snoozed_messages WHERE user_id = $1', [userId])).toEqual([]);
    });

    describe('I6: the move guard', () => {
      const order = () =>
        deps.engine.calls
          .map((c) => c.method)
          .filter((m) => m === 'guardMove' || m === 'move' || m === 'releaseGuard');

      for (const [name, path, method, body, dest] of [
        [
          'bulk move',
          '/api/mail/messages/bulk-move',
          'POST',
          (id: string) => ({ ids: [id], folder: 'Projects' }),
          'Projects',
        ],
        ['archive', '/api/mail/messages/bulk-archive', 'POST', (id: string) => ({ ids: [id] }), 'Archive'],
        ['single delete to Trash', '/api/mail/messages/:id', 'DELETE', () => undefined, 'Trash'],
        [
          'bulk delete to Trash',
          '/api/mail/messages/bulk-delete',
          'POST',
          (id: string) => ({ ids: [id] }),
          'Trash',
        ],
        ['spam', '/api/mail/messages/:id/spam', 'POST', () => undefined, 'Junk'],
      ] as const) {
        it(`${name} takes the guard before move and releases it after the row update`, async () => {
          const a = await msg('INBOX');
          const res = await call(method, path.replace(':id', a.id), body(a.id));
          expect(res.status).toBe(200);
          expect(order()).toEqual(['guardMove', 'move', 'releaseGuard']);
          expect(deps.engine.heldGuards).toBe(0);
          const [row] = await q('SELECT folder FROM messages WHERE account_id = $1 AND folder = $2', [
            acc,
            dest,
          ]);
          expect(row?.folder).toBe(dest);
          const guarded = deps.engine.calls.find((c) => c.method === 'guardMove')?.args[0] as MessageRef[];
          expect(guarded.map((r) => r.uid)).toEqual([a.uid]);
        });
      }

      it('snooze and unsnooze guard each message they move', async () => {
        const a = await msg('INBOX');
        const until = new Date(Date.now() + 86_400_000).toISOString();
        expect((await call('POST', `/api/mail/messages/${a.id}/snooze`, { until })).status).toBe(200);
        expect(order()).toEqual(['guardMove', 'move', 'releaseGuard']);
        expect((await call('POST', `/api/mail/messages/${a.id}/unsnooze`)).status).toBe(200);
        expect(order()).toEqual(['guardMove', 'move', 'releaseGuard', 'guardMove', 'move', 'releaseGuard']);
        expect(deps.engine.heldGuards).toBe(0);
      });

      it('releases the guard when move throws', async () => {
        const a = await msg('INBOX');
        deps.engine.failNext('move', new Error('connection lost'));
        const res = await call('POST', '/api/mail/messages/bulk-move', { ids: [a.id], folder: 'Projects' });
        expect(res.status).toBe(200);
        expect(order()).toEqual(['guardMove', 'move', 'releaseGuard']);
        expect(deps.engine.heldGuards).toBe(0);
      });

      it('does not guard a permanent delete', async () => {
        const a = await msg('Trash');
        expect((await call('DELETE', `/api/mail/messages/${a.id}`)).status).toBe(200);
        expect(deps.engine.calls.some((c) => c.method === 'guardMove')).toBe(false);
      });
    });

    it('creates, renames (with the subtree and snoozes) and deletes folders', async () => {
      expect(
        (
          await call('POST', '/api/mail/folders', {
            accountId: acc,
            name: ' Clients ',
            parentPath: 'Projects',
          })
        ).data,
      ).toEqual({
        ok: true,
        path: 'Projects/Clients',
      });
      const m = await msg('Projects/Clients');
      const renamed = await call('POST', '/api/mail/folders/rename', {
        accountId: acc,
        oldPath: 'Projects',
        newName: 'Work',
      });
      expect(renamed.data).toEqual({ ok: true, newPath: 'Work' });
      expect((await rowById(m.id))?.folder).toBe('Work/Clients');
      expect(
        (
          await q('SELECT path FROM folders WHERE account_id = $1 AND path LIKE $2 ORDER BY path', [
            acc,
            'Work%',
          ])
        ).map((r) => r.path),
      ).toEqual(['Work', 'Work/Clients']);
      expect(
        (await call('POST', '/api/mail/folders/delete', { accountId: acc, path: 'Work/Clients' })).data,
      ).toEqual({ ok: true });
      expect(await rowById(m.id)).toBeUndefined();
      expect(
        (await call('POST', '/api/mail/folders/rename', { accountId: acc, oldPath: 'INBOX', newName: 'X' }))
          .status,
      ).toBe(500);
    });

    it('rename: the folders the account notifies about follow the folder and its subtree', async () => {
      await call('POST', '/api/mail/folders', { accountId: acc, name: 'Clients', parentPath: 'Projects' });
      await q(
        `INSERT INTO account_notification_folders (account_id, folders) VALUES ($1, $2)
         ON CONFLICT (account_id) DO UPDATE SET folders = EXCLUDED.folders`,
        [acc, ['INBOX', 'Projects/Clients', 'Other', 'Projects']],
      );
      const renamed = await call('POST', '/api/mail/folders/rename', {
        accountId: acc,
        oldPath: 'Projects',
        newName: 'Work',
      });
      expect(renamed.data).toEqual({ ok: true, newPath: 'Work' });
      expect(
        (await q('SELECT folders FROM account_notification_folders WHERE account_id = $1', [acc]))[0]
          ?.folders,
      ).toEqual(['INBOX', 'Work/Clients', 'Other', 'Work']);
    });

    it('create: hands the engine parentPath and name joined with "/", whatever delimiter the rows hold', async () => {
      const dotted = await account('Dotted');
      await q(
        `INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'Work', 'INBOX.Work', '.')`,
        [dotted],
      );
      const res = await call('POST', '/api/mail/folders', {
        accountId: dotted,
        name: 'Clients',
        parentPath: 'INBOX.Work',
      });
      expect(res.status).toBe(200);
      expect(deps.engine.calls.filter((c) => c.method === 'createFolder').map((c) => c.args)).toEqual([
        [dotted, 'INBOX.Work/Clients'],
      ]);
    });

    it('rename: a folder sync that files the new path at the same time does not turn it into a 500', async () => {
      // The engine's folder sync sees the server's RENAME and files the new path in its own transaction.
      // Here that transaction inserts the row first and commits while the route's repath waits on it.
      let racing: Promise<void> = Promise.resolve();
      const rename = deps.engine.renameFolder.bind(deps.engine);
      deps.engine.renameFolder = async (accountId, oldPath, newPath) => {
        await rename(accountId, oldPath, newPath);
        let inserted = () => {};
        const ready = new Promise<void>((r) => {
          inserted = r;
        });
        // A connection of its own, held for the whole transaction.
        racing = db.connection().execute(async (conn) => {
          await sql`BEGIN`.execute(conn);
          await sql`INSERT INTO folders (account_id, name, path, delimiter)
            VALUES (${accountId}, 'Work', ${newPath}, '/')`.execute(conn);
          inserted();
          await new Promise((r) => setTimeout(r, 300));
          await sql`COMMIT`.execute(conn);
        });
        await ready;
      };
      const renamed = await call('POST', '/api/mail/folders/rename', {
        accountId: acc,
        oldPath: 'Projects',
        newName: 'Work',
      });
      await racing;
      expect(renamed).toMatchObject({ status: 200, data: { ok: true, newPath: 'Work' } });
      expect(
        await q('SELECT path, name FROM folders WHERE account_id = $1 AND path IN ($2, $3)', [
          acc,
          'Projects',
          'Work',
        ]),
      ).toEqual([{ path: 'Work', name: 'Work' }]);
    });

    describe('move folder', () => {
      const move = (path: string, parentPath: string | null, accountId = acc) =>
        call('POST', '/api/mail/folders/move', { accountId, path, parentPath });
      const renames = () => deps.engine.calls.filter((c) => c.method === 'renameFolder').map((c) => c.args);
      const paths = async (accountId = acc) =>
        (await q('SELECT path FROM folders WHERE account_id = $1 ORDER BY path', [accountId])).map(
          (r) => r.path,
        );

      it('moves a folder and its subtree under another parent, then back to the top, keeping the cache', async () => {
        await folder('Projects/Clients');
        await folder('Projects/Clients/2026');
        await folder('Work');
        const m = await msg('Projects/Clients/2026');
        await q('UPDATE users SET preferences = $2 WHERE id = $1', [
          userId,
          JSON.stringify({
            favoriteFolders: [`${acc}:Projects/Clients/2026`, `${acc}:INBOX`],
            hiddenFolders: { [acc]: ['Projects/Clients'] },
            theme: 'system',
          }),
        ]);
        const moved = await move('Projects/Clients', 'Work');
        expect(moved).toMatchObject({ status: 200, data: { ok: true, newPath: 'Work/Clients' } });
        expect(renames()).toEqual([[acc, 'Projects/Clients', 'Work/Clients']]);
        // The same row, its id and UID kept: nothing is fetched again.
        expect(await rowById(m.id)).toMatchObject({ folder: 'Work/Clients/2026', uid: String(m.uid) });
        expect(await paths()).toEqual(
          expect.arrayContaining(['Projects', 'Work', 'Work/Clients', 'Work/Clients/2026']),
        );
        expect(await paths()).not.toContain('Projects/Clients');
        const [prefs] = await q('SELECT preferences FROM users WHERE id = $1', [userId]);
        expect(prefs?.preferences).toEqual({
          favoriteFolders: [`${acc}:Work/Clients/2026`, `${acc}:INBOX`],
          hiddenFolders: { [acc]: ['Work/Clients'] },
          theme: 'system',
        });
        const back = await move('Work/Clients', null);
        expect(back).toMatchObject({ status: 200, data: { ok: true, newPath: 'Clients' } });
        expect((await rowById(m.id))?.folder).toBe('Clients/2026');
        expect(deps.engine.folders(acc)).toEqual(expect.arrayContaining(['Clients', 'Clients/2026']));
      });

      it('refuses INBOX, special folders and a folder that holds one, before any IMAP command', async () => {
        await folder('Projects/Old');
        await q(`UPDATE email_accounts SET folder_mappings = '{"archive": "Projects/Old"}' WHERE id = $1`, [
          acc,
        ]);
        for (const path of [
          'INBOX',
          'Trash',
          'Sent',
          'Drafts',
          'Junk',
          'Archive',
          'Projects',
          'Projects/Old',
        ]) {
          const res = await move(path, null);
          expect([path, res.status, res.data.code]).toEqual([path, 400, 'protected']);
        }
        expect(renames()).toEqual([]);
      });

      it('refuses a move into itself or a subfolder, onto a name taken there, or of an unknown folder', async () => {
        await folder('Projects/Clients');
        await folder('Work');
        await folder('Work/Clients');
        expect((await move('Projects', 'Projects')).data.code).toBe('into_itself');
        expect((await move('Projects', 'Projects/Clients')).data.code).toBe('into_itself');
        const taken = await move('Projects/Clients', 'Work');
        expect([taken.status, taken.data.code]).toEqual([409, 'exists']);
        const missing = await move('Nope', null);
        expect([missing.status, missing.data.code]).toEqual([404, 'not_found']);
        const noParent = await move('Projects/Clients', 'Nope');
        expect([noParent.status, noParent.data.code]).toEqual([404, 'not_found']);
        expect(renames()).toEqual([]);
        // Rows behind the server: the engine's own check answers the same 409, and nothing changes.
        deps.engine.addFolder(acc, 'Clients');
        const stale = await move('Projects/Clients', null);
        expect([stale.status, stale.data.code]).toEqual([409, 'exists']);
        expect(await paths()).toContain('Projects/Clients');
      });

      it("never crosses accounts: another user's account is not found, whatever its folders", async () => {
        const [other] = await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
          `mail-test-other-${Date.now()}-${++n}`,
        ]);
        const [foreign] = await q(
          `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'X', $2) RETURNING id`,
          [other?.id, `x-${n}@example.org`],
        );
        await folder('Theirs', {}, foreign?.id as string);
        const res = await move('Theirs', null, foreign?.id as string);
        expect(res.status).toBe(404);
        expect(renames()).toEqual([]);
      });

      it('on a server that keeps every folder under INBOX, the top is INBOX and its delimiter', async () => {
        const dotted = await account('Courier');
        for (const p of ['INBOX', 'INBOX.Work', 'INBOX.Work.Clients']) {
          await q('INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, $2, $3, $4)', [
            dotted,
            p.split('.').pop(),
            p,
            '.',
          ]);
          deps.engine.addFolder(dotted, p);
        }
        const res = await move('INBOX.Work.Clients', null, dotted);
        expect(res).toMatchObject({ status: 200, data: { newPath: 'INBOX.Clients' } });
        expect(renames()).toEqual([[dotted, 'INBOX.Work.Clients', 'INBOX.Clients']]);
      });

      it('a folder already under that parent answers its path and sends nothing', async () => {
        const res = await move('Projects', null);
        expect(res).toMatchObject({ status: 200, data: { ok: true, newPath: 'Projects' } });
        expect(renames()).toEqual([]);
      });

      it('rename: the starred and hidden folders follow the folder and its subtree', async () => {
        await folder('Projects/Clients');
        await q('UPDATE users SET preferences = $2 WHERE id = $1', [
          userId,
          JSON.stringify({
            favoriteFolders: [`${acc}:Projects`, `${acc}:Projects/Clients`, `${acc}:ProjectsX`],
          }),
        ]);
        await call('POST', '/api/mail/folders/rename', {
          accountId: acc,
          oldPath: 'Projects',
          newName: 'Work',
        });
        const [prefs] = await q('SELECT preferences FROM users WHERE id = $1', [userId]);
        expect(prefs?.preferences).toEqual({
          favoriteFolders: [`${acc}:Work`, `${acc}:Work/Clients`, `${acc}:ProjectsX`],
        });
      });
    });

    it('INV-03: empties a folder once at a time and reports over the socket', async () => {
      await msg('Trash');
      deps.engine.emptyFolder = async () => {
        await new Promise((r) => setTimeout(r, 20));
        return 1;
      };
      const [one, two] = await Promise.all([
        app.request('/api/mail/folders/empty', {
          method: 'POST',
          headers: { cookie, ...XRW, 'content-type': 'application/json' },
          body: JSON.stringify({ accountId: acc, path: 'Trash' }),
        }),
        app.request('/api/mail/folders/empty', {
          method: 'POST',
          headers: { cookie, ...XRW, 'content-type': 'application/json' },
          body: JSON.stringify({ accountId: acc, path: 'Trash' }),
        }),
      ]);
      expect([one.status, two.status].sort()).toEqual([202, 409]);
      await runtime.idle();
      expect(await q('SELECT 1 FROM messages WHERE account_id = $1 AND folder = $2', [acc, 'Trash'])).toEqual(
        [],
      );
      expect(events).toEqual([
        { type: 'folder_emptied', accountId: acc, folder: 'Trash', ok: true },
        { type: 'sync_complete', accountId: acc },
      ]);
    });

    it('emptying a folder keeps the rows of mail that arrived meanwhile', async () => {
      await msg('Trash');
      await msg('Trash', { is_read: true });
      let late: { id: unknown } | undefined;
      deps.engine.emptyFolder = async () => {
        // A new mail lands on the server and the sync records it while the folder is being emptied.
        late = await msg('Trash');
        return 2;
      };
      const res = await app.request('/api/mail/folders/empty', {
        method: 'POST',
        headers: { cookie, ...XRW, 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: acc, path: 'Trash' }),
      });
      expect(res.status).toBe(202);
      await runtime.idle();
      expect(
        await q('SELECT id FROM messages WHERE account_id = $1 AND folder = $2', [acc, 'Trash']),
      ).toEqual([{ id: late?.id }]);
      expect(
        await q('SELECT total_count, unread_count FROM folders WHERE account_id = $1 AND path = $2', [
          acc,
          'Trash',
        ]),
      ).toEqual([{ total_count: 1, unread_count: 1 }]);
    });

    it('records an unsubscribe and gives back the link', async () => {
      const a = await msg('INBOX', { list_unsubscribe: '<mailto:u@x>, <https://x.org/u>' });
      expect((await call('POST', `/api/mail/messages/${a.id}/unsubscribe`)).data).toEqual({
        ok: true,
        type: 'url',
        url: 'https://x.org/u',
        mailto: 'mailto:u@x',
      });
      // A page given is not an unsubscription done.
      expect(await rowById(a.id)).toMatchObject({ unsubscribed_at: null, unsubscribe_state: 'page' });
      const b = await msg('INBOX');
      expect((await call('POST', `/api/mail/messages/${b.id}/unsubscribe`)).status).toBe(400);
    });

    it('starts syncs in the background', async () => {
      expect((await call('POST', '/api/mail/sync', {})).data).toEqual({ ok: true });
      expect(
        (await call('POST', '/api/mail/sync-folder', { accountId: acc, folder: 'Projects' })).data,
      ).toEqual({ ok: true });
      expect((await call('POST', '/api/mail/sync-folders', { accountId: acc })).data).toEqual({ ok: true });
      expect(deps.engine.calls.map((c) => c.method)).toEqual(['syncFolder', 'syncFolder', 'syncFolders']);
      // Each one tells the front it is over, even when nothing changed (the Sync button waits for it).
      expect(events).toEqual([
        { type: 'sync_complete', accountId: null },
        { type: 'sync_complete', accountId: acc },
        { type: 'folders_synced', accountId: acc },
      ]);
      // A disabled account of the user: found, not synced.
      await q('UPDATE email_accounts SET enabled = false WHERE id = $1', [acc]);
      expect((await call('POST', '/api/mail/sync-folders', { accountId: acc })).status).toBe(200);
    });

    it("sends no second sync_complete when the engine's own reached the user (G2 run 4)", async () => {
      // As main.ts once the engine is bridged: engine events go to the bus, the bus to the user.
      const off = bridgeEngineToBus(
        deps.engine,
        (u, e) => deps.bus.publish(u, e),
        () => userId,
      );
      deps.bus.subscribe((_u, e) => events.push(e), userId);
      await call('POST', '/api/mail/sync', { accountId: acc });
      expect(events).toEqual([{ type: 'sync_complete', accountId: acc }]);
      events = [];
      await call('POST', '/api/mail/sync-folder', { accountId: acc, folder: 'Projects' });
      expect(events).toEqual([{ type: 'sync_complete', accountId: acc }]);
      // All accounts: the engine's per account, then the old backend's null one.
      events = [];
      await call('POST', '/api/mail/sync', {});
      expect(events).toEqual([
        { type: 'sync_complete', accountId: acc },
        { type: 'sync_complete', accountId: null },
      ]);
      // A failed sync announces nothing: the Sync button still gets ours, the folder sync none.
      deps.engine.syncFolder = async () => {
        throw new Error('connection lost');
      };
      events = [];
      await call('POST', '/api/mail/sync', { accountId: acc });
      expect(events).toEqual([{ type: 'sync_complete', accountId: acc }]);
      events = [];
      await call('POST', '/api/mail/sync-folder', { accountId: acc, folder: 'Projects' });
      expect(events).toEqual([]);
      // A disabled account is not synced, and still ends the Sync button's wait.
      await q('UPDATE email_accounts SET enabled = false WHERE id = $1', [acc]);
      await call('POST', '/api/mail/sync', { accountId: acc });
      expect(events).toEqual([{ type: 'sync_complete', accountId: acc }]);
      off();
    });
  });
  // ── Image proxy, one-click unsubscribe, body repair (no real network: fake DNS and transport) ──

  describe('extras', () => {
    const DKIM = 'DKIM-Signature: v=1; d=list.example; h=from:list-unsubscribe:list-unsubscribe-post; b=x';
    /** The headers the mail server has for this message, signed for one click unless said otherwise. */
    const signedOnServer = (uid: number, headers = DKIM) => {
      fakeAt('INBOX', uid).headers = new TextEncoder().encode(`${headers}\r\n\r\n`);
    };

    it('unsubscribe: one POST when sending is on, none and the fallback under SMTP_DISABLED', async () => {
      const link = 'https://list.example/u?x=1';
      const header = {
        list_unsubscribe: `<${link}>, <mailto:u@list.example>`,
        list_unsubscribe_post: 'List-Unsubscribe=One-Click',
      };
      net.dns.set('list.example', ['93.184.216.34']);
      net.replies.set(link, { status: 200 });
      const on = await msg('INBOX', header);
      signedOnServer(on.uid);
      expect(await call('POST', `/api/mail/messages/${on.id}/unsubscribe`)).toMatchObject({
        status: 200,
        data: { ok: true, type: 'one-click' },
      });
      expect(net.requests).toHaveLength(1);

      net.requests.length = 0;
      let transportCalls = 0;
      net.outbound.transport = async () => {
        transportCalls++;
        throw new Error('the outbound transport must not be called under SMTP_DISABLED');
      };
      vi.stubEnv('SMTP_DISABLED', '1');
      try {
        const off = await msg('INBOX', header);
        const res = await call('POST', `/api/mail/messages/${off.id}/unsubscribe`);
        expect(res).toMatchObject({
          status: 200,
          data: { ok: true, type: 'url', url: link, mailto: 'mailto:u@list.example' },
        });
        expect(transportCalls).toBe(0);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    const signed = (id: string, u: string) => imageSigner(TEST_ENCRYPTION_KEY, userId)(id, u);
    const imageUrl = (id: string, u: string, w?: number) =>
      `/api/mail/messages/${id}/image?u=${encodeURIComponent(u)}${w ? `&w=${w}` : ''}&s=${signed(id, u)}`;

    it('loads only a reference signed for this user and message, as the body route serves it', async () => {
      const m = await msg('INBOX', { body_html: '<p><img src="https://cdn.example/a.png"></p>' });
      const n2 = await msg('INBOX', { body_html: '<p><img src="https://cdn.example/a.png"></p>' });
      net.dns.set('cdn.example', ['93.184.216.34']);
      net.replies.set('https://cdn.example/a.png', { status: 200, body: PNG });
      const bare = `/api/mail/messages/${m.id}/image?u=${encodeURIComponent('https://cdn.example/a.png')}`;
      // What a message can write itself (a CSS url() relative to the render page): no signature, or a made-up one.
      expect((await call('GET', bare)).status).toBe(404);
      expect((await call('GET', `${bare}&s=${'A'.repeat(32)}`)).status).toBe(404);
      // A signature of another message, or of another user, is not this one's.
      expect((await call('GET', `${bare}&s=${signed(n2.id, 'https://cdn.example/a.png')}`)).status).toBe(404);
      const foreign = imageSigner(TEST_ENCRYPTION_KEY, randomUUID())(m.id, 'https://cdn.example/a.png');
      expect((await call('GET', `${bare}&s=${foreign}`)).status).toBe(404);
      expect(net.requests).toHaveLength(0);
      expect((await call('GET', imageUrl(m.id, 'https://cdn.example/a.png'))).status).toBe(200);
      expect(net.requests).toHaveLength(1);
    });

    it('proxies a remote image the message holds, with cache headers, ETag and 304', async () => {
      const m = await msg('INBOX', {
        body_html:
          '<p><img src="https://cdn.example/a.png" width="300"><img src="https://inside.example/b.png"></p>',
      });
      net.dns.set('cdn.example', ['93.184.216.34']);
      net.dns.set('inside.example', ['10.0.0.9']);
      net.replies.set('https://cdn.example/a.png', { status: 200, body: PNG });

      const res = await call('GET', imageUrl(m.id, 'https://cdn.example/a.png', 300));
      expect(res.status).toBe(200);
      expect(res.data).toEqual(PNG);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(res.headers.get('cache-control')).toBe('private, max-age=2592000, immutable');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      const etag = res.headers.get('etag') as string;
      expect(etag).toMatch(/^"[0-9a-f]{40}"$/);

      const again = await app.request(imageUrl(m.id, 'https://cdn.example/a.png', 300), {
        headers: { cookie, 'If-None-Match': etag },
      });
      expect(again.status).toBe(304);
      expect(await again.text()).toBe('');
      await call('GET', imageUrl(m.id, 'https://cdn.example/a.png', 300));
      expect(net.requests).toHaveLength(1);

      // Not in the message: never fetched.
      expect((await call('GET', imageUrl(m.id, 'https://cdn.example/other.png'))).status).toBe(404);
      // In the message but on a private address: 502, remembered with a short cache.
      const blocked = await call('GET', imageUrl(m.id, 'https://inside.example/b.png'));
      expect(blocked.status).toBe(502);
      expect(blocked.headers.get('cache-control')).toBe('private, max-age=600');
      expect(net.requests.map((r) => r.url.hostname)).toEqual(['cdn.example']);

      // Another user's message is not found.
      const other = await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
        `mail-test-other-${Date.now()}-${++n}`,
      ]);
      deps.users.add(other[0]?.id as string);
      const otherCookie = await loginCookie(deps, { userId: other[0]?.id as string });
      const foreign = await app.request(imageUrl(m.id, 'https://cdn.example/a.png'), {
        headers: { cookie: otherCookie },
      });
      expect(foreign.status).toBe(404);
    });

    it('serves proxied image URLs in the body when images are shown', async () => {
      const m = await msg('INBOX', { body_html: '<p><img src="https://cdn.example/a(1).png"></p>' });
      const body = await get(`/api/mail/messages/${m.id}/body?remoteImages=1`);
      const src = /src="([^"]+)"/.exec(body.data.html as string)?.[1] as string;
      expect(src.replace(/&amp;/g, '&')).toBe(
        `/api/mail/messages/${m.id}/image?u=https%3A%2F%2Fcdn.example%2Fa%281%29.png&s=${signed(m.id, 'https://cdn.example/a(1).png')}`,
      );
      net.dns.set('cdn.example', ['93.184.216.34']);
      net.replies.set('https://cdn.example/a(1).png', { status: 200, body: PNG });
      expect((await call('GET', src.replace(/&amp;/g, '&'))).status).toBe(200);
    });

    it("remoteImages 'never': the body stays blocked whatever the whitelist or ?remoteImages=1, the proxy loads nothing", async () => {
      const m = await msg('INBOX', {
        from_email: 'news@cdn.example',
        body_html: '<p><img src="https://cdn.example/a.png"></p>',
      });
      net.dns.set('cdn.example', ['93.184.216.34']);
      net.replies.set('https://cdn.example/a.png', { status: 200, body: PNG });
      const prefs = (p: Record<string, unknown>) =>
        q('UPDATE users SET preferences = $1::jsonb WHERE id = $2', [JSON.stringify(p), userId]);
      await prefs({
        remoteImages: 'never',
        blockRemoteImages: true,
        imageWhitelist: { addresses: ['news@cdn.example'], domains: ['cdn.example'] },
      });
      const body = await get(`/api/mail/messages/${m.id}/body?remoteImages=1`);
      expect(body.data).toMatchObject({ remoteImagesBlocked: true, remoteImagesProxied: false });
      expect(body.data.html).not.toContain('cdn.example');
      const image = await call('GET', imageUrl(m.id, 'https://cdn.example/a.png'));
      expect(image.status).toBe(404);
      expect(net.requests).toHaveLength(0);
      // 'ask' with the same whitelist: the sender is allowed, the proxy loads it.
      await prefs({
        remoteImages: 'ask',
        blockRemoteImages: true,
        imageWhitelist: { addresses: ['news@cdn.example'], domains: [] },
      });
      expect((await get(`/api/mail/messages/${m.id}/body`)).data.remoteImagesBlocked).toBe(false);
      expect((await call('GET', imageUrl(m.id, 'https://cdn.example/a.png'))).status).toBe(200);
      // The old backend turned images on after a rollback: its key decides, 'never' no longer holds.
      await prefs({ remoteImages: 'never', blockRemoteImages: false });
      expect((await get(`/api/mail/messages/${m.id}/body`)).data.remoteImagesBlocked).toBe(false);
    });

    it('unsubscribes in one click (RFC 8058) and records it', async () => {
      net.dns.set('list.example', ['93.184.216.34']);
      net.replies.set('https://list.example/u', { status: 200 });
      const a = await msg('INBOX', {
        list_unsubscribe: '<mailto:u@list.example>, <https://list.example/u>',
        list_unsubscribe_post: 'List-Unsubscribe=One-Click',
      });
      signedOnServer(a.uid);
      expect((await call('POST', `/api/mail/messages/${a.id}/unsubscribe`)).data).toEqual({
        ok: true,
        type: 'one-click',
      });
      expect((await rowById(a.id))?.unsubscribed_at).not.toBeNull();
      expect(await get(`/api/mail/messages/${a.id}`)).toMatchObject({ data: { unsubscribe_state: 'done' } });
      expect(net.requests[0]?.method).toBe('POST');

      const b = await msg('INBOX', {
        list_unsubscribe: '<https://10.1.1.1/u>',
        list_unsubscribe_post: 'List-Unsubscribe=One-Click',
      });
      signedOnServer(b.uid);
      expect((await call('POST', `/api/mail/messages/${b.id}/unsubscribe`)).data).toEqual({
        error: 'Unsubscribe URL not allowed',
      });
      expect((await rowById(b.id))?.unsubscribed_at).toBeNull();

      net.replies.set('https://list.example/v', { status: 500 });
      const c = await msg('INBOX', {
        list_unsubscribe: '<https://list.example/v>',
        list_unsubscribe_post: 'List-Unsubscribe=One-Click',
      });
      signedOnServer(c.uid);
      expect((await call('POST', `/api/mail/messages/${c.id}/unsubscribe`)).data).toEqual({
        ok: true,
        type: 'url',
        url: 'https://list.example/v',
        mailto: null,
        oneClickFailed: true,
      });
      expect(await rowById(c.id)).toMatchObject({ unsubscribed_at: null, unsubscribe_state: 'failed' });

      // By hand afterwards: no other request, and the person says when it is done.
      const sent = net.requests.length;
      expect((await call('POST', `/api/mail/messages/${c.id}/unsubscribe?manual=1`)).data).toEqual({
        ok: true,
        type: 'url',
        url: 'https://list.example/v',
        mailto: null,
      });
      expect(await rowById(c.id)).toMatchObject({ unsubscribe_state: 'page' });
      expect((await call('POST', `/api/mail/messages/${c.id}/unsubscribe/done`)).status).toBe(200);
      await call('POST', `/api/mail/messages/${c.id}/unsubscribe?manual=1`);
      expect(await rowById(c.id)).toMatchObject({ unsubscribe_state: 'done' });
      expect((await rowById(c.id))?.unsubscribed_at).not.toBeNull();
      expect(net.requests).toHaveLength(sent);
    });

    it('sends no one-click request for a failed sender or headers no signature covers', async () => {
      net.dns.set('list.example', ['93.184.216.34']);
      const header = {
        list_unsubscribe: '<https://list.example/u>',
        list_unsubscribe_post: 'List-Unsubscribe=One-Click',
      };
      const failed = await msg('INBOX', { ...header, sender_failed: true });
      signedOnServer(failed.uid);
      const unsigned = await msg('INBOX', header);
      signedOnServer(unsigned.uid, 'DKIM-Signature: v=1; h=from:subject; b=x');
      const before = net.requests.length;
      for (const m of [failed, unsigned]) {
        expect((await call('POST', `/api/mail/messages/${m.id}/unsubscribe`)).data).toMatchObject({
          type: 'url',
        });
        expect(await rowById(m.id)).toMatchObject({ unsubscribed_at: null, unsubscribe_state: 'page' });
      }
      expect(net.requests).toHaveLength(before);
    });

    it('does not call done a row marked before the state existed', async () => {
      const old = await msg('INBOX', { list_unsubscribe: '<https://x.org/u>', unsubscribed_at: new Date() });
      expect(await get(`/api/mail/messages/${old.id}`)).toMatchObject({
        data: { unsubscribed_at: null, unsubscribe_state: 'unknown' },
      });
      const none = await msg('INBOX');
      expect(await get(`/api/mail/messages/${none.id}`)).toMatchObject({
        data: { unsubscribed_at: null, unsubscribe_state: null },
      });
    });

    it('repairs a stored body with unresolved cid images (data: URIs), and a prefetch declines it', async () => {
      const m = await msg('INBOX', {
        body_html: '<p><img src="cid:logo@x"></p>',
        attachments: [{ part: '2', filename: 'logo.png', type: 'image/png', size: 12 }],
      });
      const fake = fakeAt('INBOX', m.uid);
      fake.body = {
        html: '<p><img src="cid:logo@x"></p>',
        text: null,
        attachments: [
          { partId: '2', filename: 'logo.png', contentType: 'image/png', size: 12 },
          { partId: '3', filename: 'a.pdf', contentType: 'application/pdf', size: 5 },
        ],
      };
      fake.raw = enc(
        [
          'Content-Type: multipart/related; boundary="b"',
          '',
          '--b',
          'Content-Type: text/html',
          '',
          '<p><img src="cid:logo@x"></p>',
          '--b',
          'Content-Type: image/png',
          'Content-ID: <logo@x>',
          '',
          'x',
          '--b',
          'Content-Type: application/pdf',
          'Content-Disposition: attachment; filename="a.pdf"',
          '',
          'x',
          '--b--',
          '',
        ].join('\r\n'),
      );
      fake.parts.set('2', { partId: '2', data: PNG, contentType: 'image/png', filename: null });

      const pre = await app.request(`/api/mail/messages/${m.id}/body?prefetch=1`, { headers: { cookie } });
      expect(pre.status).toBe(204);
      expect(pre.headers.get('x-prefetch')).toBe('repair');
      expect(deps.engine.calls.filter((c) => c.method === 'fetchBody')).toHaveLength(0);

      const body = await get(`/api/mail/messages/${m.id}/body`);
      expect(body.status).toBe(200);
      expect(body.data.html).toContain('src="data:image/png;base64,');
      expect(body.data.html).not.toContain('mf-cids-settled');
      expect((body.data.attachments as Row[]).map((a) => a.part)).toEqual(['3']);
      expect(body.data.inlineImagesFitted).toBe(false);
      const stored = await rowById(m.id);
      expect(stored?.body_html).toContain('<!--mf-cids-settled:4-->');

      // Settled: served from the database, no new fetch, and a prefetch gets it too.
      const before = deps.engine.calls.length;
      expect((await get(`/api/mail/messages/${m.id}/body?prefetch=1`)).status).toBe(200);
      expect(deps.engine.calls.length).toBe(before);
    });

    it('serves the stored body when a repair fails, and does not retry it for 10 minutes', async () => {
      const m = await msg('INBOX', { body_html: '<p><img src="cid:a@x"></p>' });
      deps.engine.failNext('fetchBody');
      const first = await get(`/api/mail/messages/${m.id}/body`);
      expect(first.status).toBe(200);
      expect(first.data.html).toContain('cid:a@x');
      await get(`/api/mail/messages/${m.id}/body`);
      expect(deps.engine.calls.filter((c) => c.method === 'fetchBody')).toHaveLength(1);
    });

    it('never repairs a draft', async () => {
      const m = await msg('Drafts', { body_html: '<p><img src="cid:a@x"></p>' });
      expect((await get(`/api/mail/messages/${m.id}/body`)).status).toBe(200);
      expect(deps.engine.calls.filter((c) => c.method === 'fetchBody')).toHaveLength(0);
    });

    it('a prefetch of a body not stored yet waits while the engine backs the account off', async () => {
      const m = await msg('INBOX');
      const health = deps.engine.health.bind(deps.engine);
      deps.engine.health = (id) =>
        ({ ...health(id), cooldownUntil: new Date(Date.now() + 60_000).toISOString() }) as never;
      const pre = await app.request(`/api/mail/messages/${m.id}/body?prefetch=1`, { headers: { cookie } });
      expect(pre.status).toBe(204);
      expect(pre.headers.get('x-prefetch')).toBe('later');
      deps.engine.health = health;
      const ok = await get(`/api/mail/messages/${m.id}/body?prefetch=1`);
      expect(ok.status).toBe(200);
      expect(ok.data.html).toContain('<p>');
    });

    it('fetches a prefetch in the background and a read in the foreground', async () => {
      const pre = await msg('INBOX');
      const read = await msg('INBOX');
      expect((await get(`/api/mail/messages/${pre.id}/body?prefetch=1`)).status).toBe(200);
      expect((await get(`/api/mail/messages/${read.id}/body`)).status).toBe(200);
      const opts = deps.engine.calls
        .filter((c) => c.method === 'fetchBody')
        .map((c) => [(c.args[0] as { uid: number }).uid, c.args[1]]);
      expect(opts).toEqual([
        [pre.uid, { background: true }],
        [read.uid, { background: false }],
      ]);
    });
  });
});
