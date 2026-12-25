// Attachments uploaded once and named by id (specs/api/mail-send.md#mailsenduploadattachment): the upload, the
// 25 MB, the owner-only ids, and the id in a send, a draft and a scheduled send. Answers are checked against
// the contract (createTestApp validates responses).
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { addUser } from '../calendar/testDb.ts';
import { engineMailbox } from '../send/engineMailbox.ts';
import { PgSendStore } from '../send/pgStore.ts';
import { createSendServices } from '../send/sending.ts';
import { accountsOf, sendStore } from '../send/store.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
  testAccountsDeps,
} from '../testing.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const MB = 1024 * 1024;

// biome-ignore lint/suspicious/noExplicitAny: test bodies are read loosely
type J = Record<string, any>;

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie: string;
let userId: string;
let accountId: string;

beforeEach(async () => {
  t = await createTestDb();
  deps = createTestDeps({}, t.db);
  ({ app } = createTestApp(deps));
  userId = await addUser(t.db, 'ana');
  deps.users.add(userId);
  cookie = await loginCookie(deps, { userId });
  const a = await deps.mailAccounts.store.insert(userId, {
    name: 'Ana',
    sender_name: null,
    email_address: 'ana@example.test',
    color: '#000000',
    icon: null,
    protocol: 'imap',
    imap_host: 'imap.example.test',
    imap_port: 993,
    imap_tls: true,
    imap_skip_tls_verify: false,
    smtp_host: 'smtp.example.test',
    smtp_port: 587,
    smtp_tls: 'STARTTLS',
    auth_user: 'ana',
    auth_pass: 'secret',
    smtp_auth_user: null,
    smtp_auth_pass: null,
    signature: null,
    signature_enabled: false,
  });
  accountId = a.id;
  deps.sendTables.addFolders(accountId);
  for (const folder of ['INBOX', 'Sent', 'Drafts']) {
    await deps.engine
      .start(accountId)
      .then(() => deps.engine.seed(accountId, folder, { messageId: '<seed@x>' }));
  }
});
afterEach(() => t.close());

const as = (
  who: string,
  method: string,
  path: string,
  init: { body?: string | Uint8Array; headers?: Record<string, string> } = {},
) =>
  app.request(path, {
    method,
    headers: { cookie: who, ...(method === 'GET' ? {} : XRW), ...init.headers },
    body: init.body,
  });
const upload = (name: string, data: Buffer | string, type = 'application/pdf', who = cookie) =>
  as(who, 'POST', '/api/mail/attachments', {
    body: typeof data === 'string' ? Buffer.from(data) : data,
    headers: { 'content-type': type, 'x-filename': encodeURIComponent(name) },
  });
