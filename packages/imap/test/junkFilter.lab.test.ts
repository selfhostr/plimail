import type { EngineEvent } from '@plimail/contract';
import { applyCoreMigrations, createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, createSpamStore, learnFromMark, markedMessage } from '../src/index.ts';

// A mailbox of this file's own; the run's disposable PostgreSQL comes from labSetup.ts.
// The engine runs the junk filter on new INBOX mail after the rules, and moves what it is sure of to Junk.
const lease = labUser('junk-filter');
const USER = lease.user;
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const mail = (messageId: string, from: string, subject: string) =>
  `Message-ID: ${messageId}\r\nFrom: ${from}\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nhello\r\n`;

async function until<T>(get: () => Promise<T | undefined | null | false> | T, ms: number, what: string) {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe.skipIf(!url)('junk filter hooked into the engine, on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const store = createSpamStore(db);
  let accountId = '';
  let userId = '';
  let reader: ImapFlow;

  async function onServer(folder: string, messageId: string): Promise<number[]> {
    const lock = await reader.getMailboxLock(folder);
    try {
      await reader.noop();
      const found = await reader.search({ header: { 'message-id': messageId } }, { uid: true });
      return Array.isArray(found) ? found : [];
    } finally {
      lock.release();
    }
  }

  const rowOf = async (messageId: string) =>
    (
      await pool.query('SELECT id, folder FROM messages WHERE account_id = $1 AND message_id = $2', [
        accountId,
        messageId,
      ])
    ).rows[0] as { id: string; folder: string } | undefined;

  beforeAll(async () => {
    await applyCoreMigrations(db);
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('junk-filter-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'j', $2, $3, $4, false, $5, $6) RETURNING id`,
      [userId, `${USER}@lab.test`, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 120_000);

  afterAll(async () => {
    await reader?.logout().catch(() => {});
    await lease.dispose();
    await pool.end();
  });

  it('learns from marks, files confident junk in Junk without announcing it, and never deletes', async () => {
    const token = `jf-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // What the user sorted before: twelve messages of each kind, marked by hand.
    const other = await OtherClient.open({ user: USER });
    const examples: Array<[string, 'spam' | 'ham']> = [];
    for (let i = 0; i < 12; i++) {
      const s = `<seed-s${i}-${token}@lab.test>`;
      const h = `<seed-h${i}-${token}@lab.test>`;
      await other.add('INBOX', mail(s, `Deals <promo${i}@deals.example>`, `Exclusive crypto bonus ${i}`));
      await other.add('INBOX', mail(h, `Colleague <colleague${i % 3}@work.example>`, `Project notes ${i}`));
      examples.push([s, 'spam'], [h, 'ham']);
    }

    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      timings: { poolSize: 2 },
      backfill: { batchSize: 500, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
    const events: EngineEvent[] = [];
    engine.on('new_messages', (e) => events.push(e));
    const junk = `<junk-${token}@lab.test>`;
    const wanted = `<wanted-${token}@lab.test>`;
    try {
      await engine.start(accountId);
      const [last] = examples.slice(-1);
      await until(async () => last && (await rowOf(last[0])), 30_000, 'the first INBOX sync');
      for (const [messageId, label] of examples) {
        const r = await rowOf(messageId);
        const sample = r && (await markedMessage(db, userId, r.id));
        if (!sample) throw new Error(`no row for ${messageId}`);
        await learnFromMark(db, userId, sample, label);
      }
      // The first sync's mail is never filtered: it was there before. Now the user turns the filter on.
      await store.saveSettings(userId, { enabled: true, threshold: 0.95 });
      await until(() => engine.health(accountId).idling, 10_000, 'IDLE');
      events.length = 0;

      await other.add('INBOX', mail(junk, 'Deals <promo42@deals.example>', 'Exclusive crypto bonus inside'));
      await other.add(
        'INBOX',
        mail(wanted, 'Colleague <colleague1@work.example>', 'Project notes for Monday'),
      );
      // Mailbox connections are counted per user: leave them to the engine.
      await other.close();

      await until(async () => (await rowOf(junk))?.folder === 'Junk', 15_000, 'the junk in Junk');
      await until(async () => (await rowOf(wanted))?.folder === 'INBOX', 15_000, 'the wanted mail in INBOX');
      await until(
        () =>
          events.find(
            (e) =>
              e.type === 'new_messages' && e.messages.some((m) => m.subject === 'Project notes for Monday'),
          ),
        10_000,
        'new_messages for the wanted mail',
      );
      const named = events.flatMap((e) =>
        e.type === 'new_messages' ? [...e.messages, ...e.alertMessages].map((m) => m.subject) : [],
      );
      expect(named).not.toContain('Exclusive crypto bonus inside');
      const log = await pool.query(`SELECT outcome, folder FROM spam_log WHERE user_id = $1`, [userId]);
      expect(log.rows).toEqual([{ outcome: 'moved', folder: 'Junk' }]);

      // "Not spam": the move is marked undone and the message becomes a ham example.
      const junkRow = await rowOf(junk);
      const sample = junkRow && (await markedMessage(db, userId, junkRow.id));
      if (!sample) throw new Error('junk row gone');
      expect(await learnFromMark(db, userId, sample, 'ham')).toEqual({ result: 'added', overturned: 1 });
    } finally {
      await engine.stop(accountId);
      await engine.shutdown();
    }

    reader = await connect({ user: USER });
    // On the server: moved, not deleted; the wanted mail and the examples untouched.
    expect(await onServer('INBOX', junk)).toEqual([]);
    expect(await onServer('Junk', junk)).toHaveLength(1);
    expect(await onServer('INBOX', wanted)).toHaveLength(1);
    for (const [messageId] of examples) expect(await onServer('INBOX', messageId)).toHaveLength(1);
  }, 120_000);
});
