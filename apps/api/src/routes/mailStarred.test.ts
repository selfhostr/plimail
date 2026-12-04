// The starred filter of mail.listMessages (`starredOnly=true`, specs/api/mail-read.md#maillistmessages), the
// "flagged" list of the mobile apps: one account and the unified INBOX, flat and threaded, offset and cursor
// pages, alone and with the other filters. PGlite with the real schema.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { mailRoutes } from './mail.ts';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie = '';
let n = 0;

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function addAccount(owner: string): Promise<string> {
  const [row] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Work', $2) RETURNING id`,
    [owner, `w${++n}@example.org`],
  );
  await q(
    `INSERT INTO folders (account_id, name, path, delimiter, total_count, unread_count)
     VALUES ($1, 'INBOX', 'INBOX', '/', 99, 99)`,
    [row.id],
  );
  return row.id;
}

type Row = {
  starred?: boolean;
  read?: boolean;
  thread?: string;
  deleted?: boolean;
  folder?: string;
  messageId?: string;
};

async function addFolder(accountId: string, path: string, specialUse: string | null = null) {
  const name = path.split('/').at(-1);
  await q(
    `INSERT INTO folders (account_id, name, path, delimiter, special_use) VALUES ($1, $2, $3, '/', $4)`,
    [accountId, name, path, specialUse],
  );
}

