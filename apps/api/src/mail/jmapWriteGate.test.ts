// The read-only gate of JMAP accounts (mail/jmapWriteGate.ts) on a real schema, through the real routes: a
// write to a JMAP account is refused before its handler runs (nothing changes in the database, nothing reaches
// the engine), the same write to an IMAP account goes through.
import * as contract from '@plimail/contract';
import { JMAP_READ_ONLY_TEXT } from '@plimail/jmap';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mailRoutes } from '../routes/mail.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { JMAP_WRITE_ROUTES } from './jmapWriteGate.ts';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie = '';
let n = 0;
const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function account(owner: string, protocol: 'imap' | 'jmap'): Promise<{ id: string; message: string }> {
  const [a] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address, protocol) VALUES ($1, 'A', $2, $3) RETURNING id`,
    [owner, `a${++n}@example.org`, protocol],
  );
  await q(`INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'INBOX', 'INBOX', '/')`, [
    a.id,
  ]);
  const [m] = await q(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, is_read, thread_id)
     VALUES ($1, 1, 'INBOX', $2, 'S', 'x@example.org', now(), false, $3) RETURNING id`,
    [a.id, `<m${n}@x>`, `<m${n}@x>`],
  );
  return { id: a.id, message: m.id };
}

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { cookie, 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

let jmap: { id: string; message: string };
let imap: { id: string; message: string };

beforeAll(async () => {
  t = await createTestDb({ backend: 'pglite' });
});
afterAll(() => t.close());

beforeEach(async () => {
  await q('TRUNCATE users CASCADE');
  deps = createTestDeps({}, t.db);
  deps.engine.useDatabase(t.db);
  app = createTestApp(deps, { routes: [mailRoutes()] }).app;
  const [user] = await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [`g${++n}`]);
  deps.users.add(user.id);
  cookie = await loginCookie(deps, { userId: user.id });
  jmap = await account(user.id, 'jmap');
  imap = await account(user.id, 'imap');
});

const isRead = async (id: string) =>
  (await q('SELECT is_read FROM messages WHERE id = $1', [id]))[0]?.is_read;

describe('writes to a JMAP account', () => {
  it('refuses a flag change before the database or the engine see it; an IMAP one goes through', async () => {
    const res = await call('PATCH', `/api/mail/messages/${jmap.message}/read`, { read: true });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: JMAP_READ_ONLY_TEXT });
    expect(await isRead(jmap.message)).toBe(false);
    expect(deps.engine.calls.filter((c) => c.method === 'setFlags')).toEqual([]);
    const ok = await call('PATCH', `/api/mail/messages/${imap.message}/read`, { read: true });
    expect(ok.status).toBe(200);
    expect(await isRead(imap.message)).toBe(true);
  });

  it('refuses a batch that names one JMAP message among IMAP ones, whole', async () => {
    const res = await call('POST', '/api/mail/messages/bulk-read', {
      ids: [imap.message, jmap.message],
      read: true,
    });
    expect(res.status).toBe(400);
    expect(await isRead(imap.message)).toBe(false);
  });

  it('refuses deletes, moves, folder actions and conversations of a JMAP account', async () => {
    const jmapThread = (await q('SELECT thread_id FROM messages WHERE id = $1', [jmap.message]))[0].thread_id;
    const refused = [
      await call('DELETE', `/api/mail/messages/${jmap.message}`),
      await call('POST', '/api/mail/messages/bulk-move', { ids: [jmap.message], folder: 'Trash' }),
      await call('POST', '/api/mail/folders', { accountId: jmap.id, name: 'New' }),
      await call('POST', '/api/mail/folders/empty', { accountId: jmap.id, path: 'INBOX' }),
      await call('POST', '/api/mail/mark-all-read', { accountId: jmap.id, folder: 'INBOX' }),
      await call('POST', '/api/mail/threads/trash', { threads: [{ threadId: jmapThread, folder: 'INBOX' }] }),
    ];
    expect(refused.map((r) => r.status)).toEqual([400, 400, 400, 400, 400, 400]);
    expect(deps.engine.calls.map((c) => c.method).filter((m) => m !== 'start')).toEqual([]);
    expect((await q('SELECT count(*)::int AS n FROM messages'))[0].n).toBe(2);
  });

  it('judges a conversation by its own account: an IMAP one sharing a thread id with JMAP mail goes through', async () => {
    const shared = '<shared@x>';
    await q('UPDATE messages SET thread_id = $1', [shared]);
    const imapThread = { threadId: shared, folder: 'INBOX', accountId: imap.id };
    const ok = await call('POST', '/api/mail/threads/archive', { threads: [imapThread] });
    expect(ok.status).not.toBe(400);
    const jmapThread = { threadId: shared, folder: 'INBOX', accountId: jmap.id };
    const refused = await call('POST', '/api/mail/threads/archive', { threads: [imapThread, jmapThread] });
    expect(refused.status).toBe(400);
    // the unified inbox names no account: the conversation is everywhere, the JMAP copy refuses it
    const unified = await call('POST', '/api/mail/threads/archive', {
      threads: [{ threadId: shared, folder: 'INBOX' }],
    });
    expect(unified.status).toBe(400);
  });

  it('lets database-only actions through (category)', async () => {
    const res = await call('PATCH', `/api/mail/messages/${jmap.message}/category`, {
      category: 'newsletter',
    });
    expect(res.status).toBe(200);
  });
});

describe('JMAP_WRITE_ROUTES', () => {
  const routes = new Map<string, { responses: Record<number, unknown> }>();
  for (const v of Object.values(contract)) {
    if (Array.isArray(v)) for (const r of v) if (r && typeof r === 'object' && 'id' in r) routes.set(r.id, r);
  }
  it('names existing routes, each documenting the 400 it answers', () => {
    for (const id of Object.keys(JMAP_WRITE_ROUTES)) {
      const route = routes.get(id);
      expect(route, id).toBeDefined();
      expect(route?.responses[400], id).toBeDefined();
    }
  });
});
