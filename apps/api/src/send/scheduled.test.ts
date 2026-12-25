// Scheduled sending, error and guard paths of the routes over a real database (PGlite, or the lab
// server when PLIMAIL_TEST_DATABASE_URL is set). The happy path against Mailpit is in
// test/mail-send.pg.test.ts. Every answer is checked against the contract by createTestApp.
import { randomUUID } from 'node:crypto';
import { createLogger, encrypt } from '@plimail/core';
import { ScheduledSender } from '@plimail/smtp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { engineMailbox } from './engineMailbox.ts';
import { PgSendStore } from './pgStore.ts';
import { scheduledMailer } from './scheduled.ts';
import { createSendServices } from './sending.ts';
import { accountsOf, sendStore } from './store.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
// biome-ignore lint/suspicious/noExplicitAny: test bodies are read loosely
type J = Record<string, any>;

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let accounts: PgAccountStore;
let userA = '';
let userB = '';
let cookieA = '';
let cookieB = '';
let accountId = '';

const call = (cookie: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { cookie, ...XRW, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
const a = (method: string, path: string, body?: unknown) => call(cookieA, method, path, body);
const json = async (r: Response | Promise<Response>): Promise<J> => (await r).json() as Promise<J>;

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
async function schedule(extra: Record<string, unknown> = {}): Promise<string> {
  const res = await a('POST', '/api/mail/scheduled', {
    accountId,
    to: ['rcpt@example.test'],
    subject: 'later',
    body: 'text',
    sendAt: inAnHour(),
    clientKey: randomUUID(),
    ...extra,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as J).id;
}
const setRow = (id: string, set: string, values: unknown[] = []) =>
  t.pool.query(`UPDATE scheduled_messages SET ${set} WHERE id = $1`, [id, ...values]);

beforeAll(async () => {
  t = await createTestDb();
  const log = createLogger({ logLevel: 'silent' });
  deps = createTestDeps({}, t.db);
  accounts = new PgAccountStore(t.db);
  const store = sendStore(accountsOf(accounts), new PgSendStore(t.db));
  deps.send = createSendServices({
    store,
    mailbox: engineMailbox(deps.engine),
    smtp: deps.smtp.connect,
    key: TEST_ENCRYPTION_KEY,
    push: (userId, event) => deps.hub.send(userId, event),
    log,
    db: t.db,
    later: () => {},
  });
  ({ app } = createTestApp(deps));
  const mk = async (name: string) =>
    (await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [name]))
      .rows[0].id as string;
  userA = await mk('sched-a');
  userB = await mk('sched-b');
  deps.users.add(userA);
  deps.users.add(userB);
  cookieA = await loginCookie(deps, { userId: userA });
  cookieB = await loginCookie(deps, { userId: userB });
  const acc = await accounts.insert(userA, {
    name: 'A',
    sender_name: null,
    email_address: 'a@example.test',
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
    auth_user: 'a',
    auth_pass: encrypt('pw', TEST_ENCRYPTION_KEY) as string,
    smtp_auth_user: null,
    smtp_auth_pass: null,
    signature: null,
    signature_enabled: false,
  });
  accountId = acc.id;
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.pool.query('DELETE FROM scheduled_messages');
  await t.pool.query('UPDATE email_accounts SET enabled = true, sync_error_code = NULL WHERE id = $1', [
    accountId,
  ]);
});

describe('creating', () => {
  it('needs a UUID clientKey, and says so before anything else is checked', async () => {
    const res = await a('POST', '/api/mail/scheduled', {
      accountId,
      to: ['r@example.test'],
      sendAt: inAnHour(),
      clientKey: 'nope',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'clientKey must be a UUID' });
  });

  it('refuses a time under a minute away or over 366 days away, with the server clock', async () => {
    const base = { accountId, to: ['r@example.test'], subject: 's' };
    const soon = await a('POST', '/api/mail/scheduled', {
      ...base,
      sendAt: new Date(Date.now() + 10_000).toISOString(),
      clientKey: randomUUID(),
    });
    expect(soon.status).toBe(400);
    expect(await soon.json()).toMatchObject({ code: 'too_soon', serverNow: expect.any(String) });
    const far = await a('POST', '/api/mail/scheduled', {
      ...base,
      sendAt: new Date(Date.now() + 400 * 86_400_000).toISOString(),
      clientKey: randomUUID(),
    });
    expect(far.status).toBe(400);
    expect(await far.json()).toMatchObject({ code: 'too_far' });
    const junk = await a('POST', '/api/mail/scheduled', {
      ...base,
      sendAt: 'tomorrow-ish',
      clientKey: randomUUID(),
    });
    expect(await junk.json()).toEqual({ error: 'sendAt must be a date and time' });
  });

  it('stores nothing for another user’s account or a disabled one', async () => {
    const other = await call(cookieB, 'POST', '/api/mail/scheduled', {
      accountId,
      to: ['r@example.test'],
      sendAt: inAnHour(),
      clientKey: randomUUID(),
    });
    expect(other.status).toBe(404);
    await t.pool.query('UPDATE email_accounts SET enabled = false WHERE id = $1', [accountId]);
    const off = await a('POST', '/api/mail/scheduled', {
      accountId,
      to: ['r@example.test'],
      sendAt: inAnHour(),
      clientKey: randomUUID(),
    });
    expect(off.status).toBe(404);
    expect((await t.pool.query('SELECT 1 FROM scheduled_messages')).rows).toHaveLength(0);
  });

  it('forwards a whole message as message/rfc822, fetched now and stored, and 404s one that is not the user’s', async () => {
    const raw = new TextEncoder().encode('Message-ID: <old@x>\r\nSubject: Old news\r\n\r\nbody\r\n');
    const uid = deps.engine.seed(accountId, 'INBOX', { messageId: '<old@x>', raw });
    const [mine] = (
      await t.pool.query(
        `INSERT INTO messages (account_id, folder, uid, message_id, subject) VALUES ($1, 'INBOX', $2, '<old@x>', 'Old news') RETURNING id`,
        [accountId, uid],
      )
    ).rows as Array<{ id: string }>;
    const id = await schedule({ forwardedAttachments: [{ messageId: mine?.id, part: 'rfc822' }] });
    const detail = await json(a('GET', `/api/mail/scheduled/${id}`));
    expect(detail.summary).toMatchObject({ attachmentCount: 1 });
    const file = await a('GET', `/api/mail/scheduled/${id}/attachments/0`);
    expect(file.headers.get('content-type')).toMatch(/^message\/rfc822/);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(raw);
    // User B, from an account of B's own, names A's message: 404, nothing fetched or stored.
    const accB = await accounts.insert(userB, {
      name: 'B',
      sender_name: null,
      email_address: 'b@example.test',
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
      auth_user: 'b',
      auth_pass: encrypt('pw', TEST_ENCRYPTION_KEY) as string,
      smtp_auth_user: null,
      smtp_auth_pass: null,
      signature: null,
      signature_enabled: false,
    });
    const before = deps.engine.calls.filter((c) => c.method === 'fetchRaw').length;
    const other = await call(cookieB, 'POST', '/api/mail/scheduled', {
      accountId: accB.id,
      to: ['r@example.test'],
      sendAt: inAnHour(),
      clientKey: randomUUID(),
      forwardedAttachments: [{ messageId: mine?.id, part: 'rfc822' }],
    });
    expect([other.status, await other.json()]).toEqual([404, { error: 'Forwarded message not found' }]);
    expect(deps.engine.calls.filter((c) => c.method === 'fetchRaw')).toHaveLength(before);
    expect((await t.pool.query('SELECT 1 FROM scheduled_messages')).rows).toHaveLength(1);
    await t.pool.query('DELETE FROM messages WHERE id = $1', [mine?.id]);
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [accB.id]);
  });

  it('answers the same clientKey with the same message instead of storing a second one', async () => {
    const clientKey = randomUUID();
    const id = await schedule({ clientKey });
    const again = await a('POST', '/api/mail/scheduled', {
      accountId,
      to: ['Rcpt <RCPT@example.test>'],
      subject: 'later',
      body: 'text',
      sendAt: inAnHour(),
      clientKey,
    });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id, status: 'scheduled' });
    expect((await t.pool.query('SELECT 1 FROM scheduled_messages')).rows).toHaveLength(1);
  });

  it('stops at 100 pending messages per user with too_many', async () => {
    const id = await schedule();
    const row = (await t.pool.query('SELECT * FROM scheduled_messages WHERE id = $1', [id])).rows[0];
    await t.pool.query(
      `INSERT INTO scheduled_messages (id, user_id, account_id, client_key, status, send_at, due_at, version,
         payload_bytes, attachment_bytes, payload_enc, summary_enc, created_at, updated_at)
       SELECT gen_random_uuid(), $1, $2, gen_random_uuid(), 'scheduled', $3, $3, 1, 1, 0, $4, $5, now() - interval '5 minutes', now()
       FROM generate_series(1, 99)`,
      [userA, accountId, row.send_at, row.payload_enc, row.summary_enc],
    );
    const res = await a('POST', '/api/mail/scheduled', {
      accountId,
      to: ['r@example.test'],
      sendAt: inAnHour(),
      clientKey: randomUUID(),
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: 'too_many' });
  });
});

