import type Mail from 'nodemailer/lib/mailer/index.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccountRow } from '../accounts/store.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import { AutoreplyResponder, type ResponderDeps } from './responder.ts';
import { DEFAULT_SETTINGS, saveSettings } from './store.ts';

const ACCOUNT = '31111111-2222-4333-8444-555555555555';
let pg: PgliteDb;
let userId: string;
let uid = 0;
/** Header blocks the fake mail server holds, by UID. */
const blocks = new Map<number, string>();
let sent: Mail.Options[] = [];
let failNext = false;
let env: NodeJS.ProcessEnv = {};

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

function responder(over: Partial<ResponderDeps> = {}) {
  return new AutoreplyResponder({
    db: pg.db,
    mailbox: {
      async fetchHeadersAndFlags(ref) {
        const block = blocks.get(ref.uid);
        if (!block) throw new Error('gone');
        return { block: Buffer.from(block), flags: [] };
      },
    },
    store: {
      account: async (u, a) =>
        u === userId && a === ACCOUNT
          ? ({
              id: ACCOUNT,
              email_address: 'ann@example.org',
              name: 'Ann',
              sender_name: 'Ann A.',
            } as AccountRow as never)
          : null,
    },
    smtp: async () => async (mail) => {
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error('421'), { code: 'ECONNECTION' });
      }
      sent.push(mail);
      return { accepted: [String(mail.to)], rejected: [] } as never;
    },
    log: quiet,
    env,
    ...over,
  });
}

