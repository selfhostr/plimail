import { randomUUID } from 'node:crypto';
import type { DB } from '@plimail/core';
import { lab } from '@plimail/lab';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMessage, type HtmlTools } from '../src/compose.ts';
import { type Delivery, sentRowMeta } from '../src/deliver.ts';
import type { OutgoingMailbox, SendBookkeeping } from '../src/ports.ts';
import { aad, open, seal } from '../src/scheduled/sealed.ts';
import { ScheduledSender } from '../src/scheduled/sender.ts';
import { storeScheduled, userUsage } from '../src/scheduled/store.ts';
import { type SmtpMock, startSmtpMock } from '../src/testing/smtpMock.ts';
import { sendWithRetry } from '../src/transport.ts';
import { bySubject, smtpOptions, uniqueSubject } from './helpers.ts';

// The scheduled sender against the lab's Postgres (in a throwaway database of its own, with the
// columns of the production schema it uses) and Mailpit.

const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const DB_NAME = `smtp_lab_${randomUUID().replaceAll('-', '')}`;
const admin = new pg.Pool({ connectionString: lab.postgresUrl, max: 1 });
let pool: pg.Pool;
let db: Kysely<DB>;
const userId = randomUUID();
const accountId = randomUUID();

const SCHEMA = `
CREATE TABLE users (id UUID PRIMARY KEY);
CREATE TABLE email_accounts (id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled BOOLEAN DEFAULT true);
CREATE TABLE scheduled_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  client_key UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','editing','sending','sent','failed','paused','uncertain','cancelled')),
  send_at TIMESTAMPTZ NOT NULL, due_at TIMESTAMPTZ NOT NULL, time_zone VARCHAR(64),
  version INTEGER NOT NULL DEFAULT 1, summary_enc BYTEA, payload_enc BYTEA,
  payload_bytes INTEGER NOT NULL DEFAULT 0, attachment_bytes BIGINT NOT NULL DEFAULT 0,
  attempts SMALLINT NOT NULL DEFAULT 0, claim_token UUID, claimed_at TIMESTAMPTZ,
  smtp_started_at TIMESTAMPTZ, smtp_accepted_at TIMESTAMPTZ, edit_token UUID, edit_lease_until TIMESTAMPTZ,
  pause_reason TEXT, status_before TEXT, failure_code VARCHAR(64), result_enc BYTEA, sent_at TIMESTAMPTZ,
  sent_late BOOLEAN NOT NULL DEFAULT false, purge_after TIMESTAMPTZ, content JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, client_key),
  CHECK (smtp_accepted_at IS NULL OR smtp_started_at IS NOT NULL));
CREATE UNIQUE INDEX idx_scheduled_account_sending ON scheduled_messages (account_id) WHERE status = 'sending';
CREATE TABLE scheduled_message_attachments (
  scheduled_id UUID NOT NULL REFERENCES scheduled_messages(id) ON DELETE CASCADE,
  attachment_index SMALLINT NOT NULL, chunk_index INTEGER NOT NULL, meta_enc BYTEA, data_enc BYTEA NOT NULL,
  PRIMARY KEY (scheduled_id, attachment_index, chunk_index));`;

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  pool = new pg.Pool({ connectionString: lab.postgresUrl.replace(/\/plimail$/, `/${DB_NAME}`), max: 5 });
  pool.on('error', () => {}); // DROP DATABASE ... WITH (FORCE) at the end cuts idle clients
  db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  await sql.raw(SCHEMA).execute(db);
  await sql`INSERT INTO users (id) VALUES (${userId})`.execute(db);
  await sql`INSERT INTO email_accounts (id, user_id) VALUES (${accountId}, ${userId})`.execute(db);
});

afterAll(async () => {
  await db?.destroy();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
  await admin.end();
});

beforeEach(async () => {
  await sql`DELETE FROM scheduled_messages`.execute(db);
});

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h };

