// When an uploaded file leaves the 100 MB a user may keep waiting (specs/api/mail-send.md#mailsenduploadattachment):
// once the message that carries it is sent, not before, and never with a draft. Runs on
// PGlite, and on a real PostgreSQL when PLIMAIL_TEST_DATABASE_URL is set.
import { randomUUID } from 'node:crypto';
import { ScheduledSender } from '@plimail/smtp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { addUser } from '../calendar/testDb.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
  testAccountsDeps,
} from '../testing.ts';
import { engineMailbox } from './engineMailbox.ts';
import { PgSendStore } from './pgStore.ts';
import { scheduledMailer } from './scheduled.ts';
import { createSendServices } from './sending.ts';
import { accountsOf, sendStore } from './store.ts';
import { freeUploads, MAX_LIVE_BYTES } from './uploads.ts';

// biome-ignore lint/suspicious/noExplicitAny: test bodies are read loosely
type J = Record<string, any>;

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let sender: ScheduledSender;
let cookie: string;
let userId: string;
let accountId: string;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

beforeEach(async () => {
  deps = createTestDeps({}, t.db);
  const accounts = new PgAccountStore(t.db);
  deps.mailAccounts = { ...testAccountsDeps(), store: accounts } as never;
  const send = createSendServices({
    store: sendStore(accountsOf(accounts), new PgSendStore(t.db)),
    mailbox: engineMailbox(deps.engine),
    smtp: deps.smtp.connect,
    key: TEST_ENCRYPTION_KEY,
    push: () => {},
    log: deps.log,
    db: t.db,
    later: () => {},
  });
  deps.send = send;
  sender = new ScheduledSender({
    ...send.deliver,
    db: t.db,
    key: TEST_ENCRYPTION_KEY,
    mailer: scheduledMailer(send, deps.log),
    changed: () => {},
    push: async () => {},
  });
  ({ app } = createTestApp(deps));
  userId = await addUser(t.db, `ana-${randomUUID().slice(0, 8)}`);
  deps.users.add(userId);
  cookie = await loginCookie(deps, { userId });
  const account = await accounts.insert(userId, {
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
  accountId = account.id;
  await deps.engine.start(accountId);
  for (const [path, use] of [
    ['INBOX', null],
    ['Sent', '\\Sent'],
    ['Drafts', '\\Drafts'],
  ] as const) {
    await t.pool.query('INSERT INTO folders (account_id, name, path, special_use) VALUES ($1, $2, $2, $3)', [
      accountId,
      path,
      use,
    ]);
    deps.engine.seed(accountId, path, { messageId: '<seed@x>' });
  }
  // The fake engine stands in for IMAP; a stored copy keeps its Message-ID as a server's would.
  const e = deps.engine;
  const append = e.append.bind(e);
  Object.assign(e, {
    append: async (a: string, f: string, raw: Uint8Array, flags: string[]) => {
      const uid = await append(a, f, raw, flags);
      const m = e.messages(a, f).find((x) => x.uid === uid);
      const text = Buffer.from(raw).toString('latin1');
      if (m) {
        m.messageId = /^Message-ID:\s*(<[^>]+>)/im.exec(text)?.[1] ?? null;
      }
      return uid;
    },
  });
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const json = async (r: Response): Promise<J> => (await r.json()) as J;
const attach = (name: string) =>
  app.request('/api/mail/attachments', {
    method: 'POST',
    headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'text/plain', 'x-filename': name },
    body: Buffer.from(`content of ${name}`),
  });
const upload = async (name = 'a.txt') => (await json(await attach(name))).id as string;
const send = (files: string[], extra: J = {}, key?: string) =>
  call(
    'POST',
    '/api/mail/send',
    { accountId, to: ['x@example.test'], subject: 'S', body: 'hi', uploadedAttachments: files, ...extra },
    key ? { 'x-idempotency-key': key } : {},
  );
/** Saves a draft of these files, in place of `old`. */
const save = async (files: string[], old?: J) => {
  const res = await call('POST', '/api/mail/draft', {
    accountId,
    subject: 'D',
    uploadedAttachments: files,
    ...(old ? { existingUid: old.uid, existingFolder: old.folder, existingAccountId: accountId } : {}),
  });
  expect(res.status).toBe(200);
  return { ...(await json(res)), accountId } as J;
};
const kept = async () =>
  (
    await t.pool.query('SELECT id FROM mail_attachment_uploads WHERE user_id = $1 ORDER BY created_at', [
      userId,
    ])
  ).rows.map((r) => r.id as string);
const status = async (id: string) => json(await call('GET', `/api/mail/send/${id}`));
/** The end of a held send, read as the apps read it. */
const settled = async (id: string) => {
  for (;;) {
    const s = await status(id);
    if (s.status !== 'pending' && s.status !== 'sending') return s;
    await new Promise((r) => setTimeout(r, 5));
  }
};
const NO_ANSWER = Object.assign(new Error('Connection closed'), {
  code: 'ECONNECTION',
  smtpStage: { mailFromSent: true, bodyStarted: true },
});
const REFUSED = Object.assign(new Error('Message failed: 554 no'), { responseCode: 554 });

describe('the files of a message sent', () => {
  it('leave with it, and its retry still gets the first answer', async () => {
    const [file, other] = [await upload(), await upload('other.txt')];
    const key = randomUUID();
    const first = await send([file], {}, key);
    expect(first.status).toBe(200);
    expect(await kept()).toEqual([other]);
    const again = await send([file], {}, key);
    expect([again.status, await again.json()]).toEqual([200, await first.json()]);
    expect(deps.smtp.sent).toHaveLength(1);
    // another message that names it is told, and nothing of it goes out
    expect((await send([file], {}, randomUUID())).status).toBe(404);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('stay when the server refused it, and when nobody knows whether it left', async () => {
    const file = await upload();
    deps.smtp.failWith = REFUSED;
    expect((await send([file], {}, randomUUID())).status).toBe(500);
    expect(await kept()).toEqual([file]);
    deps.smtp.failWith = NO_ANSWER;
    const key = randomUUID();
    expect((await json(await send([file], {}, key))).code).toBe('check_sent');
    expect(await kept()).toEqual([file]);
    expect((await json(await send([file], {}, key))).code).toBe('check_sent');
    deps.smtp.failWith = null;
    expect((await send([file], {}, randomUUID())).status).toBe(200);
    expect(await kept()).toEqual([]);
  });

  it('stay while it is held and once it is undone, and leave when it does', async () => {
    const file = await upload();
    const held = await json(await send([file], { undoSeconds: 30 }, randomUUID()));
    expect(await kept()).toEqual([file]);
    expect((await json(await call('POST', `/api/mail/send/${held.pendingId}/cancel`, {}))).cancelled).toBe(
      true,
    );
    expect(await kept()).toEqual([file]);
    const key = randomUUID();
    const back = await json(await send([file], { undoSeconds: 30 }, key));
    await call('POST', `/api/mail/send/${back.pendingId}/now`, {});
    expect((await settled(back.pendingId)).status).toBe('sent');
    expect(await kept()).toEqual([]);
    expect((await send([file], { undoSeconds: 30 }, key)).status).toBe(200);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('are there after an undo that won over the send, and only then', async () => {
    const ends = new Set<boolean>();
    for (let i = 0; i < 24; i++) {
      const before = deps.smtp.sent.length;
      const file = await upload();
      const { pendingId } = await json(await send([file], { undoSeconds: 30 }, randomUUID()));
      const now = () => call('POST', `/api/mail/send/${pendingId}/now`, {});
      const undo = () => call('POST', `/api/mail/send/${pendingId}/cancel`, {});
      const both = i % 2 ? [now(), undo()] : [undo(), now()];
      const undone = (await json((await Promise.all(both))[i % 2 ? 1 : 0] as Response)).cancelled as boolean;
      ends.add(undone);
      expect((await settled(pendingId)).status).toBe(undone ? 'cancelled' : 'sent');
      expect(deps.smtp.sent.length - before).toBe(undone ? 0 : 1);
      expect(await kept()).toEqual(undone ? [file] : []);
      if (undone) await call('DELETE', `/api/mail/attachments/${file}`);
    }
    expect(ends.size).toBe(2);
  });

  it('never turn a retry that crosses the send into a lost file or a second message', async () => {
    for (let i = 0; i < 6; i++) {
      const before = deps.smtp.sent.length;
      const file = await upload();
      const key = randomUUID();
      const answers = await Promise.all(Array.from({ length: 4 }, () => send([file], {}, key)));
      expect(answers.map((r) => r.status).filter((s) => s !== 200 && s !== 409)).toEqual([]);
      expect(deps.smtp.sent.length - before).toBe(1);
    }
  });
});

describe('the files of a draft', () => {
  const pointer = (d: J) => ({ uid: d.uid, folder: d.folder, accountId });
  const discard = async (d: J) =>
    expect(
      (await call('DELETE', `/api/mail/draft/${d.uid}?accountId=${accountId}&folder=${d.folder}`)).status,
    ).toBe(200);

  it('still serve a composer left open on it, once another device saved over it', async () => {
    const file = await upload();
    const phone = await save([file]);
    await save([await upload()], phone);
    const own = await save([file], phone);
    expect((await send([file], { draft: pointer(own) })).status).toBe(200);
  });

  it('still serve a held send that is undone after its draft was taken back elsewhere', async () => {
    const file = await upload();
    const draft = await save([file]);
    const held = await json(await send([file], { draft: pointer(draft), undoSeconds: 30 }, randomUUID()));
    const elsewhere = await save([await upload()], draft);
    await discard(elsewhere);
    expect((await json(await call('POST', `/api/mail/send/${held.pendingId}/cancel`, {}))).cancelled).toBe(
      true,
    );
    expect((await send([file], {}, randomUUID())).status).toBe(200);
  });

  it('still serve its double, once one of the two is deleted', async () => {
    const file = await upload();
    const [one, two] = [await save([file]), await save([file])];
    await discard(one);
    const next = await save([file], two);
    expect((await send([file], { draft: pointer(next) })).status).toBe(200);
    expect(await kept()).toEqual([]);
  });
});

describe('the files of a scheduled message', () => {
  const schedule = async (files: string[], extra: J = {}) => {
    const body = {
      accountId,
      to: ['x@example.test'],
      subject: 'Later',
      body: 'hi',
      clientKey: randomUUID(),
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
      uploadedAttachments: files,
      ...extra,
    };
    const create = () => call('POST', '/api/mail/scheduled', body);
    const res = await create();
    expect(res.status).toBe(201);
    return { id: (await json(res)).id as string, create };
  };
  const run = async (id: string) => {
    await t.pool.query("UPDATE scheduled_messages SET due_at = now() - interval '1 second' WHERE id = $1", [
      id,
    ]);
    await sender.tick();
    for (;;) {
      const { rows } = await t.pool.query('SELECT status FROM scheduled_messages WHERE id = $1', [id]);
      if (rows[0].status !== 'scheduled' && rows[0].status !== 'sending') return rows[0].status as string;
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  it('stay until it is sent, and its retry still gets the first answer', async () => {
    const file = await upload();
    const draft = await save([file]);
    const { id, create } = await schedule([file], {
      draft: { uid: draft.uid, folder: draft.folder, accountId },
    });
    expect(await kept()).toEqual([file]);
    expect(await run(id)).toBe('sent');
    await expect.poll(kept).toEqual([]);
    const again = await create();
    expect([again.status, await again.json()]).toMatchObject([200, { id, status: 'sent' }]);
    expect(deps.smtp.sent).toHaveLength(1);
  });

  it('stay when it may have left, until the user says it did', async () => {
    const file = await upload();
    const { id } = await schedule([file]);
    deps.smtp.failWith = NO_ANSWER;
    expect(await run(id)).toBe('uncertain');
    expect(await kept()).toEqual([file]);
    expect((await call('POST', `/api/mail/scheduled/${id}/mark-sent`, {})).status).toBe(200);
    expect(await kept()).toEqual([]);
  });
});

describe('the 100 MB', () => {
  it('say what fills them and when room comes back, which sending does', async () => {
    const file = await upload();
    await t.pool.query('UPDATE mail_attachment_uploads SET size = $2 WHERE id = $1', [file, MAX_LIVE_BYTES]);
    const full = await attach('b.txt');
    expect(full.status).toBe(413);
    expect(await json(full)).toMatchObject({
      code: 'attachment_storage_full',
      error: expect.stringMatching(/100 MB.*sent.*remove.*24 hours/),
    });
    await t.pool.query('UPDATE mail_attachment_uploads SET size = 1 WHERE id = $1', [file]);
    expect((await send([file])).status).toBe(200);
    expect((await attach('b.txt')).status).toBe(201);
  });

  it('are freed of the user’s own files only', async () => {
    const file = await upload();
    await freeUploads(t.db, await addUser(t.db, `bob-${randomUUID().slice(0, 8)}`), [file, 'nope']);
    expect(await kept()).toEqual([file]);
  });
});