/** A message delivered to Ann's INBOX now (synced now), with these headers. */
async function arrive(from: string, extra: string[] = [], to = 'ann@example.org') {
  uid++;
  const id = `<m${uid}@example.net>`;
  blocks.set(
    uid,
    [`From: ${from}`, `To: ${to}`, `Subject: Hello ${uid}`, `Message-ID: ${id}`, ...extra, '', ''].join(
      '\r\n',
    ),
  );
  const email = /<([^>]+)>/.exec(from)?.[1] ?? from;
  await pg.pool.query(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, synced_at)
     VALUES ($1, $2, 'INBOX', $3, $4, $5, NOW(), clock_timestamp())`,
    [ACCOUNT, uid, id, `Hello ${uid}`, email],
  );
  return id;
}

async function enable(over: Partial<typeof DEFAULT_SETTINGS> = {}) {
  await saveSettings(
    pg.db,
    { accountId: ACCOUNT, userId, engine: 'plimail', engineReason: null },
    { ...DEFAULT_SETTINGS, enabled: true, subject: 'Away', bodyText: 'I am away.', intervalDays: 3, ...over },
  );
}

beforeAll(async () => {
  pg = await createPgliteDb();
  userId = await addUser(pg.db, 'ann');
  await pg.pool.query(
    `INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1, $2, 'Ann', 'ann@example.org')`,
    [ACCOUNT, userId],
  );
  await pg.pool.query(
    `INSERT INTO account_aliases (account_id, name, email) VALUES ($1, 'Ann Work', 'ann@work.example')`,
    [ACCOUNT],
  );
  await pg.pool.query(
    `INSERT INTO folders (account_id, path, name, delimiter, uid_validity) VALUES ($1, 'INBOX', 'INBOX', '/', 7)`,
    [ACCOUNT],
  );
});
afterAll(() => pg.close());
beforeEach(async () => {
  await pg.pool.query('DELETE FROM messages');
  await pg.pool.query('DELETE FROM mail_autoreply_settings');
  await pg.pool.query('DELETE FROM mail_autoreply_log');
  sent = [];
  failNext = false;
  env = {};
});

describe('autoreply responder', () => {
  it('replies once per sender within the window, with the auto-reply headers', async () => {
    await arrive('Early <early@example.net>'); // before it was turned on
    await enable();
    const id = await arrive('Bob <bob@example.net>', ['References: <r0@example.net>']);
    const r = responder();
    expect(await r.tick()).toMatchObject({ sent: 1 });
    expect(sent).toHaveLength(1);
    const mail = sent[0] as Mail.Options;
    expect(mail.to).toBe('bob@example.net');
    expect(mail.from).toEqual({ name: 'Ann A.', address: 'ann@example.org' });
    expect(mail.subject).toBe('Away');
    expect(mail.text).toBe('I am away.');
    expect(mail.html).toBe('<p>I am away.</p>');
    expect(mail.headers).toMatchObject({
      'Auto-Submitted': 'auto-replied',
      'In-Reply-To': id,
      References: `<r0@example.net> ${id}`,
    });

    // a second mail from Bob, a list mail and a no-reply: nothing
    await arrive('Bob <BOB@example.net>');
    await arrive('List <users@lists.example>', ['List-Id: <users.lists.example>']);
    await arrive('noreply@shop.example');
    await r.tick();
    // a fresh process (no memory of what it saw) still sends nothing more
    await responder().tick();
    expect(sent).toHaveLength(1);

    // after the window, Bob gets a reply again
    await pg.pool.query(`UPDATE mail_autoreply_log SET last_replied_at = NOW() - interval '4 days'`);
    await arrive('Bob <bob@example.net>');
    await r.tick();
    expect(sent.map((m) => m.to)).toEqual(['bob@example.net', 'bob@example.net']);
  });

  it('answers from the alias the mail was sent to, in Re: mode', async () => {
    await enable({ subjectMode: 'reply', subject: '' });
    await arrive('carl@example.net', [], 'Ann Work <ann@work.example>');
    await responder().tick();
    expect(sent[0]).toMatchObject({
      from: { name: 'Ann Work', address: 'ann@work.example' },
      subject: `Re: Hello ${uid}`,
    });
  });

  it('sends the HTML reply when there is one', async () => {
    await enable({ bodyHtml: '<p><b>Away</b></p>' });
    await arrive('dan@example.net');
    await responder().tick();
    expect(sent[0]).toMatchObject({ html: '<p><b>Away</b></p>', text: 'I am away.' });
  });

  it('sends nothing while SMTP_DISABLED or IMAP_READ_ONLY, and never answers that mail later', async () => {
    await enable();
    await arrive('eve@example.net');
    env = { SMTP_DISABLED: 'true' };
    expect(await responder().tick()).toMatchObject({ off: true, sent: 0 });
    env = { IMAP_READ_ONLY: '1' };
    await arrive('fay@example.net');
    expect(await responder().tick()).toMatchObject({ off: true });
    env = {};
    // within the lookback, but below the floor set while sending was off
    await responder().tick();
    expect(sent).toEqual([]);
  });

  it('answers nothing outside the period, nor later what arrived before it', async () => {
    await enable({ startDate: '2999-01-01' });
    await arrive('gus@example.net');
    await responder().tick();
    expect(sent).toEqual([]);
  });

  it('gives the slot back when the send fails', async () => {
    await enable();
    await arrive('hal@example.net');
    failNext = true;
    expect(await responder().tick()).toMatchObject({ failed: 1, sent: 0 });
    await arrive('hal@example.net');
    await responder().tick();
    expect(sent.map((m) => m.to)).toEqual(['hal@example.net']);
  });

  it('stops at the hourly cap', async () => {
    await enable();
    for (const n of [1, 2, 3]) await arrive(`p${n}@example.net`);
    await responder({ maxPerHour: 2 }).tick();
    expect(sent).toHaveLength(2);
  });

  it('ignores accounts whose reply runs on Sieve, or is off', async () => {
    await saveSettings(
      pg.db,
      { accountId: ACCOUNT, userId, engine: 'sieve', engineReason: null },
      { ...DEFAULT_SETTINGS, enabled: true, subject: 'Away', bodyText: 'x' },
    );
    await arrive('ivy@example.net');
    await responder().tick();
    expect(sent).toEqual([]);
  });
});