function harness(
  found: number | null = null,
  { smtp, ...extra }: { sendingOff?: () => boolean; smtp?: SmtpMock } = {},
) {
  const changes: string[] = [];
  const pushes: string[] = [];
  const appended: string[] = [];
  const mailbox: OutgoingMailbox = {
    append: async (_a, folder) => {
      appended.push(folder);
      return 1;
    },
    findUidByMessageId: async () => found,
    removeIfMessageId: async () => 'removed',
    syncFolder: async () => {},
  };
  const bookkeeping: SendBookkeeping = {
    sentFolder: async () => 'Sent',
    writeSentRow: async () => {},
    deleteSentDraft: async () => {},
    learnRecipients: async () => {},
  };
  const sender = new ScheduledSender({
    db,
    key: KEY,
    mailbox,
    bookkeeping,
    later: () => {},
    sleep: async () => {},
    sentLookupDelaysMs: [0],
    changed: (_u, _id, status) => void changes.push(status),
    push: async (_u, p) => void pushes.push(p.body),
    mailer: {
      async prepare(job): Promise<Delivery> {
        const identity = {
          fromName: 'Lab',
          fromEmail: 'u1@lab.test',
          replyTo: null,
          signature: job.input.editedSignature ?? null,
          plaintextEmail: false,
        };
        const built = buildMessage(job.input, identity, html, job.attachments, {
          messageId: job.messageId,
          date: job.date,
        });
        return {
          userId: job.userId,
          accountId: job.accountId,
          built,
          send: (mail) =>
            sendWithRetry(
              { ...mail, envelope: built.envelope },
              smtp
                ? {
                    addresses: ['127.0.0.1'],
                    host: '127.0.0.1',
                    options: { port: smtp.port, secure: false, ignoreTLS: true },
                    socketTimeoutMs: 400,
                    answerTimeoutMs: 400,
                  }
                : { addresses: [], host: lab.host, options: smtpOptions },
            ),
          serverAutoSaves: false,
          sentMeta: sentRowMeta(built, '', false),
        };
      },
    },
    ...extra,
  });
  return { sender, changes, pushes, appended };
}

async function schedule(subject: string, sendAt = new Date(Date.now() - 1000)) {
  const { id } = await storeScheduled(db, KEY, {
    userId,
    accountId,
    clientKey: randomUUID(),
    sendAt,
    timeZone: null,
    payload: {
      v: 1,
      messageId: `<${randomUUID()}@lab.test>`,
      to: ['u2@lab.test'],
      subject,
      body: 'scheduled hello',
      signature: null,
    },
    summary: {
      subject,
      to: ['u2@lab.test'],
      ccCount: 0,
      bccCount: 0,
      snippet: 'scheduled hello',
      attachmentCount: 1,
    },
    attachments: [{ filename: 'note.txt', contentType: 'text/plain', content: Buffer.from('attached') }],
  });
  return id;
}

const rowOf = (id: string) =>
  db.selectFrom('scheduled_messages').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