describe('ownership', () => {
  it('shows another user a 404 on every action, and changes nothing', async () => {
    const id = await schedule();
    const before = (await t.pool.query('SELECT status, version FROM scheduled_messages WHERE id = $1', [id]))
      .rows;
    for (const [method, path, body] of [
      ['GET', `/api/mail/scheduled/${id}`],
      ['POST', `/api/mail/scheduled/${id}/cancel`],
      ['POST', `/api/mail/scheduled/${id}/hold`, {}],
      ['POST', `/api/mail/scheduled/${id}/send-now`, {}],
      ['DELETE', `/api/mail/scheduled/${id}`],
    ] as const) {
      const res = await call(cookieB, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(
      (await t.pool.query('SELECT status, version FROM scheduled_messages WHERE id = $1', [id])).rows,
    ).toEqual(before);
  });

  it('answers 404, not an error, for an id that is not a UUID', async () => {
    expect((await a('GET', '/api/mail/scheduled/not-a-uuid')).status).toBe(404);
    expect((await a('DELETE', '/api/mail/scheduled/not-a-uuid')).status).toBe(404);
  });
});

describe('confirmations before a message that may already have gone out', () => {
  it('send-now on an uncertain message asks first, and goes with confirm: true', async () => {
    const id = await schedule();
    await setRow(id, "status = 'uncertain'");
    const ask = await a('POST', `/api/mail/scheduled/${id}/send-now`, {});
    expect(ask.status).toBe(409);
    expect(await ask.json()).toMatchObject({ code: 'confirm_uncertain' });
    expect(
      (await t.pool.query('SELECT status FROM scheduled_messages WHERE id = $1', [id])).rows[0].status,
    ).toBe('uncertain');
    const go = await a('POST', `/api/mail/scheduled/${id}/send-now`, { confirm: true });
    expect(go.status).toBe(200);
    expect(
      (await t.pool.query('SELECT status FROM scheduled_messages WHERE id = $1', [id])).rows[0].status,
    ).toBe('scheduled');
  });

  it('send-anyway only works on an uncertain message and only with confirm: true', async () => {
    const id = await schedule();
    const notUncertain = await a('POST', `/api/mail/scheduled/${id}/send-anyway`, { confirm: true });
    expect(notUncertain.status).toBe(409);
    expect(await notUncertain.json()).toMatchObject({ status: 'scheduled' });
    await setRow(id, "status = 'uncertain', smtp_started_at = now()");
    const ask = await a('POST', `/api/mail/scheduled/${id}/send-anyway`, {});
    expect(await ask.json()).toMatchObject({ code: 'confirm_uncertain' });
    const go = await a('POST', `/api/mail/scheduled/${id}/send-anyway`, { confirm: true });
    expect(go.status).toBe(200);
    const row = (
      await t.pool.query('SELECT status, smtp_started_at FROM scheduled_messages WHERE id = $1', [id])
    ).rows[0];
    expect(row).toMatchObject({ status: 'scheduled', smtp_started_at: null });
  });

  it('resuming a message paused by a backup restore asks first', async () => {
    const id = await schedule();
    await setRow(id, "status = 'paused', pause_reason = 'restored'");
    const ask = await a('POST', `/api/mail/scheduled/${id}/resume`, {});
    expect(ask.status).toBe(409);
    expect(await ask.json()).toMatchObject({ code: 'confirm_restored' });
    expect((await a('POST', `/api/mail/scheduled/${id}/resume`, { confirm: true })).status).toBe(200);
  });

  it('mark-sent only applies to an uncertain message and drops its content', async () => {
    const id = await schedule();
    expect((await a('POST', `/api/mail/scheduled/${id}/mark-sent`, {})).status).toBe(409);
    await setRow(id, "status = 'uncertain'");
    expect(await json(a('POST', `/api/mail/scheduled/${id}/mark-sent`, {}))).toEqual({ status: 'sent' });
    const row = (
      await t.pool.query('SELECT status, payload_enc, summary_enc FROM scheduled_messages WHERE id = $1', [
        id,
      ])
    ).rows[0];
    expect(row).toMatchObject({ status: 'sent', payload_enc: null, summary_enc: null });
  });
});

describe('resume after an account problem', () => {
  it('refuses while the account is off, then while it needs a new sign-in', async () => {
    const id = await schedule();
    await setRow(id, "status = 'paused', pause_reason = 'needs_reauth'");
    await t.pool.query('UPDATE email_accounts SET enabled = false WHERE id = $1', [accountId]);
    const off = await a('POST', `/api/mail/scheduled/${id}/resume`, {});
    expect(off.status).toBe(409);
    expect(await off.json()).toMatchObject({ code: 'account_disabled' });
    await t.pool.query(
      "UPDATE email_accounts SET enabled = true, sync_error_code = 'oauth_reauth' WHERE id = $1",
      [accountId],
    );
    expect(await json(a('POST', `/api/mail/scheduled/${id}/resume`, {}))).toMatchObject({
      code: 'needs_reauth',
    });
    await t.pool.query('UPDATE email_accounts SET sync_error_code = NULL WHERE id = $1', [accountId]);
    expect((await a('POST', `/api/mail/scheduled/${id}/resume`, {})).status).toBe(200);
  });

  it('only resumes a paused or failed message', async () => {
    const id = await schedule();
    const res = await a('POST', `/api/mail/scheduled/${id}/resume`, {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ status: 'scheduled' });
  });
});

describe('cancel, restore, delete', () => {
  it('restores a cancelled message, paused when its time already passed', async () => {
    const id = await schedule();
    expect(await json(a('POST', `/api/mail/scheduled/${id}/cancel`))).toMatchObject({ status: 'cancelled' });
    await setRow(id, "send_at = now() - interval '1 hour', due_at = now() - interval '1 hour'");
    expect(await json(a('POST', `/api/mail/scheduled/${id}/restore`))).toMatchObject({
      status: 'paused',
      pauseReason: 'user',
    });
  });

  it('refuses a restore once the undo window has closed, and a restore of a live message', async () => {
    const id = await schedule();
    expect((await a('POST', `/api/mail/scheduled/${id}/restore`)).status).toBe(409);
    await a('POST', `/api/mail/scheduled/${id}/cancel`);
    await setRow(id, "purge_after = now() - interval '1 second'");
    const late = await a('POST', `/api/mail/scheduled/${id}/restore`);
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ status: 'cancelled' });
  });

  it('cancelling twice is still a success, a sent message cannot be cancelled', async () => {
    const id = await schedule();
    await a('POST', `/api/mail/scheduled/${id}/cancel`);
    expect((await a('POST', `/api/mail/scheduled/${id}/cancel`)).status).toBe(200);
    await setRow(id, "status = 'sent'");
    expect((await a('POST', `/api/mail/scheduled/${id}/cancel`)).status).toBe(409);
  });

  it('never deletes a message the sender is sending', async () => {
    const id = await schedule();
    await setRow(id, "status = 'sending'");
    const res = await a('DELETE', `/api/mail/scheduled/${id}`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ status: 'sending' });
    expect((await t.pool.query('SELECT 1 FROM scheduled_messages WHERE id = $1', [id])).rows).toHaveLength(1);
  });
});

