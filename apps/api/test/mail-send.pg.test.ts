// Compose and send against the lab: the production schema on its Postgres and Mailpit as the SMTP
// server (no TLS, private address, port 1025, so the connection policy allows all three). Skipped
// unless PLIMAIL_TEST_DATABASE_URL is set; the Lab workflow sets it. See test/README.md.
import { randomUUID } from 'node:crypto';
import type { MessageRef } from '@plimail/contract';
import { createLogger, encrypt } from '@plimail/core';
import { ScheduledSender } from '@plimail/smtp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../src/accounts/pgStore.ts';
import { engineMailbox } from '../src/send/engineMailbox.ts';
import { PgSendStore } from '../src/send/pgStore.ts';
import { scheduledMailer } from '../src/send/scheduled.ts';
import { createSendServices, smtpConnector } from '../src/send/sending.ts';
import { accountsOf, sendStore } from '../src/send/store.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const url = testDatabaseUrl();
// Top-level await: the database is needed while the suites are being declared. Skipped without a server.
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
const MAILPIT = process.env.PLIMAIL_TEST_MAILPIT_API ?? 'http://127.0.0.1:8025';
const SMTP_PORT = Number(process.env.PLIMAIL_TEST_SMTP_PORT ?? 1025);
const XRW = { 'X-Requested-With': 'Plimail' };

/** Mailpit is shared with other runs: never cleared, our messages are found by a unique subject. */
async function inMailpit(subject: string): Promise<Array<{ ID: string }>> {
  for (let i = 0; i < 40; i++) {
    const q = encodeURIComponent(`subject:"${subject}"`);
    const found = (await (await fetch(`${MAILPIT}/api/v1/search?query=${q}`)).json()) as {
      messages: Array<{ ID: string }>;
    };
    if (found.messages.length) return found.messages;
    await new Promise((r) => setTimeout(r, 250));
  }
  return [];
}