describe('ScheduledSender', () => {
  it('sends a due message once, records it sent and deletes its content', async () => {
    const subject = uniqueSubject('scheduled');
    const id = await schedule(subject);
    const { sender, changes, appended, pushes } = harness();
    await sender.tick();
    await sender.idle();
    expect(pushes).toEqual([]);
    expect(await bySubject(subject)).toHaveLength(1);
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: 'sent',
      payload_enc: null,
      summary_enc: null,
      attempts: 1,
      claim_token: null,
    });
    expect(row.smtp_accepted_at).not.toBeNull();
    const result = open<{ ok: boolean; sentFolder: string; sentCopySaved: boolean }>(
      row.result_enc,
      KEY,
      aad.result(row),
    );
    expect(result).toMatchObject({ ok: true, sentFolder: 'Sent', sentCopySaved: true });
    expect(await db.selectFrom('scheduled_message_attachments').selectAll().execute()).toHaveLength(0);
    expect(changes).toEqual(['sending', 'sent']);
    expect(appended).toEqual(['Sent']);
    // A second tick has nothing to do.
    await sender.tick();
    await sender.idle();
    expect(await bySubject(subject)).toHaveLength(1);
  });

  it('leaves a message that is not due yet', async () => {
    const id = await schedule(uniqueSubject('later'), new Date(Date.now() + 60_000));
    const { sender } = harness();
    await sender.tick();
    expect((await rowOf(id)).status).toBe('scheduled');
  });

  it('two senders racing send it once', async () => {
    const subject = uniqueSubject('race');
    await schedule(subject);
    const a = harness();
    const b = harness();
    await Promise.all([a.sender.tick(), b.sender.tick()]);
    await Promise.all([a.sender.idle(), b.sender.idle()]);
    expect(await bySubject(subject)).toHaveLength(1);
  });

  it('marks uncertain a send a dead process handed to SMTP, and never sends it again', async () => {
    const subject = uniqueSubject('uncertain');
    const id = await schedule(subject);
    await sql`UPDATE scheduled_messages SET status = 'sending', claim_token = gen_random_uuid(), attempts = 1,
      claimed_at = now() - interval '10 minutes', smtp_started_at = now() - interval '10 minutes' WHERE id = ${id}`.execute(
      db,
    );
    const { sender, pushes } = harness(null);
    await sender.tick();
    await sender.idle();
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: 'uncertain', failure_code: 'interrupted' });
    expect(row.smtp_started_at).not.toBeNull();
    expect(pushes[0]).toMatch(/may or may not have been delivered/);
    expect(await bySubject(subject)).toHaveLength(0);
  });

  it('records sent a dead send whose copy is found in Sent', async () => {
    const id = await schedule(uniqueSubject('found'));
    await sql`UPDATE scheduled_messages SET status = 'sending', claim_token = gen_random_uuid(), attempts = 1,
      claimed_at = now() - interval '10 minutes', smtp_started_at = now() - interval '10 minutes' WHERE id = ${id}`.execute(
      db,
    );
    const { sender } = harness(42);
    await sender.tick();
    await sender.idle();
    expect((await rowOf(id)).status).toBe('sent');
  });

  it('finishes the bookkeeping of an accepted send without sending it again', async () => {
    const subject = uniqueSubject('accepted');
    const id = await schedule(subject);
    await sql`UPDATE scheduled_messages SET status = 'sending', claim_token = gen_random_uuid(), attempts = 1,
      claimed_at = now() - interval '10 minutes', smtp_started_at = now() - interval '10 minutes',
      smtp_accepted_at = now() - interval '10 minutes' WHERE id = ${id}`.execute(db);
    const { sender, appended } = harness(null);
    await sender.tick();
    await sender.idle();
    expect((await rowOf(id)).status).toBe('sent');
    expect(appended).toEqual(['Sent']);
    expect(await bySubject(subject)).toHaveLength(0);
  });

  it('reschedules and sends a dead claim that never reached SMTP', async () => {
    const subject = uniqueSubject('resched');
    const id = await schedule(subject);
    await sql`UPDATE scheduled_messages SET status = 'sending', claim_token = gen_random_uuid(), attempts = 1,
      claimed_at = now() - interval '10 minutes' WHERE id = ${id}`.execute(db);
    const { sender } = harness();
    await sender.tick();
    await sender.idle();
    await sender.tick();
    await sender.idle();
    expect((await rowOf(id)).status).toBe('sent');
    expect(await bySubject(subject)).toHaveLength(1);
  });

  it('does not take over a live claim', async () => {
    const id = await schedule(uniqueSubject('live'));
    await sql`UPDATE scheduled_messages SET status = 'sending', claim_token = gen_random_uuid(), attempts = 1,
      claimed_at = now(), smtp_started_at = now() WHERE id = ${id}`.execute(db);
    const { sender } = harness();
    await sender.tick();
    await sender.idle();
    expect((await rowOf(id)).status).toBe('sending');
  });

  it('pauses a message more than 6 hours late instead of sending it', async () => {
    const subject = uniqueSubject('overdue');
    const id = await schedule(subject, new Date(Date.now() - 7 * 60 * 60_000));
    const { sender, pushes } = harness();
    await sender.tick();
    await sender.idle();
    expect(await rowOf(id)).toMatchObject({ status: 'paused', pause_reason: 'overdue' });
    expect(pushes).toHaveLength(1);
    expect(await bySubject(subject)).toHaveLength(0);
  });

  it('retries a temporary SMTP refusal with backoff', async () => {
    const id = await schedule(uniqueSubject('backoff'));
    const { sender, pushes } = harness();
    const { mailpit } = await import('@plimail/lab');
    await mailpit.exclusive(async () => {
      await mailpit.chaos(451, 'Recipient');
      await sender.tick();
      await sender.idle();
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: 'scheduled',
      failure_code: 'smtp_temporary',
      attempts: 1,
      smtp_started_at: null,
    });
    expect(new Date(row.due_at).getTime() - Date.now()).toBeGreaterThan(50_000);
    // A retriable failure stays silent until the last attempt.
    expect(pushes).toEqual([]);
  });

  it('marks uncertain a send whose connection drops or times out after DATA, and never sends it again', async () => {
    const smtp = await startSmtpMock();
    try {
      for (const step of [{ drop: true }, { hang: true }] as const) {
        smtp.script([step, { reply: 250 }]);
        const before = smtp.bodies;
        const id = await schedule(uniqueSubject('maybe-sent'));
        const { sender, pushes } = harness(null, { smtp });
        await sender.tick();
        await sender.idle();
        const row = await rowOf(id);
        expect(row).toMatchObject({ status: 'uncertain', failure_code: 'connection_lost', attempts: 1 });
        expect(row.smtp_started_at).not.toBeNull();
        expect(pushes[0]).toMatch(/may or may not have been delivered/);
        await sender.tick();
        await sender.idle();
        expect(smtp.bodies - before).toBe(1);
        expect(smtp.accepted).toBe(0);
        await sql`DELETE FROM scheduled_messages WHERE id = ${id}`.execute(db);
      }
    } finally {
      await smtp.close();
    }
  });

  it('retries a 421 after DATA, then sends it', async () => {
    const smtp = await startSmtpMock([{ reply: 421 }, { reply: 250 }]);
    try {
      const id = await schedule(uniqueSubject('421-after-data'));
      const { sender } = harness(null, { smtp });
      await sender.tick();
      await sender.idle();
      expect(await rowOf(id)).toMatchObject({
        status: 'scheduled',
        failure_code: 'smtp_temporary',
        smtp_started_at: null,
      });
      await sql`UPDATE scheduled_messages SET due_at = now() - interval '1 second' WHERE id = ${id}`.execute(
        db,
      );
      await sender.tick();
      await sender.idle();
      expect(await rowOf(id)).toMatchObject({ status: 'sent', attempts: 2 });
      expect(smtp.accepted).toBe(1);
    } finally {
      await smtp.close();
    }
  });

  it('fails a payload that does not decrypt with this key', async () => {
    const id = await schedule(uniqueSubject('decrypt'));
    await db
      .updateTable('scheduled_messages')
      .set({ payload_enc: seal({ v: 1 }, 'ff'.repeat(32), 'x') })
      .where('id', '=', id)
      .execute();
    const { sender, pushes } = harness();
    await sender.tick();
    await sender.idle();
    expect(await rowOf(id)).toMatchObject({ status: 'failed', failure_code: 'decrypt_failed' });
    // A permanent failure alerts exactly once.
    expect(pushes).toHaveLength(1);
  });

  it('stores once per client key and counts the create rate in Postgres', async () => {
    const clientKey = randomUUID();
    const m = {
      userId,
      accountId,
      clientKey,
      sendAt: new Date(Date.now() + 3_600_000),
      timeZone: null,
      payload: { v: 1 as const, messageId: '<a@lab.test>', to: ['x@lab.test'] },
      summary: { subject: '', to: [], ccCount: 0, bccCount: 0, snippet: '', attachmentCount: 0 },
      attachments: [],
    };
    const first = await storeScheduled(db, KEY, m);
    const again = await storeScheduled(db, KEY, m);
    expect(first.created).toBe(true);
    expect(again).toEqual({ id: first.id, created: false });
    expect(await userUsage(db, userId)).toMatchObject({ pending: 1, createdLastMinute: 1 });
  });
});