async function addMessage(accountId: string, r: Row = {}): Promise<string> {
  const id = ++n;
  const [row] = await q(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, is_read, is_starred,
       is_deleted, thread_id)
     VALUES ($1, $2::bigint, $9, $3, $4, 'a@x.example', now() - make_interval(mins => $2::int), $5, $6, $7,
       $8)
     RETURNING id`,
    [
      accountId,
      id,
      r.messageId ?? `<m${id}@x>`,
      `Subject ${id}`,
      r.read ?? false,
      r.starred ?? false,
      r.deleted ?? false,
      r.thread ?? null,
      r.folder ?? 'INBOX',
    ],
  );
  return row.id as string;
}

const get = async (path: string) => {
  const res = await app.request(path, { headers: { cookie, 'X-Requested-With': 'Plimail' } });
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, any>;
};
const idsOf = (list: Record<string, any>) => list.messages.map((m: any) => m.id);

let acc = '';
let other = '';
const s: string[] = []; // starred rows, newest first

beforeAll(async () => {
  t = await createTestDb({ backend: 'pglite' });
});
afterAll(() => t.close());

beforeEach(async () => {
  await q('TRUNCATE users CASCADE');
  s.length = 0;
  deps = createTestDeps({}, t.db);
  deps.engine.useDatabase(t.db);
  app = createTestApp(deps, { routes: [mailRoutes()] }).app;
  const [user] = await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [`s${++n}`]);
  deps.users.add(user.id);
  cookie = await loginCookie(deps, { userId: user.id });
  acc = await addAccount(user.id);
  other = await addAccount(user.id);
  // Inserted newest first: each message is a minute older than the one before.
  s.push(await addMessage(acc, { starred: true }));
  await addMessage(acc);
  s.push(await addMessage(other, { starred: true, read: true }));
  await addMessage(acc, { read: true });
  s.push(await addMessage(acc, { starred: true, read: true, thread: 'T' }));
  await addMessage(acc, { thread: 'T' });
  s.push(await addMessage(other, { starred: true }));
  await addMessage(acc, { starred: true, deleted: true });
});

describe('mail.listMessages starredOnly', () => {
  it('keeps the starred rows of one account and counts them as total (no folder counter for it)', async () => {
    const list = await get(`/api/mail/messages?accountId=${acc}&starredOnly=true`);
    expect(idsOf(list)).toEqual([s[0], s[2]]);
    expect(list.total).toBe(2);
    expect(list.messages.every((m: any) => m.is_starred === true)).toBe(true);
    // Without it, or with another value, the list and its total are the usual ones.
    expect((await get(`/api/mail/messages?accountId=${acc}`)).total).toBe(99);
    expect((await get(`/api/mail/messages?accountId=${acc}&starredOnly=1`)).messages).toHaveLength(5);
  });

  it('works on the unified INBOX, with unreadOnly, and threaded', async () => {
    const unified = await get('/api/mail/messages?starredOnly=true');
    expect([idsOf(unified), unified.total]).toEqual([s, 4]);
    const unread = await get('/api/mail/messages?starredOnly=true&unreadOnly=true');
    expect([idsOf(unread), unread.total]).toEqual([[s[0], s[3]], 2]);
    const threaded = await get('/api/mail/messages?starredOnly=true&threaded=true');
    expect(threaded.threaded).toBe(true);
    expect([idsOf(threaded), threaded.total]).toEqual([s, 4]);
    // The thread row is its newest starred message; the unstarred reply is not listed.
    expect(threaded.messages[2]).toMatchObject({ thread_id: 'T', message_count: 2, is_starred: true });
  });

  it('pages with offset and with the cursor, flat and threaded', async () => {
    for (const threaded of [false, true]) {
      const base = `/api/mail/messages?starredOnly=true&limit=3${threaded ? '&threaded=true' : ''}`;
      const first = await get(base);
      expect(idsOf(first)).toEqual(s.slice(0, 3));
      expect(first.nextCursor).toEqual(expect.any(String));
      const next = await get(`${base}&cursor=${encodeURIComponent(first.nextCursor)}`);
      expect([idsOf(next), next.nextCursor, next.total]).toEqual([[s[3]], null, 4]);
      expect(idsOf(await get(`${base}&offset=3`))).toEqual([s[3]]);
    }
  });
});

describe('mail.listMessages starredOnly without a folder (the Suivis list)', () => {
  it('lists the starred mail of every folder but Trash and Junk, of one account or of all', async () => {
    await addFolder(acc, 'Archive', '\\Archive');
    await addFolder(acc, 'Projects/2026');
    await addFolder(acc, 'Trash', '\\Trash');
    await addFolder(other, 'Spam');
    const archived = await addMessage(acc, { starred: true, folder: 'Archive' });
    const project = await addMessage(acc, { starred: true, folder: 'Projects/2026' });
    await addMessage(acc, { starred: true, folder: 'Trash' });
    await addMessage(other, { starred: true, folder: 'Spam' });
    await addMessage(acc, { folder: 'Archive' });

    const one = await get(`/api/mail/messages?accountId=${acc}&starredOnly=true`);
    expect([idsOf(one), one.total]).toEqual([[s[0], s[2], archived, project], 4]);
    const all = await get('/api/mail/messages?starredOnly=true');
    expect([idsOf(all), all.total]).toEqual([[...s, archived, project], 6]);
    const threaded = await get('/api/mail/messages?starredOnly=true&threaded=true');
    expect(idsOf(threaded)).toEqual([...s, archived, project]);
    // A folder named keeps the list to it, as before.
    expect(idsOf(await get(`/api/mail/messages?accountId=${acc}&folder=Archive&starredOnly=true`))).toEqual([
      archived,
    ]);
    expect(idsOf(await get(`/api/mail/messages?accountId=${acc}&folder=INBOX&starredOnly=true`))).toEqual([
      s[0],
      s[2],
    ]);
    // Without starredOnly, no folder still means the INBOX.
    expect(idsOf(await get(`/api/mail/messages?accountId=${acc}`))).not.toContain(archived);
  });

  it('lists a Gmail message once, from its own folder, else from All Mail, never from Starred', async () => {
    await addFolder(acc, '[Gmail]/All Mail', '\\All');
    await addFolder(acc, '[Gmail]/Starred', '\\Flagged');
    const copies = async (messageId: string, folders: string[]) => {
      const ids: string[] = [];
      for (const folder of folders) ids.push(await addMessage(acc, { starred: true, folder, messageId }));
      return ids;
    };
    const [inInbox] = await copies('<g1@x>', ['INBOX', '[Gmail]/All Mail', '[Gmail]/Starred']);
    const [inAllMail] = await copies('<g2@x>', ['[Gmail]/All Mail', '[Gmail]/Starred']);
    const [onlyStarred] = await copies('<g3@x>', ['[Gmail]/Starred']);
    const list = await get(`/api/mail/messages?accountId=${acc}&starredOnly=true`);
    expect(idsOf(list)).toEqual([s[0], s[2], inInbox, inAllMail, onlyStarred]);
    expect(list.total).toBe(5);
  });
});
