// A seal (specs/api/mail-sender-verified.md) must be written on every real path that sends a mail of this instance:
// the plain send, the send held for the undo window (and not for a cancelled one), and the scheduled send. Over a real
// database (PGlite, or the lab server), through the routes and the scheduler, with the fake SMTP of the test deps.
import { randomUUID } from 'node:crypto';
import { createLogger, encrypt } from '@plimail/core';
import { addressHash } from '@plimail/mime';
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
import { createSendServices, type SendServices } from './sending.ts';
import { accountsOf, sendStore } from './store.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const RCPT = 'rcpt@example.test';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let send: SendServices;
let sender: ScheduledSender;
let cookie = '';
let accountId = '';
let userId = '';

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { cookie, ...XRW, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
const seals = async () =>
  (await t.pool.query('SELECT message_id, recipients, user_id FROM sent_seals ORDER BY created_at')).rows as {
    message_id: string;
    recipients: string[];
    user_id: string;
  }[];
const messageIdOf = (mail: unknown) =>
  String((mail as { messageId?: string }).messageId ?? '').replace(/^<|>$/g, '');

beforeAll(async () => {
  t = await createTestDb();
  const log = createLogger({ logLevel: 'silent' });
  deps = createTestDeps({}, t.db);
  (deps.mailAccounts as { store: unknown }).store = new PgAccountStore(t.db);
  const accounts = new PgAccountStore(t.db);
  const store = sendStore(accountsOf(accounts), new PgSendStore(t.db));
  send = createSendServices({
    store,
    mailbox: engineMailbox(deps.engine),
    smtp: deps.smtp.connect,
    key: TEST_ENCRYPTION_KEY,
    push: (id, event) => deps.hub.send(id, event),
    log,
    db: t.db,
    later: () => {},
  });
  deps.send = send;
  // As main.ts builds it: the scheduled sender shares the services' delivery dependencies.
  sender = new ScheduledSender({
    ...send.deliver,
    db: t.db,
    key: TEST_ENCRYPTION_KEY,
    mailer: scheduledMailer(send, log),
    changed: () => {},
    push: async () => {},
    later: () => {},
  });
  send.scheduler = sender;
  ({ app } = createTestApp(deps));
  userId = (
    await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('seal-a', 'x') RETURNING id`)
  ).rows[0].id as string;
  deps.users.add(userId);
  cookie = await loginCookie(deps, { userId });
  accountId = (
    await accounts.insert(userId, {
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
    })
  ).id;
  await t.pool.query(
    `INSERT INTO email_account_verifications (account_id, user_id, address, account_email, verified_at)
     VALUES ($1, $2, 'a@example.test', 'a@example.test', now())`,
    [accountId, userId],
  );
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.pool.query('DELETE FROM sent_seals');
  await t.pool.query('DELETE FROM scheduled_messages');
  deps.smtp.sent.length = 0;
});

describe('the seal on the real send paths', () => {
  it('a plain send records one seal for the mail that left, to its hashed recipients', async () => {
    const res = await call('POST', '/api/mail/send', { accountId, to: [RCPT], subject: 'now', body: 'b' });
    expect(res.status).toBe(200);
    expect(deps.smtp.sent).toHaveLength(1);
    const [seal] = await seals();
    expect(seal?.message_id).toBe(messageIdOf(deps.smtp.sent[0]?.mail));
    expect(seal?.user_id).toBe(userId);
    expect(seal?.recipients).toEqual([addressHash(RCPT)]);
  });

  it('a send held for the undo window records its seal when it leaves, and a cancelled one never does', async () => {
    const held = await call('POST', '/api/mail/send', {
      accountId,
      to: [RCPT],
      subject: 'held',
      body: 'b',
      undoSeconds: 10,
    });
    expect(held.status).toBe(202);
    const { pendingId } = (await held.json()) as { pendingId: string };
    expect(await seals()).toEqual([]);
    await call('POST', `/api/mail/send/${pendingId}/now`);
    await send.outbox.held.flush(1000);
    expect(deps.smtp.sent).toHaveLength(1);
    expect((await seals()).map((s) => s.message_id)).toEqual([messageIdOf(deps.smtp.sent[0]?.mail)]);

    const other = (await (
      await call('POST', '/api/mail/send', {
        accountId,
        to: [RCPT],
        subject: 'undone',
        body: 'b',
        undoSeconds: 10,
      })
    ).json()) as { pendingId: string };
    expect(await (await call('POST', `/api/mail/send/${other.pendingId}/cancel`)).json()).toEqual({
      cancelled: true,
    });
    await send.outbox.held.flush(1000);
    expect(await seals()).toHaveLength(1);
  });

  it('records none for a From the user has not verified: an alias, or an account whose proof is gone', async () => {
    const alias = (await (
      await call('POST', `/api/accounts/${accountId}/aliases`, { name: 'Boss', email: 'boss@example.test' })
    ).json()) as { id: string };
    const send = async (more = {}) =>
      (await call('POST', '/api/mail/send', { accountId, to: [RCPT], subject: 's', body: 'b', ...more }))
        .status;
    expect(await send({ aliasId: alias.id })).toBe(200);
    expect(JSON.stringify(deps.smtp.sent[0]?.mail.from)).toContain('boss@example.test');
    expect(await seals()).toEqual([]);
    await t.pool.query('UPDATE email_account_verifications SET verified_at = NULL');
    expect(await send()).toBe(200);
    expect(await seals()).toEqual([]);
    await t.pool.query('UPDATE email_account_verifications SET verified_at = now()');
    expect(await send()).toBe(200);
    expect(await seals()).toHaveLength(1);
  });

  it('a scheduled send records its seal when the scheduler sends it', async () => {
    const created = await call('POST', '/api/mail/scheduled', {
      accountId,
      to: [RCPT],
      subject: 'later',
      body: 'text',
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
      clientKey: randomUUID(),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(await seals()).toEqual([]);
    await t.pool.query("UPDATE scheduled_messages SET due_at = now() - interval '1 second' WHERE id = $1", [
      id,
    ]);
    await sender.tick();
    await sender.idle();
    expect(deps.smtp.sent).toHaveLength(1);
    expect((await seals()).map((s) => s.message_id)).toEqual([messageIdOf(deps.smtp.sent[0]?.mail)]);
  });

  it('two slow accounts of one user do not hold the scheduled mail of another', async () => {
    const later = async (account: string, by: string, as: string, n: number) => {
      const res = await app.request('/api/mail/scheduled', {
        method: 'POST',
        headers: { cookie: as, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' },
        body: JSON.stringify({
          accountId: account,
          to: [RCPT],
          subject: by,
          body: 'text',
          sendAt: new Date(Date.now() + 3_600_000).toISOString(),
          clientKey: randomUUID(),
        }),
      });
      expect(res.status).toBe(201);
      await t.pool.query(
        'UPDATE scheduled_messages SET due_at = now() - make_interval(secs => $2) WHERE id = $1',
        [((await res.json()) as { id: string }).id, n],
      );
    };
    const copy = async (user: string) =>
      (
        await t.pool.query(
          `INSERT INTO email_accounts (user_id, name, email_address, protocol, imap_host, smtp_host, smtp_port, smtp_tls,
             auth_user, auth_pass)
           SELECT $1, name, email_address, protocol, imap_host, smtp_host, smtp_port, smtp_tls, auth_user, auth_pass
           FROM email_accounts WHERE id = $2 RETURNING id`,
          [user, accountId],
        )
      ).rows[0].id as string;
    const second = await copy(userId);
    const other = (
      await t.pool.query(`INSERT INTO users (username, password_hash) VALUES ('seal-b', 'x') RETURNING id`)
    ).rows[0].id as string;
    deps.users.add(other);
    const theirs = await copy(other);
    const theirCookie = await loginCookie(deps, { userId: other });
    await later(accountId, 'mine', cookie, 30);
    await later(second, 'mine', cookie, 20);
    await later(theirs, 'theirs', theirCookie, 10);

    const { smtp } = send;
    const open: string[] = [];
    let release = () => {};
    const stuck = new Promise<void>((r) => {
      release = r;
    });
    send.smtp = async () => async (mail) => {
      open.push(String(mail.subject));
      if (mail.subject === 'mine') await stuck;
      return { accepted: [RCPT], rejected: [] } as never;
    };
    try {
      await sender.tick();
      await expect.poll(() => [...open].sort()).toEqual(['mine', 'theirs']);
      release();
      await sender.idle();
      await sender.tick();
      await sender.idle();
      expect(open).toHaveLength(3);
      expect(open[2]).toBe('mine');
    } finally {
      send.smtp = smtp;
    }
  });
});