describe('ScheduledSender with sending switched off (SMTP_DISABLED)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('holds still: sends nothing, recovers nothing, marks nothing, then sends once switched on', async () => {
    const subject = uniqueSubject('off');
    const due = await schedule(subject);
    const dead = await schedule(uniqueSubject('off-dead'));
    await sql`UPDATE scheduled_messages SET status = 'sending', claim_token = gen_random_uuid(), attempts = 1,
      claimed_at = now() - interval '10 minutes', smtp_started_at = now() - interval '10 minutes' WHERE id = ${dead}`.execute(
      db,
    );
    vi.stubEnv('SMTP_DISABLED', '1');
    const { sender, changes, pushes } = harness();
    await sender.tick();
    await sender.idle();
    // Recovery would have marked the dead claim uncertain, and the due one would have gone out.
    expect(await rowOf(due)).toMatchObject({ status: 'scheduled', attempts: 0, failure_code: null });
    expect(await rowOf(dead)).toMatchObject({ status: 'sending', attempts: 1 });
    expect(changes).toEqual([]);
    expect(pushes).toEqual([]);
    expect(await bySubject(subject)).toHaveLength(0);

    vi.unstubAllEnvs();
    // Switched on: recovery first (the dead claim, one send per account), then the due message.
    for (let i = 0; i < 2; i++) {
      await sender.tick();
      await sender.idle();
    }
    expect((await rowOf(dead)).status).toBe('uncertain');
    expect((await rowOf(due)).status).toBe('sent');
    expect(await bySubject(subject)).toHaveLength(1);
  });

  it('puts back, uncounted, a claim that meets the switch at the transport', async () => {
    const subject = uniqueSubject('off-late');
    const id = await schedule(subject);
    // The tick sees sending on; the transport finds it off (switched between the two).
    vi.stubEnv('SMTP_DISABLED', '1');
    const { sender, changes, pushes } = harness(null, { sendingOff: () => false });
    await sender.tick();
    await sender.idle();
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: 'scheduled', attempts: 0, failure_code: null, claim_token: null });
    expect(row.smtp_started_at).toBeNull();
    expect(changes).toEqual(['sending', 'scheduled']);
    expect(pushes).toEqual([]);
    expect(await bySubject(subject)).toHaveLength(0);
  });
});
