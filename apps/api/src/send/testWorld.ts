// The send side on a database, for tests that need its routes, the idempotency keys and the scheduled sender together.
// PGlite, or a real PostgreSQL when PLIMAIL_TEST_DATABASE_URL is set.
import { randomUUID } from 'node:crypto';
import { ScheduledSender } from '@plimail/smtp';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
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

// biome-ignore lint/suspicious/noExplicitAny: test bodies are read loosely
export type J = Record<string, any>;

export let t: TestDb;
export let deps: TestDeps;
export let app: ReturnType<typeof createTestApp>['app'];
export let sender: ScheduledSender;
export let cookie: string;
export let userId: string;
export let accountId: string;

/** Registers the hooks: a database for the file, an app and a user with one account for each test. */
export function useSendWorld(): void {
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
      await t.pool.query(
        'INSERT INTO folders (account_id, name, path, special_use) VALUES ($1, $2, $2, $3)',
        [accountId, path, use],
      );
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
}

export const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
export const json = async (r: Response): Promise<J> => (await r.json()) as J;
export const attach = (name: string) =>
  app.request('/api/mail/attachments', {
    method: 'POST',
    headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'text/plain', 'x-filename': name },
    body: Buffer.from(`content of ${name}`),
  });
export const upload = async (name = 'a.txt') => (await json(await attach(name))).id as string;
export const send = (files: string[], extra: J = {}, key?: string) =>
  call(
    'POST',
    '/api/mail/send',
    { accountId, to: ['x@example.test'], subject: 'S', body: 'hi', uploadedAttachments: files, ...extra },
    key ? { 'x-idempotency-key': key } : {},
  );
/** Saves a draft of these files, in place of `old`. */
export const save = async (files: string[], old?: J) => {
  const res = await call('POST', '/api/mail/draft', {
    accountId,
    subject: 'D',
    uploadedAttachments: files,
    ...(old ? { existingUid: old.uid, existingFolder: old.folder, existingAccountId: accountId } : {}),
  });
  expect(res.status).toBe(200);
  return { ...(await json(res)), accountId } as J;
};
export const kept = async () =>
  (
    await t.pool.query('SELECT id FROM mail_attachment_uploads WHERE user_id = $1 ORDER BY created_at', [
      userId,
    ])
  ).rows.map((r) => r.id as string);
export const status = async (id: string) => json(await call('GET', `/api/mail/send/${id}`));
/** The end of a held send, read as the apps read it. */
export const settled = async (id: string) => {
  for (;;) {
    const s = await status(id);
    if (s.status !== 'pending' && s.status !== 'sending') return s;
    await new Promise((r) => setTimeout(r, 5));
  }
};
export const NO_ANSWER = Object.assign(new Error('Connection closed'), {
  code: 'ECONNECTION',
  smtpStage: { mailFromSent: true, bodyStarted: true },
});
export const REFUSED = Object.assign(new Error('Message failed: 554 no'), { responseCode: 554 });

export const schedule = async (files: string[], extra: J = {}) => {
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
/** Makes a scheduled message due, and waits for what became of it. */
export const run = async (id: string) => {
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
