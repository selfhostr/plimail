// Pin and mute on PGlite with the real schema (specs/api/mail-actions.md#mailpinmessage, #mailmutethread): the
// flags on the message rows, the ownership rules, and that a mute made here is the `mutedThreads` entry of
// Réglages > Notifications and really stops the alert of a new mail of the thread.
import type { EngineEvent } from '@plimail/contract';
import { PushStore } from '@plimail/push';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MUTED_THREADS_MAX } from '../auth/preferences.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { muteAwareMapper } from '../ws/mapEvent.ts';
import { mailRoutes } from './mail.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'content-type': 'application/json' };

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie = '';
let userId = '';
let acc = '';
let n = 0;

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function addUser(): Promise<string> {
  const [row] = await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [`p${++n}`]);
  deps.users.add(row.id);
  return row.id;
}

async function addAccount(owner: string): Promise<string> {
  const [row] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Work', $2) RETURNING id`,
    [owner, `w${++n}@example.org`],
  );
  await q(
    `INSERT INTO folders (account_id, name, path, delimiter, total_count, unread_count)
     VALUES ($1, 'INBOX', 'INBOX', '/', 9, 9)`,
    [row.id],
  );
  return row.id;
}

async function addMessage(accountId: string, subject: string, threadId: string | null = null) {
  const [row] = await q(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, thread_id, is_deleted)
     VALUES ($1, $2::bigint, 'INBOX', $3, $4, 'a@x.example', now() + make_interval(mins => $2::int), $5, false)
     RETURNING id`,
    [accountId, ++n, `<m${n}@x>`, subject, threadId],
  );
  return row.id as string;
}

const call = (method: string, path: string, body?: unknown, as = cookie) =>
  app.request(path, {
    method,
    headers: { cookie: as, ...XRW },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** The JSON body of an answer, loosely typed as these tests read single fields of it. */
const json = async (res: Response) => (await res.json()) as Record<string, any>;

const rows = async (path: string) => {
  const res = await call('GET', path);
  expect(res.status).toBe(200);
  return ((await res.json()) as { messages: Record<string, any>[] }).messages;
};

const prefs = async (id = userId) =>
  (await q('SELECT preferences FROM users WHERE id = $1', [id]))[0].preferences as Record<string, any>;

let first = '';
let second = '';
let alone = '';

beforeAll(async () => {
  t = await createTestDb({ backend: 'pglite' });
});
afterAll(() => t.close());

beforeEach(async () => {
  deps = createTestDeps({}, t.db);
  deps.engine.useDatabase(t.db);
  app = createTestApp(deps, { routes: [mailRoutes()] }).app;
  userId = await addUser();
  cookie = await loginCookie(deps, { userId });
  acc = await addAccount(userId);
  first = await addMessage(acc, 'Plan', 'thread-1');
  second = await addMessage(acc, 'Re: Plan', 'thread-1');
  alone = await addMessage(acc, 'Lunch');
});

describe('mail.pinMessage', () => {
  it('pins and unpins, and every read of the message says so', async () => {
    const res = await call('PATCH', `/api/mail/messages/${alone}/pin`, { pinned: true });
    expect([res.status, await res.json()]).toEqual([200, { ok: true, pinned: true }]);

    const flat = await rows(`/api/mail/messages?accountId=${acc}`);
    expect(Object.fromEntries(flat.map((m) => [m.id, m.is_pinned]))).toEqual({
      [alone]: true,
      [first]: false,
      [second]: false,
    });
    const threaded = await rows(`/api/mail/messages?accountId=${acc}&threaded=true`);
    expect(threaded.find((m) => m.id === alone)?.is_pinned).toBe(true);
    expect(threaded.find((m) => m.thread_id === 'thread-1')?.is_pinned).toBe(false);
    const one = await json(await call('GET', `/api/mail/messages/${alone}`));
    expect(one.is_pinned).toBe(true);

    const back = await call('PATCH', `/api/mail/messages/${alone}/pin`, { pinned: false });
    expect(await back.json()).toEqual({ ok: true, pinned: false });
    expect((await json(await call('GET', `/api/mail/messages/${alone}`))).is_pinned).toBe(false);
  });

  it('is 404 for a message of another user, and writes nothing', async () => {
    const other = await addUser();
    const theirs = await addMessage(await addAccount(other), 'Theirs');
    const res = await call('PATCH', `/api/mail/messages/${theirs}/pin`, { pinned: true });
    expect([res.status, (await json(res)).error]).toEqual([404, 'Message not found']);
    expect(
      (await q('SELECT count(*)::int AS n FROM message_pins WHERE message_id = $1', [theirs]))[0].n,
    ).toBe(0);
  });

  it('is 404 for a deleted message and 400 for a bad id or body', async () => {
    await q('UPDATE messages SET is_deleted = true WHERE id = $1', [alone]);
    expect((await call('PATCH', `/api/mail/messages/${alone}/pin`, { pinned: true })).status).toBe(404);
    expect((await call('PATCH', '/api/mail/messages/nope/pin', { pinned: true })).status).toBe(400);
    expect((await call('PATCH', `/api/mail/messages/${first}/pin`, { pinned: 'yes' })).status).toBe(400);
  });
});

describe('mail.muteThread', () => {
  it('lists the thread in mutedThreads, as Réglages > Notifications does, and marks its rows', async () => {
    const res = await call('PATCH', '/api/mail/threads/thread-1/mute', { muted: true });
    expect([res.status, await res.json()]).toEqual([200, { ok: true, muted: true }]);
    expect((await prefs()).mutedThreads).toEqual([{ id: 'thread-1', subject: 'Plan' }]);

    const flat = await rows(`/api/mail/messages?accountId=${acc}`);
    expect(Object.fromEntries(flat.map((m) => [m.id, m.is_muted]))).toEqual({
      [first]: true,
      [second]: true,
      [alone]: false,
    });
    const threaded = await rows(`/api/mail/messages?accountId=${acc}&threaded=true`);
    expect(threaded.find((m) => m.thread_id === 'thread-1')?.is_muted).toBe(true);
    const thread = await rows('/api/mail/thread?id=thread-1');
    expect(thread.map((m) => m.is_muted)).toEqual([true, true]);
    expect((await json(await call('GET', `/api/mail/messages/${first}`))).is_muted).toBe(true);

    // Muting twice is one entry; the other preferences are kept.
    await q(`UPDATE users SET preferences = preferences || '{"theme":"dark"}' WHERE id = $1`, [userId]);
    await call('PATCH', '/api/mail/threads/thread-1/mute', { muted: true });
    const now = await prefs();
    expect([now.mutedThreads.length, now.theme]).toEqual([1, 'dark']);
  });

  it('shows a thread muted in the settings, and unmuting here empties that list', async () => {
    await q(`UPDATE users SET preferences = $2::jsonb WHERE id = $1`, [
      userId,
      JSON.stringify({ mutedThreads: [{ id: alone, subject: 'Muted in settings' }] }),
    ]);
    expect((await rows(`/api/mail/messages?accountId=${acc}`)).find((m) => m.id === alone)?.is_muted).toBe(
      true,
    );
    const res = await call('PATCH', `/api/mail/threads/${alone}/mute`, { muted: false });
    expect(await res.json()).toEqual({ ok: true, muted: false });
    expect((await prefs()).mutedThreads).toEqual([]);
  });

  it('really stops the alert of a new mail of the thread (the rules the push and the socket read)', async () => {
    const preview = (id: string) => ({
      id,
      accountId: acc,
      folder: 'INBOX',
      subject: 's',
      fromName: 'A',
      fromEmail: 'a@x.example',
    });
    const event: EngineEvent = {
      type: 'new_messages',
      accountId: acc,
      folder: 'INBOX',
      messages: [preview(second), preview(alone)],
      count: 2,
      alertMessages: [preview(second), preview(alone)],
      alertCount: 2,
    };
    const store = new PushStore(t.db);
    const map = muteAwareMapper({ find: async () => ({ notifications_muted: false }) as never }, store);
    expect(await map(userId, event)).toMatchObject({ alertCount: 2 });
    await call('PATCH', '/api/mail/threads/thread-1/mute', { muted: true });
    const muted = await map(userId, event);
    expect(muted).toMatchObject({ alertCount: 1, alertMessages: [{ id: alone }], count: 2 });
    await call('PATCH', '/api/mail/threads/thread-1/mute', { muted: false });
    expect(await map(userId, event)).toMatchObject({ alertCount: 2 });
  });

  it('is 404 for a thread of another user, and never lists it', async () => {
    const other = await addUser();
    await addMessage(await addAccount(other), 'Theirs', 'their-thread');
    const res = await call('PATCH', '/api/mail/threads/their-thread/mute', { muted: true });
    expect([res.status, (await json(res)).error]).toEqual([404, 'Thread not found']);
    expect((await prefs()).mutedThreads ?? []).toEqual([]);
    // Another user's unmute of a thread the caller never muted is as unknown.
    expect((await call('PATCH', '/api/mail/threads/their-thread/mute', { muted: false })).status).toBe(404);
    // Their own mute is not touched by the caller's.
    await q(
      `UPDATE users SET preferences = '{"mutedThreads":[{"id":"their-thread","subject":"x"}]}' WHERE id = $1`,
      [other],
    );
    await call('PATCH', '/api/mail/threads/thread-1/mute', { muted: true });
    expect((await prefs(other)).mutedThreads).toEqual([{ id: 'their-thread', subject: 'x' }]);
  });

  it('can unmute a listed thread whose mail is gone, and is 400 for a bad body', async () => {
    await q(
      `UPDATE users SET preferences = '{"mutedThreads":[{"id":"old","subject":"Old"}]}' WHERE id = $1`,
      [userId],
    );
    expect((await call('PATCH', '/api/mail/threads/old/mute', { muted: false })).status).toBe(200);
    expect((await prefs()).mutedThreads).toEqual([]);
    expect((await call('PATCH', '/api/mail/threads/thread-1/mute', { muted: 1 })).status).toBe(400);
  });

  it('is 409 when the list is full, as the preferences cap it', async () => {
    const full = Array.from({ length: MUTED_THREADS_MAX }, (_, i) => ({ id: `t${i}`, subject: '' }));
    await q('UPDATE users SET preferences = $2::jsonb WHERE id = $1', [
      userId,
      JSON.stringify({ mutedThreads: full }),
    ]);
    const res = await call('PATCH', '/api/mail/threads/thread-1/mute', { muted: true });
    expect([res.status, (await json(res)).error]).toEqual([409, 'Too many muted threads']);
    expect((await prefs()).mutedThreads).toHaveLength(MUTED_THREADS_MAX);
  });
});