const post = (path: string, body: unknown, who = cookie) =>
  as(who, 'POST', path, { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const json = async (r: Response): Promise<J> => (await r.json()) as J;
const sentFiles = () =>
  (deps.smtp.sent.at(-1)?.mail.attachments ?? []) as Array<{
    filename: string;
    contentType: string;
    content: Buffer;
  }>;

describe('mailSend.uploadAttachment', () => {
  it('keeps the file and answers its id, name, type, size and expiry', async () => {
    const res = await upload('Plan été.pdf', 'hello');
    expect(res.status).toBe(201);
    const up = await json(res);
    expect(up).toMatchObject({ filename: 'Plan été.pdf', contentType: 'application/pdf', size: 5 });
    expect(Date.parse(up.expiresAt) - Date.now()).toBeGreaterThan(23 * 3_600_000);
    const [row] = (
      await t.pool.query('SELECT data, user_id FROM mail_attachment_uploads WHERE id = $1', [up.id])
    ).rows;
    expect(Buffer.from(row.data).toString()).toBe('hello');
    expect(row.user_id).toBe(userId);
  });

  it('refuses a missing or unsafe name, an empty body, a signed-out request and a file over 25 MB', async () => {
    expect(
      (
        await as(cookie, 'POST', '/api/mail/attachments', {
          body: 'x',
          headers: { 'content-type': 'text/plain' },
        })
      ).status,
    ).toBe(400);
    for (const bad of ['a/b.txt', 'a\\b.txt', 'a\nb.txt', 'x'.repeat(201), '  ']) {
      const res = await upload(bad, 'x');
      expect({ bad, status: res.status }).toEqual({ bad, status: 400 });
      expect(await json(res)).toEqual({ error: 'Invalid attachment filename' });
    }
    expect((await upload('a.txt', '')).status).toBe(415);
    expect(
      (await app.request('/api/mail/attachments', { method: 'POST', headers: XRW, body: 'x' })).status,
    ).toBe(401);
    const big = await upload('big.bin', Buffer.alloc(25 * MB + 1));
    expect(big.status).toBe(413);
    expect(await json(big)).toEqual({ error: 'Attachment too large', maxBytes: 26_214_400 });
    expect((await upload('five.bin', Buffer.alloc(5 * MB))).status).toBe(201);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM mail_attachment_uploads')).rows[0].n).toBe(1);
  });

  it('turns an odd content type into octet-stream, and stops at 60 uploads a minute', async () => {
    const odd = await json(await upload('a.bin', 'x', 'not a type'));
    expect(odd.contentType).toBe('application/octet-stream');
    for (let i = 0; i < 59; i++) expect((await upload(`f${i}.txt`, 'x', 'text/plain')).status).toBe(201);
    const limited = await upload('late.txt', 'x', 'text/plain');
    expect(limited.status).toBe(429);
    expect((await json(limited)).code).toBe('rate_limited');
  });

  it('keeps at most 100 MB per user, and sweeps what expired', async () => {
    // Four files of 25 MB by their recorded size (the check reads the sizes, not the bytes).
    for (let i = 0; i < 4; i++) {
      await t.pool.query(
        `INSERT INTO mail_attachment_uploads (user_id, filename, content_type, size, data, expires_at)
         VALUES ($1, $2, 'application/octet-stream', 26214400, 'x', now() + interval '1 hour')`,
        [userId, `b${i}.bin`],
      );
    }
    const full = await upload('one-more.bin', 'x');
    expect(full.status).toBe(413);
    expect(await json(full)).toMatchObject({ code: 'attachment_storage_full' });
    await t.pool.query("UPDATE mail_attachment_uploads SET expires_at = now() - interval '1 minute'");
    expect((await upload('after.txt', 'x')).status).toBe(201);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM mail_attachment_uploads')).rows[0].n).toBe(1);
  });

  it('holds the 100 MB when uploads arrive together', async () => {
    // 3000 bytes left; six uploads of 1000 bytes at once: three fit, three are refused.
    for (const size of [26214400, 26214400, 26214400, 26214400 - 3000]) {
      await t.pool.query(
        `INSERT INTO mail_attachment_uploads (user_id, filename, content_type, size, data, expires_at)
         VALUES ($1, 'b.bin', 'application/octet-stream', $2, 'x', now() + interval '1 hour')`,
        [userId, size],
      );
    }
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, i) => upload(`p${i}.bin`, Buffer.alloc(1000))),
    );
    expect(answers.map((r) => r.status).sort()).toEqual([201, 201, 201, 413, 413, 413]);
    const { rows } = await t.pool.query(
      'SELECT COALESCE(SUM(size), 0)::bigint AS bytes FROM mail_attachment_uploads WHERE user_id = $1',
      [userId],
    );
    expect(Number(rows[0].bytes)).toBe(4 * 26214400);
  });
});

describe('mailSend.deleteAttachment', () => {
  it('removes the user’s file; another user’s is not found and stays', async () => {
    const up = await json(await upload('a.txt', 'x', 'text/plain'));
    const bobId = await addUser(t.db, 'bob');
    deps.users.add(bobId);
    const bob = await loginCookie(deps, { userId: bobId });
    const other = await as(bob, 'DELETE', `/api/mail/attachments/${up.id}`);
    expect(other.status).toBe(404);
    expect(await json(other)).toEqual({ error: 'Attachment not found' });
    expect((await t.pool.query('SELECT 1 FROM mail_attachment_uploads')).rows).toHaveLength(1);
    expect(await json(await as(cookie, 'DELETE', `/api/mail/attachments/${up.id}`))).toEqual({ ok: true });
    expect((await as(cookie, 'DELETE', `/api/mail/attachments/${up.id}`)).status).toBe(404);
    expect((await as(cookie, 'DELETE', '/api/mail/attachments/not-a-uuid')).status).toBe(404);
  });
});

