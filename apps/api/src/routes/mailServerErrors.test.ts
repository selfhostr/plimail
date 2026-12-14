// Server errors seen in production (2026-12-14): a message without a Message-ID could not be trashed, and an
// attachment read answered a bare 500 when the mail server was unreachable or the message had moved. Real
// rows (PGlite) and the fake engine; answers are checked against the contract.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUser } from '../calendar/testDb.ts';
import { NotFoundError } from '../fakeEngine.ts';
import { MailRuntime } from '../mail/context.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { mailRoutes } from './mail.ts';

const XRW = { 'X-Requested-With': 'Plimail' };

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie: string;
let accountId: string;

beforeEach(async () => {
  t = await createTestDb();
  deps = createTestDeps({}, t.db);
  ({ app } = createTestApp(deps, { routes: [mailRoutes(new MailRuntime())] }));
  const userId = await addUser(t.db, 'ana');
  deps.users.add(userId);
  cookie = await loginCookie(deps, { userId });
  const [row] = (
    await t.pool.query(
      'INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, $2, $3) RETURNING id',
      [userId, 'Work', 'w@example.org'],
    )
  ).rows;
  accountId = row.id;
  for (const [name, use] of [
    ['INBOX', null],
    ['Trash', '\\Trash'],
  ] as const) {
    await t.pool.query(
      'INSERT INTO folders (account_id, name, path, delimiter, special_use) VALUES ($1, $2, $2, $3, $4)',
      [accountId, name, '/', use],
    );
    deps.engine.addFolder(accountId, name);
  }
});
afterEach(async () => {
  await t.close();
});

async function row(messageId: string | null, attachments: unknown[] = []) {
  const uid = deps.engine.seed(accountId, 'INBOX', {
    messageId,
    parts: { '2': { content: new Uint8Array([1, 2, 3]), contentType: 'application/pdf', filename: 'a.pdf' } },
  });
  const [r] = (
    await t.pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, subject, from_email, date, attachments)
       VALUES ($1, 'INBOX', $2, $3, 'Backup', 'root@pve.local', '2026-12-14T02:00:00Z', $4) RETURNING id`,
      [accountId, uid, messageId, JSON.stringify(attachments)],
    )
  ).rows;
  return { id: r.id as string, uid };
}

const send = (path: string, method = 'GET', body?: unknown) =>
  app.request(path, {
    method,
    headers: { cookie, ...XRW, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const moves = () => deps.engine.calls.filter((c) => c.method === 'move');

describe('trashing a message that has no Message-ID', () => {
  it('moves it to Trash with the evidence that names it', async () => {
    const { id } = await row(null);
    const res = await send(`/api/mail/messages/${id}`, 'DELETE');
    expect(res.status).toBe(200);
    const [refs] = (moves()[0]?.args ?? []) as [Array<{ messageId: string | null; fallback?: unknown }>];
    expect(refs?.[0]?.fallback).toMatchObject({ from: 'root@pve.local', subject: 'Backup' });
    const rows = (await t.pool.query('SELECT folder FROM messages WHERE id <> $1', [id])).rows;
    expect(rows).toEqual([{ folder: 'Trash' }]);
  });

  it('bulk delete moves it too, instead of failing it as an IMAP error', async () => {
    const a = await row(null);
    const b = await row('with-id@example.org');
    const res = await send('/api/mail/messages/bulk-delete', 'POST', { ids: [a.id, b.id] });
    expect(await res.json()).toMatchObject({ ok: true, failed: [] });
  });
});

describe('reading an attachment', () => {
  const att = [{ part: '2', filename: 'a.pdf', type: 'application/pdf', size: 3 }];

  it('answers 503 when the mail server cannot be reached', async () => {
    const { id } = await row('m1@example.org', att);
    deps.engine.readPartWindow = async () => {
      throw Object.assign(new Error('getaddrinfo EAI_AGAIN mail.example.org'), { code: 'EAI_AGAIN' });
    };
    const res = await send(`/api/mail/messages/${id}/attachments/2`);
    expect(res.status).toBe(503);
  });

  it('answers 404 when the message left the folder', async () => {
    const { id } = await row('m2@example.org', att);
    deps.engine.readPartWindow = async () => {
      throw new NotFoundError('no message at UID 1 in INBOX');
    };
    const res = await send(`/api/mail/messages/${id}/attachments/2`);
    expect(res.status).toBe(404);
  });
});
