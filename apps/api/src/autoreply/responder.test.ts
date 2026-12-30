import type Mail from 'nodemailer/lib/mailer/index.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
async function arrive(
  from: string,
  extra: string[] = [],
  to = 'ann@example.org',
  /** Arrival (INTERNALDATE) this long before now; the row is synced now. */
  arrivedAgoMs = 0,
) {
  uid++;
  const id = `<m${uid}@example.net>`;
  const email = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const returnPath = extra.some((l) => /^return-path:/i.test(l)) ? [] : [`Return-Path: <${email}>`];
  const head = [...returnPath, `From: ${from}`, `To: ${to}`, `Subject: Hello ${uid}`, `Message-ID: ${id}`];
  blocks.set(uid, [...head, ...extra, '', ''].join('\r\n'));
  await pg.pool.query(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, synced_at)
     VALUES ($1, $2, 'INBOX', $3, $4, $5, clock_timestamp() - make_interval(secs => $6::float8 / 1000),
       clock_timestamp())`,
    [ACCOUNT, uid, id, `Hello ${uid}`, email, arrivedAgoMs],
  );
  // The next one arrives later: two in the same millisecond are answered in any order.
  await new Promise((done) => setTimeout(done, 3));
  return id;
}

async function enable(over: Partial<typeof DEFAULT_SETTINGS> = {}) {
  await saveSettings(
    pg.db,
    { accountId: ACCOUNT, userId, engine: 'plimail', engineReason: null },
    { ...DEFAULT_SETTINGS, enabled: true, subject: 'Away', bodyText: 'I am away.', intervalDays: 3, ...over },
  );
  // Only mail that comes after the switch is answered: in the same millisecond it does not count as after.
  await new Promise((done) => setTimeout(done, 3));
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

  it('does not answer a second time when the server took the reply and never said so', async () => {
    await enable();
    await arrive('ida@example.net');
    let tries = 0;
    const smtp = async () => async () => {
      tries++;
      throw Object.assign(new Error('no answer'), {
        code: 'ETIMEDOUT',
        smtpStage: { mailFromSent: true, bodyStarted: true },
      });
    };
    expect(await responder({ smtp }).tick()).toMatchObject({ failed: 0, sent: 1 });
    await arrive('ida@example.net');
    await responder({ smtp }).tick();
    expect(tries).toBe(1);
  });

  it('stops at the hourly cap', async () => {
    await enable();
    for (const n of [1, 2, 3]) await arrive(`p${n}@example.net`);
    await responder({ maxPerHour: 2 }).tick();
    expect(sent).toHaveLength(2);
  });

  it('never answers mail that arrived before it was turned on, even when its row is synced again', async () => {
    await enable();
    // arrived an hour before the reply was turned on; its row is upserted again now (fresh synced_at)
    await pg.pool.query(`UPDATE mail_autoreply_settings SET enabled_at = NOW() - interval '10 minutes'`);
    await arrive('old@example.net', [], 'ann@example.org', 70 * 60_000);
    await pg.pool.query(`UPDATE messages SET synced_at = date + interval '1 minute'`);
    await responder().tick();
    expect(sent).toEqual([]);
  });

  it('never answers mail moved into INBOX later (out of Junk or Archive)', async () => {
    await enable();
    await pg.pool.query(`UPDATE mail_autoreply_settings SET enabled_at = NOW() - interval '1 day'`);
    // arrived 2 hours ago (into Junk), moved to INBOX now: a new INBOX row with the old INTERNALDATE
    await arrive('junk@example.net', [], 'ann@example.org', 2 * 3600_000);
    await arrive('fresh@example.net');
    await responder().tick();
    expect(sent.map((m) => m.to)).toEqual(['fresh@example.net']);
  });

  it('never answers later what arrived while sending was off, even synced again', async () => {
    await enable();
    await arrive('off@example.net');
    env = { SMTP_DISABLED: '1' };
    await responder().tick();
    env = {};
    await pg.pool.query(`UPDATE messages SET synced_at = clock_timestamp()`);
    await responder().tick();
    expect(sent).toEqual([]);
  });

  it('replies to the envelope sender, and not at all without one', async () => {
    await enable();
    await arrive('Spoofed <victim@example.net>', ['Return-Path: <real@sender.example>']);
    await arrive('Copied <copied@example.net>', ['X-Note: no envelope']);
    blocks.set(uid, (blocks.get(uid) ?? '').replace(/^Return-Path:.*\r\n/im, ''));
    await responder().tick();
    expect(sent.map((m) => m.to)).toEqual(['real@sender.example']);
  });

  it('stops sending as soon as the reply is turned off during a run', async () => {
    await enable();
    for (const n of [1, 2, 3]) await arrive(`q${n}@example.net`);
    const r = responder({
      smtp: async () => async (mail) => {
        sent.push(mail);
        // the user turns it off while the first reply is on its way
        await pg.pool.query('UPDATE mail_autoreply_settings SET enabled = false');
        return { accepted: [String(mail.to)], rejected: [] } as never;
      },
    });
    await r.tick();
    expect(sent.map((m) => m.to)).toEqual(['q1@example.net']);
  });

  it('stops within its budget at shutdown, and touches the database no more', async () => {
    await enable();
    await arrive('slow@example.net');
    let release: (() => void) | undefined;
    const r = responder({
      smtp: async () => async () => {
        await new Promise<void>((done) => {
          release = done;
        });
        throw new Error('cut');
      },
    });
    const run = r.run();
    await vi.waitFor(() => expect(release).toBeDefined());
    const started = Date.now();
    expect(await r.stop(50)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
    release?.();
    await run;
    // the failed send is not released once stopped: no database write after stop
    const { rows } = await pg.pool.query('SELECT sender FROM mail_autoreply_log');
    expect(rows).toEqual([{ sender: 'slow@example.net' }]);
  });

  it('answers a sender once even when its envelope address changes per message (VERP)', async () => {
    await enable();
    await arrive('Bob <bob@example.net>', ['Return-Path: <bob+1@example.net>']);
    await arrive('Bob <bob@example.net>', ['Return-Path: <bob+2@example.net>']);
    await responder().tick();
    expect(sent.map((m) => m.to)).toEqual(['bob+1@example.net']);
  });

  it('gives both window keys back when the send fails', async () => {
    await enable();
    await arrive('Dee <dee@example.net>', ['Return-Path: <dee-env@example.net>']);
    failNext = true;
    await responder().tick();
    expect((await pg.pool.query('SELECT sender FROM mail_autoreply_log')).rows).toEqual([]);
  });

  it('counts and logs mail skipped as too late, once per message', async () => {
    await enable();
    await pg.pool.query(`UPDATE mail_autoreply_settings SET enabled_at = NOW() - interval '1 day'`);
    await arrive('late@example.net', [], 'ann@example.org', 2 * 3600_000);
    const warns: Array<{ count?: number }> = [];
    const r = responder({ log: { ...quiet, warn: (o: { count?: number }) => warns.push(o) } as never });
    await r.tick();
    await r.tick();
    expect(warns.filter((w) => w.count !== undefined)).toEqual([expect.objectContaining({ count: 1 })]);
    expect(r.lateCount).toBe(1);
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

  it('answers mail behind a burst that fills the ten minutes looked at again', async () => {
    await enable();
    await pg.pool.query(
      `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, synced_at)
       SELECT $1, 100000 + n, 'INBOX', '<burst' || n || '@x>', 'burst', 'noreply@shop.example', clock_timestamp(),
         clock_timestamp()
       FROM generate_series(1, 450) n`,
      [ACCOUNT],
    );
    const r = responder();
    await r.tick();
    await arrive('Zoe <zoe@example.net>');
    await r.tick();
    expect(sent.map((m) => m.to)).toEqual(['zoe@example.net']);
  });

  it('one user whose mail server never ends a session does not stop the replies of the others', async () => {
    const other = '41111111-2222-4333-8444-555555555555';
    const mallory = await addUser(pg.db, 'mallory');
    await pg.pool.query(
      `INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1, $2, 'M', 'm@example.org')`,
      [other, mallory],
    );
    await pg.pool.query(
      `INSERT INTO folders (account_id, path, name, delimiter, uid_validity) VALUES ($1, 'INBOX', 'INBOX', '/', 7)`,
      [other],
    );
    await saveSettings(
      pg.db,
      { accountId: other, userId: mallory, engine: 'plimail', engineReason: null },
      { ...DEFAULT_SETTINGS, enabled: true, subject: 'Away', bodyText: 'x' },
    );
    await enable();
    await arrive('trap@example.net', [], 'm@example.org');
    await pg.pool.query(`UPDATE messages SET account_id = $1`, [other]);
    let release = () => {};
    const stuck = new Promise<void>((done) => {
      release = done;
    });
    let sessions = 0;
    const r = responder({
      tickWaitMs: 50,
      store: {
        account: async (_u, a) =>
          ({ id: a, email_address: a === other ? 'm@example.org' : 'ann@example.org', name: 'x' }) as never,
      },
      smtp: async (account) => async (mail) => {
        if (account.id === other) {
          sessions++;
          await stuck;
        } else sent.push(mail);
        return { accepted: [], rejected: [] } as never;
      },
    });
    await r.tick();
    await arrive('Bob <bob@example.net>');
    await r.tick();
    expect(sent.map((m) => m.to)).toEqual(['bob@example.net']);
    // its own account is left alone meanwhile, not looked at twice
    expect(sessions).toBe(1);
    release();
    expect(await r.stop()).toBe(true);
    await pg.pool.query('DELETE FROM email_accounts WHERE id = $1', [other]);
  });
});