describe('uploadedAttachments', () => {
  it('goes out with the message, next to the files sent in the body, and the file stays for the next use', async () => {
    const a = await json(await upload('report.pdf', 'PDFDATA', 'application/pdf'));
    const res = await post('/api/mail/send', {
      accountId,
      to: ['x@example.test'],
      body: 'hi',
      attachments: [{ filename: 'inline.txt', content: Buffer.from('inline').toString('base64') }],
      uploadedAttachments: [a.id, a.id],
    });
    expect(res.status).toBe(200);
    expect(sentFiles().map((f) => f.filename)).toEqual(['inline.txt', 'report.pdf']);
    const sent = sentFiles()[1] as { content: Buffer; contentType: string };
    expect(Buffer.from(sent.content).toString()).toBe('PDFDATA');
    expect(sent.contentType).toBe('application/pdf');
    expect(
      (await t.pool.query('SELECT 1 FROM mail_attachment_uploads WHERE id = $1', [a.id])).rows,
    ).toHaveLength(1);
  });

  it('is 404 for a file that is not the user’s, expired or unknown, and nothing is sent', async () => {
    const bobId = await addUser(t.db, 'bob');
    deps.users.add(bobId);
    const bob = await loginCookie(deps, { userId: bobId });
    const theirs = await json(await upload('b.txt', 'x', 'text/plain', bob));
    for (const id of [theirs.id, randomUUID(), 'nope']) {
      const res = await post('/api/mail/send', {
        accountId,
        to: ['x@example.test'],
        uploadedAttachments: [id],
      });
      expect({ id, status: res.status, body: await json(res) }).toEqual({
        id,
        status: 404,
        body: { error: 'Attachment not found' },
      });
    }
    const mine = await json(await upload('m.txt', 'x', 'text/plain'));
    await t.pool.query(
      "UPDATE mail_attachment_uploads SET expires_at = now() - interval '1 second' WHERE id = $1",
      [mine.id],
    );
    expect(
      (await post('/api/mail/send', { accountId, to: ['x@example.test'], uploadedAttachments: [mine.id] }))
        .status,
    ).toBe(404);
    expect(deps.smtp.sent).toHaveLength(0);
  });

  it('counts in the 25 MB with the other files', async () => {
    const [{ id }] = (
      await t.pool.query(
        `INSERT INTO mail_attachment_uploads (user_id, filename, content_type, size, data, expires_at)
         VALUES ($1, 'a.bin', 'application/octet-stream', 20971520, 'x', now() + interval '1 hour') RETURNING id`,
        [userId],
      )
    ).rows;
    const res = await post('/api/mail/send', {
      accountId,
      to: ['x@example.test'],
      attachments: [{ filename: 'b.bin', content: Buffer.alloc(6 * MB).toString('base64') }],
      uploadedAttachments: [id],
    });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: 'Total attachment size exceeds 25 MB' });
    expect(deps.smtp.sent).toHaveLength(0);
  });

  it('saves into a draft with more than 5 files, and a draft without uploads keeps its 5 files limit', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++)
      ids.push((await json(await upload(`f${i}.txt`, `data${i}`, 'text/plain'))).id);
    const res = await post('/api/mail/draft', { accountId, subject: 'D', uploadedAttachments: ids });
    expect(res.status).toBe(200);
    const saved = deps.engine.messages(accountId, 'Drafts').at(-1);
    const raw = Buffer.from(saved?.raw ?? '').toString('latin1');
    for (let i = 0; i < 6; i++) expect(raw).toContain(`f${i}.txt`);
    const six = Array.from({ length: 6 }, (_, i) => ({ filename: `g${i}.txt`, contentBase64: 'eA==' }));
    const refused = await post('/api/mail/draft', { accountId, attachments: six });
    expect(refused.status).toBe(400);
    expect(await json(refused)).toEqual({ error: 'attachments: 5 files max' });
  });

  it('saves a draft whose pictures were uploaded as if they were in its text', async () => {
    const png = Buffer.from('89504e470d0a1a0a00', 'hex');
    const up = await json(await upload('image', png, 'image/png'));
    expect(up.inline).toBe(true);
    const save = (body: string, extra: object = {}) =>
      post('/api/mail/draft', { accountId, subject: 'D', bodyIsHtml: true, body, ...extra });
    const saved = () =>
      Buffer.from(deps.engine.messages(accountId, 'Drafts').at(-1)?.raw ?? '')
        .toString('latin1')
        // What differs between two builds of the same message.
        .replace(/[0-9a-f]{16}@|<[^>]+@[^>]+>|--_[\w-]+|boundary="[^"]+"|Date:.*/g, '');
    expect((await save(`<p>a<img src="data:image/png;base64,${png.toString('base64')}"></p>`)).status).toBe(
      200,
    );
    const whole = saved();
    expect(whole).toContain(png.toString('base64'));
    const res = await save(`<p>a<img src="upload:${up.id}"></p>`, { inlineUploads: [up.id] });
    expect(res.status).toBe(200);
    expect(saved()).toBe(whole);
  });

  it('refuses a picture that is not one, not the user’s or gone, and more than 25 MB of them', async () => {
    const bobId = await addUser(t.db, 'bob');
    deps.users.add(bobId);
    const theirs = await json(
      await upload('image', 'x', 'image/png', await loginCookie(deps, { userId: bobId })),
    );
    const pdf = await json(await upload('a.pdf', 'x'));
    expect(pdf.inline).toBeUndefined();
    const before = deps.engine.messages(accountId, 'Drafts').length;
    for (const id of [theirs.id, pdf.id, randomUUID(), 'nope']) {
      const res = await post('/api/mail/draft', {
        accountId,
        bodyIsHtml: true,
        body: `<img src="upload:${id}">`,
        inlineUploads: [id],
      });
      expect({ id, status: res.status }).toEqual({ id, status: 404 });
    }
    const big = await json(await upload('image', Buffer.alloc(5 * MB, 1), 'image/png'));
    const many = await post('/api/mail/draft', {
      accountId,
      bodyIsHtml: true,
      body: `<img src="upload:${big.id}">`.repeat(6),
      inlineUploads: [big.id],
    });
    expect(many.status).toBe(400);
    expect(deps.engine.messages(accountId, 'Drafts')).toHaveLength(before);
  });

  it('is carried by a scheduled send', async () => {
    // Scheduled sends live in Postgres: the account and the send store are the real ones for this one.
    const d = createTestDeps({}, t.db);
    const accounts = new PgAccountStore(t.db);
    d.mailAccounts = { ...testAccountsDeps(), store: accounts } as never;
    d.send = createSendServices({
      store: sendStore(accountsOf(accounts), new PgSendStore(t.db)),
      mailbox: engineMailbox(d.engine),
      smtp: d.smtp.connect,
      key: TEST_ENCRYPTION_KEY,
      push: () => {},
      log: d.log,
      db: t.db,
      later: () => {},
    });
    d.users.add(userId);
    const acc = await accounts.insert(userId, {
      name: 'Ana',
      sender_name: null,
      email_address: 'sched@example.test',
      color: '#000000',
      icon: null,
      protocol: 'imap',
      imap_host: 'imap.example.test',
      imap_port: 993,
      imap_tls: true,
      imap_skip_tls_verify: false,
      smtp_host: 'smtp.example.test',
      smtp_port: 587,
      smtp_tls: 'STARTTLS',
      auth_user: 'ana',
      auth_pass: 'secret',
      smtp_auth_user: null,
      smtp_auth_pass: null,
      signature: null,
      signature_enabled: false,
    });
    const { app: sched } = createTestApp(d);
    const c = await loginCookie(d, { userId });
    const a = await json(await upload('later.txt', 'LATER', 'text/plain'));
    const body = (uploaded: string[]) => ({
      accountId: acc.id,
      to: ['x@example.test'],
      clientKey: randomUUID(),
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
      uploadedAttachments: uploaded,
    });
    const send = (b: unknown) =>
      sched.request('/api/mail/scheduled', {
        method: 'POST',
        headers: { cookie: c, ...XRW, 'content-type': 'application/json' },
        body: JSON.stringify(b),
      });
    const res = await send(body([a.id]));
    expect({ status: res.status, body: await json(res.clone()) }).toMatchObject({ status: 201 });
    const id = (await json(res)).id as string;
    const got = await sched.request(`/api/mail/scheduled/${id}/attachments/0`, { headers: { cookie: c } });
    expect(got.status).toBe(200);
    expect(await got.text()).toBe('LATER');
    expect((await send(body([randomUUID()]))).status).toBe(404);
  });
});