describe.skipIf(!url)('mail-send on Postgres and Mailpit', () => {
  const log = createLogger({ logLevel: 'silent' });
  const { db, pool, close } = testDb;
  const deps = createTestDeps();
  const accounts = new PgAccountStore(db);
  const store = sendStore(accountsOf(accounts), new PgSendStore(db));
  const send = createSendServices({
    store,
    mailbox: engineMailbox(deps.engine),
    smtp: smtpConnector(store, TEST_ENCRYPTION_KEY, {}, log),
    key: TEST_ENCRYPTION_KEY,
    push: (userId, event) => deps.hub.send(userId, event),
    log,
    db,
    later: () => {},
  });
  deps.send = send;
  const sender = new ScheduledSender({
    ...send.deliver,
    db,
    key: TEST_ENCRYPTION_KEY,
    mailer: scheduledMailer(send, log),
    changed: () => {},
    push: async () => {},
  });
  send.scheduler = sender;
  const { app } = createTestApp(deps);
  let userId = '';
  let accountId = '';
  let cookie = '';
  const call = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { cookie, ...XRW, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  beforeAll(async () => {
    const r = await pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `send-${randomUUID()}`,
    ]);
    userId = r.rows[0].id;
    deps.users.add(userId);
    cookie = await loginCookie(deps, { userId });
    for (const key of ['allow_private_hosts', 'allow_insecure_tls', 'allow_nonstandard_ports']) {
      await pool.query(
        `INSERT INTO system_settings (key, value) VALUES ($1, 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'`,
        [key],
      );
    }
    const acc = await accounts.insert(userId, {
      name: 'Lab',
      sender_name: 'Lab Sender',
      email_address: 'u5@lab.test',
      color: '#000000',
      icon: null,
      protocol: 'imap',
      imap_host: '127.0.0.1',
      imap_port: 1143,
      imap_tls: false,
      imap_skip_tls_verify: false,
      smtp_host: '127.0.0.1',
      smtp_port: SMTP_PORT,
      smtp_tls: 'none',
      auth_user: 'u5',
      auth_pass: encrypt('test', TEST_ENCRYPTION_KEY) as string,
      smtp_auth_user: null,
      smtp_auth_pass: null,
      signature: null,
      signature_enabled: false,
    });
    accountId = acc.id;
    for (const [path, use] of [
      ['INBOX', null],
      ['Sent', '\\Sent'],
      ['Drafts', '\\Drafts'],
    ]) {
      await pool.query('INSERT INTO folders (account_id, name, path, special_use) VALUES ($1, $2, $2, $3)', [
        accountId,
        path,
        use,
      ]);
      deps.engine.seed(accountId, path as string, { messageId: '<seed@lab>' });
    }
    // The fake engine stands in for IMAP; a stored copy keeps its Message-ID as a server's would.
    const e = deps.engine;
    const append = e.append.bind(e);
    Object.assign(e, {
      append: async (a: string, f: string, raw: Uint8Array, flags: string[]) => {
        const uid = await append(a, f, raw, flags);
        const m = e.messages(a, f).find((x) => x.uid === uid);
        if (m)
          m.messageId = /^Message-ID:\s*(<[^>]+>)/im.exec(Buffer.from(raw).toString('latin1'))?.[1] ?? null;
        return uid;
      },
      findUidByMessageId: async (a: string, f: string, id: string) =>
        e.messages(a, f).find((m) => m.messageId === id)?.uid ?? null,
      fetchRaw: async (ref: MessageRef) =>
        e.messages(ref.accountId, ref.folder).find((m) => m.uid === ref.uid)?.raw,
    });
  });

  afterAll(async () => {
    await sender.stop(1000);
    if (userId) await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await close();
  });

  it('sends through Mailpit, writes the Sent row and learns the recipient', async () => {
    const subject = `api-send now ${randomUUID()}`;
    const res = await call('POST', '/api/mail/send', {
      accountId,
      to: ['Rcpt <rcpt@lab.test>'],
      bcc: ['hidden@lab.test'],
      subject,
      body: 'Hello from the lab',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messageId: string; sentFolder: string };
    expect(body.sentFolder).toBe('Sent');
    expect(await inMailpit(subject)).toHaveLength(1);
    const row = await pool.query(
      'SELECT bcc_addresses FROM messages WHERE account_id = $1 AND message_id = $2',
      [accountId, body.messageId],
    );
    expect(row.rows[0]?.bcc_addresses).toEqual([{ name: '', email: 'hidden@lab.test' }]);
    const contact = await pool.query(
      'SELECT send_count FROM contacts WHERE user_id = $1 AND primary_email = $2',
      [userId, 'rcpt@lab.test'],
    );
    expect(contact.rows[0]?.send_count).toBe(1);
  });

  it('sends the stored signature image as an inline cid: part of a multipart/related', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const up = await app.request('/api/signature-images', {
      method: 'POST',
      headers: { cookie, ...XRW, 'content-type': 'image/png' },
      body: png,
    });
    expect(up.status).toBe(201);
    const { url } = (await up.json()) as { url: string };
    await pool.query('UPDATE email_accounts SET signature = $1, signature_enabled = true WHERE id = $2', [
      `<p>Lab Sender</p><p><img src="${url}" alt="logo" width="120"></p>`,
      accountId,
    ]);
    try {
      const subject = `api-send signature image ${randomUUID()}`;
      const res = await call('POST', '/api/mail/send', {
        accountId,
        to: ['rcpt@lab.test'],
        subject,
        body: '<p>Hello with a logo</p>',
        bodyIsHtml: true,
      });
      expect(res.status).toBe(200);
      const [found] = await inMailpit(subject);
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${found?.ID}`)).json()) as {
        HTML: string;
        Inline: Array<{ ContentID: string; ContentType: string }>;
        Attachments: unknown[];
      };
      expect(msg.Inline).toHaveLength(1);
      expect(msg.Attachments).toHaveLength(0);
      const part = msg.Inline[0] as { ContentID: string; ContentType: string };
      expect(part.ContentType).toBe('image/png');
      expect(msg.HTML).toContain(`src="cid:${part.ContentID}"`);
      expect(msg.HTML).not.toContain('/api/signature-images');
      const raw = await (await fetch(`${MAILPIT}/api/v1/message/${found?.ID}/raw`)).text();
      expect(raw).toMatch(/Content-Type: multipart\/related/i);
      expect(raw).toMatch(/^Content-Disposition: inline/im);
    } finally {
      await pool.query(
        'UPDATE email_accounts SET signature = NULL, signature_enabled = false WHERE id = $1',
        [accountId],
      );
    }
  });

  it('schedules, edits under a hold, undoes Send now, and the sender delivers once', async () => {
    const subject = `api-send scheduled ${randomUUID()}`;
    const clientKey = randomUUID();
    const sendAt = new Date(Date.now() + 5 * 60_000).toISOString();
    const create = { accountId, to: ['rcpt@lab.test'], subject, body: 'Later', sendAt, clientKey };
    const tooSoon = await call('POST', '/api/mail/scheduled', {
      ...create,
      sendAt: Date.now(),
      clientKey: randomUUID(),
    });
    expect(tooSoon.status).toBe(400);
    expect(await tooSoon.json()).toMatchObject({ code: 'too_soon', serverNow: expect.any(String) });

    const created = await call('POST', '/api/mail/scheduled', create);
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect((await call('POST', '/api/mail/scheduled', create)).status).toBe(200);
    expect(await (await call('GET', `/api/mail/scheduled/count?accountId=${accountId}`)).json()).toEqual({
      count: 1,
    });

    const detail = (await (await call('GET', `/api/mail/scheduled/${id}`)).json()) as {
      spec: { subject: string };
    };
    expect(detail.spec.subject).toBe(subject);

    const hold = (await (await call('POST', `/api/mail/scheduled/${id}/hold`, {})).json()) as {
      editToken: string;
      version: number;
    };
    const other = await call('POST', `/api/mail/scheduled/${id}/hold`, {});
    expect(await other.json()).toMatchObject({ code: 'held_elsewhere' });
    const saved = await call('PUT', `/api/mail/scheduled/${id}`, {
      ...create,
      subject: `${subject} v2`,
      editToken: hold.editToken,
      version: hold.version,
      sendNow: true,
    });
    expect(saved.status).toBe(200);
    const now = (await saved.json()) as { undoToken: string; version: number };
    expect(now.version).toBe(2);
    const undo = await call('POST', `/api/mail/scheduled/${id}/send-now/undo`, { undoToken: now.undoToken });
    expect(await undo.json()).toMatchObject({ status: 'scheduled', sendAt });

    // Due now: the sender claims it and Mailpit gets it once.
    await pool.query("UPDATE scheduled_messages SET due_at = now() - interval '1 second' WHERE id = $1", [
      id,
    ]);
    await sender.tick();
    await sender.idle();
    expect(await inMailpit(`${subject} v2`)).toHaveLength(1);
    const list = (await (await call('GET', '/api/mail/scheduled')).json()) as {
      messages: Array<{
        id: string;
        status: string;
        summary: unknown;
        result: { sentFolder: string } | null;
      }>;
    };
    const sent = list.messages.find((m) => m.id === id);
    expect(sent).toMatchObject({ status: 'sent', summary: null, result: { sentFolder: 'Sent' } });
  });

  it('cancels with an undo window, restores, and deletes for good', async () => {
    const sendAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const created = await call('POST', '/api/mail/scheduled', {
      accountId,
      to: ['rcpt@lab.test'],
      subject: 'cancel me',
      sendAt,
      clientKey: randomUUID(),
    });
    const { id } = (await created.json()) as { id: string };
    expect(await (await call('POST', `/api/mail/scheduled/${id}/cancel`)).json()).toMatchObject({
      status: 'cancelled',
    });
    expect(await (await call('POST', `/api/mail/scheduled/${id}/restore`)).json()).toMatchObject({
      status: 'scheduled',
    });
    expect((await call('DELETE', `/api/mail/scheduled/${id}`)).status).toBe(204);
    expect((await call('GET', `/api/mail/scheduled/${id}`)).status).toBe(404);
  });
});