describe('send-now undo', () => {
  it('rejects a forged or missing undo token', async () => {
    const id = await schedule();
    for (const undoToken of [undefined, 'garbage', Buffer.from('x').toString('base64url')]) {
      const res = await a('POST', `/api/mail/scheduled/${id}/send-now/undo`, { undoToken });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'undo_expired' });
    }
  });

  it('a second send-now inside the delay of the first is refused so the first undo stands', async () => {
    const id = await schedule();
    const first = await a('POST', `/api/mail/scheduled/${id}/send-now`, {});
    expect(first.status).toBe(200);
    const second = await a('POST', `/api/mail/scheduled/${id}/send-now`, {});
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: 'sending_now' });
  });

  it('refuses a malformed editToken', async () => {
    const id = await schedule();
    const res = await a('POST', `/api/mail/scheduled/${id}/send-now`, { editToken: 'x' });
    expect(res.status).toBe(400);
  });
});

describe('a mail server that takes minutes to accept a message', () => {
  it('holds the place of nobody else: another user’s message goes out meanwhile', async () => {
    const log = createLogger({ logLevel: 'silent' });
    let accept: () => void = () => {};
    const left: string[] = [];
    const send = createSendServices({
      store: sendStore(accountsOf(accounts), new PgSendStore(t.db)),
      mailbox: engineMailbox(deps.engine),
      smtp: async () => async (mail, on) => {
        const subject = String(mail.subject);
        // The whole wait of the standard is asked for a message a person sent.
        expect(on?.answerTimeoutMs).toBe(10 * 60_000);
        on?.onBodySent?.();
        if (subject === 'slow') await new Promise<void>((r) => (accept = r));
        left.push(subject);
        return { rejected: [] } as never;
      },
      key: TEST_ENCRYPTION_KEY,
      push: () => {},
      log,
      db: t.db,
      later: () => {},
    });
    const sender = new ScheduledSender({
      ...send.deliver,
      db: t.db,
      key: TEST_ENCRYPTION_KEY,
      mailer: scheduledMailer(send, log),
      changed: () => {},
      push: async () => {},
      later: () => {},
      maxInFlight: 1,
    });
    const { rows } = await t.pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, smtp_host, smtp_port, auth_user, auth_pass)
       SELECT $1, name, 'b@example.test', smtp_host, smtp_port, auth_user, auth_pass FROM email_accounts WHERE id = $2
       RETURNING id`,
      [userB, accountId],
    );
    const slow = await schedule({ subject: 'slow' });
    const res = await call(cookieB, 'POST', '/api/mail/scheduled', {
      accountId: rows[0].id,
      to: ['rcpt@example.test'],
      subject: 'quick',
      body: 'text',
      sendAt: inAnHour(),
      clientKey: randomUUID(),
    });
    expect(res.status).toBe(201);
    await t.pool.query("UPDATE scheduled_messages SET due_at = now() - interval '2 seconds' WHERE id = $1", [
      slow,
    ]);
    await t.pool.query("UPDATE scheduled_messages SET due_at = now() - interval '1 second' WHERE id <> $1", [
      slow,
    ]);
    await sender.tick();
    await expect
      .poll(async () => {
        await sender.tick();
        return left;
      })
      .toEqual(['quick']);
    accept();
    await sender.idle();
    expect(left).toEqual(['quick', 'slow']);
    const done = await t.pool.query('SELECT status FROM scheduled_messages');
    expect(done.rows.map((r) => r.status)).toEqual(['sent', 'sent']);
    await t.pool.query('DELETE FROM email_accounts WHERE id = $1', [rows[0].id]);
  });
});