describe('mailSend.saveDraft forwardedAttachments', () => {
  it('keeps the parts of the original message in the saved draft', async () => {
    const raw = Buffer.from('Message-ID: <fw@x>\r\nSubject: Old\r\n\r\nbody\r\n');
    const uid = deps.engine.seed(accountId, 'INBOX', { messageId: '<fw@x>', raw });
    const row = deps.sendTables.addMessage(accountId, {
      uid,
      message_id: '<fw@x>',
      subject: 'Old',
      attachments: [{ partId: '2', filename: 'orig.txt', size: 4 }],
    });
    const e = deps.engine as unknown as Record<string, unknown>;
    e.fetchParts = async (_ref: unknown, ids: string[]) =>
      ids.map((partId) => ({
        partId,
        contentType: 'text/plain',
        filename: 'orig.txt',
        data: Buffer.from('part'),
      }));
    const res = await post('/api/mail/draft', {
      accountId,
      subject: 'Fwd',
      forwardedAttachments: [{ messageId: row.id, part: '2' }],
    });
    expect(res.status).toBe(200);
    const drafts = deps.engine.messages(accountId, 'Drafts');
    expect(Buffer.from(drafts.at(-1)?.raw ?? '').toString('latin1')).toContain('orig.txt');
    const unknown = await post('/api/mail/draft', {
      accountId,
      forwardedAttachments: [{ messageId: randomUUID(), part: '2' }],
    });
    expect(unknown.status).toBe(404);
    expect(await json(unknown)).toEqual({ error: 'Forwarded message not found' });
    const bad = await post('/api/mail/draft', {
      accountId,
      forwardedAttachments: [{ messageId: 'x', part: '2' }],
    });
    expect(bad.status).toBe(400);
  });
});
