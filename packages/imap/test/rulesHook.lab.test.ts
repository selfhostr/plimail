import type { EngineEvent } from '@plimail/contract';
import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, type NewMessagesEvent } from '../src/index.ts';

// A mailbox of this file's own; the run's disposable PostgreSQL comes from labSetup.ts.
// The engine runs the inbox rules on new INBOX mail before announcing it.
const lease = labUser('rules-hook');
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

describe.skipIf(!url)('inbox rules hooked into the engine, on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let userId = '';
  let other: OtherClient;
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

  const folderOf = async (messageId: string) =>
    (
      await pool.query('SELECT folder FROM messages WHERE account_id = $1 AND message_id = $2', [
        accountId,
        messageId,
      ])
    ).rows[0]?.folder as string | undefined;

  beforeAll(async () => {
    other = await OtherClient.open({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('rules-hook-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u2', 'u2@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [userId, lab.host, lab.imap.port, USER, encrypt(lab.password, KEY)],
    );
    accountId = a.rows[0].id;
  }, 120_000);

  afterAll(async () => {
    await other?.close().catch(() => {});
    await reader?.logout().catch(() => {});
    await lease.dispose();
    await pool.end();
  });

  it('files new mail before announcing it, and leaves mail of the first sync alone', async () => {
    const token = `hook-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const blocked = `spam-${token}@lab.test`;
    await pool.query(`INSERT INTO inbox_rules (user_id, conditions, actions) VALUES ($1, $2, $3)`, [
      userId,
      JSON.stringify([{ field: 'subject', operator: 'contains', value: `receipt ${token}` }]),
      JSON.stringify([{ type: 'move', value: 'Archive' }]),
    ]);
    await pool.query('INSERT INTO block_list (user_id, email_address) VALUES ($1, $2)', [userId, blocked]);

    // Already there before the first sync: it matches the rule, but a backfill is not new mail.
    const old = `<old-${token}@lab.test>`;
    await other.add('INBOX', mail(old, 'Shop <shop@lab.test>', `Old receipt ${token}`));

    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      // A small pool: Dovecot counts connections per user, and the lab mailboxes are shared.
      timings: { poolSize: 2 },
      backfill: { batchSize: 500, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    });
    const filed = `<filed-${token}@lab.test>`;
    const kept = `<kept-${token}@lab.test>`;
    const spam = `<spam-${token}@lab.test>`;
    const events: EngineEvent[] = [];
    engine.on('new_messages', (e) => events.push(e));
    engine.on('sync_complete', (e) => events.push(e));
    try {
      await engine.start(accountId);
      await until(async () => (await folderOf(old)) === 'INBOX', 30_000, 'the first INBOX sync');
      await until(() => engine.health(accountId).idling, 10_000, 'IDLE');
      // The first sync announces the newest unread as a connect did (#122), unscreened: the rules never see it.
      const first = events.flatMap((e) =>
        e.type === 'new_messages' ? e.messages.map((m) => m.subject) : [],
      );
      expect(first).toContain(`Old receipt ${token}`);
      expect(await folderOf(old)).toBe('INBOX');
      events.length = 0;

      await other.add('INBOX', mail(filed, 'Shop <shop@lab.test>', `Receipt ${token}`));
      await other.add('INBOX', mail(kept, 'Friend <friend@lab.test>', `Hello ${token}`));
      await other.add('INBOX', mail(spam, `Spammer <${blocked}>`, `Buy now ${token}`));
      // Mailbox connections are counted per user: leave them to the engine.
      await other.close();

      await until(async () => (await folderOf(filed)) === 'Archive', 10_000, 'the rule to file its message');
      await until(async () => (await folderOf(spam)) === 'Trash', 10_000, 'the blocked sender in Trash');
      await until(async () => (await folderOf(kept)) === 'INBOX', 10_000, 'the other message');
      const announced = await until(
        () =>
          events.find(
            (e) => e.type === 'new_messages' && e.messages.some((m) => m.subject === `Hello ${token}`),
          ),
        10_000,
        'new_messages for the kept message',
      );
      expect(announced).toMatchObject({ folder: 'INBOX' });
      if (announced.type !== 'new_messages') throw new Error('unreachable');
      expect(announced.alertMessages.map((m) => m.subject)).toContain(`Hello ${token}`);

      // Nothing the rules took out of INBOX was announced or alerted, and the list was told to reload.
      const named = events.flatMap((e) =>
        e.type === 'new_messages' ? [...e.messages, ...e.alertMessages].map((m) => m.subject) : [],
      );
      expect(named).not.toContain(`Receipt ${token}`);
      expect(named).not.toContain(`Buy now ${token}`);
      expect(events.some((e) => e.type === 'sync_complete')).toBe(true);
    } finally {
      await engine.stop(accountId);
      await engine.shutdown();
    }

    reader = await connect({ user: USER });
    // On the server too: filed in Archive, blocked in Trash, the rest and the old message in INBOX.
    expect(await onServer('INBOX', filed)).toEqual([]);
    expect(await onServer('Archive', filed)).toHaveLength(1);
    expect(await onServer('INBOX', spam)).toEqual([]);
    expect(await onServer('Trash', spam)).toHaveLength(1);
    expect(await onServer('INBOX', kept)).toHaveLength(1);
    expect(await onServer('INBOX', old)).toHaveLength(1);
    expect(await folderOf(old)).toBe('INBOX');
    await reader.logout().catch(() => {});
  }, 90_000);

  it('hands a new invitation to onNewMessages with its calendar part from BODYSTRUCTURE', async () => {
    const seen: NewMessagesEvent[] = [];
    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      timings: { poolSize: 2 },
      backfill: { batchSize: 500, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
      onNewMessages: async (e) => {
        seen.push(e);
      },
    });
    const messageId = `<invite-${Date.now()}-${Math.random().toString(36).slice(2)}@lab.test>`;
    try {
      await engine.start(accountId);
      await until(() => engine.health(accountId).idling, 30_000, 'IDLE');
      const sender = await OtherClient.open({ user: USER });
      try {
        await sender.add(
          'INBOX',
          [
            `Message-ID: ${messageId}`,
            'From: Organizer <org@lab.test>',
            `To: ${USER}@lab.test`,
            'Subject: Invitation: planning',
            'Date: Tue, 01 Dec 2026 10:00:00 +0000',
            'MIME-Version: 1.0',
            'Content-Type: multipart/alternative; boundary="b"',
            '',
            '--b',
            'Content-Type: text/plain; charset=utf-8',
            '',
            'You are invited.',
            '--b',
            'Content-Type: text/calendar; charset=utf-8; method=REQUEST',
            '',
            'BEGIN:VCALENDAR',
            'METHOD:REQUEST',
            'BEGIN:VEVENT',
            'UID:planning@lab.test',
            'DTSTART:20261210T100000Z',
            'SUMMARY:Planning',
            'END:VEVENT',
            'END:VCALENDAR',
            '--b--',
            '',
          ].join('\r\n'),
        );
      } finally {
        await sender.close();
      }
      const hit = await until(
        () => seen.flatMap((e) => e.messages).find((m) => m.ref.messageId === messageId),
        10_000,
        'the invitation hook',
      );
      expect(hit.ref).toMatchObject({ accountId, folder: 'INBOX' });
      expect(hit.calendarParts).toEqual([
        { partId: '2', method: 'REQUEST', charset: 'utf-8', size: expect.any(Number) },
      ]);
      const row = await pool.query('SELECT uid::int AS uid FROM messages WHERE id = $1', [hit.rowId]);
      expect(row.rows[0]?.uid).toBe(hit.ref.uid);
    } finally {
      await engine.stop(accountId);
      await engine.shutdown();
    }
  }, 90_000);

  it('an invitation a rule files away reaches the hook with its destination ref, and fetchParts reads it there', async () => {
    const token = `inv-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await pool.query(`INSERT INTO inbox_rules (user_id, conditions, actions) VALUES ($1, $2, $3)`, [
      userId,
      JSON.stringify([{ field: 'subject', operator: 'contains', value: `filed invite ${token}` }]),
      JSON.stringify([{ type: 'move', value: 'Archive' }]),
    ]);
    const seen: NewMessagesEvent[] = [];
    const engine = createMailEngine({
      db,
      config: { encryptionKey: KEY },
      log: silent,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      timings: { poolSize: 2 },
      backfill: { batchSize: 500, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
      onNewMessages: async (e) => {
        seen.push(e);
      },
    });
    const messageId = `<${token}@lab.test>`;
    try {
      await engine.start(accountId);
      await until(() => engine.health(accountId).idling, 30_000, 'IDLE');
      const sender = await OtherClient.open({ user: USER });
      try {
        await sender.add(
          'INBOX',
          [
            `Message-ID: ${messageId}`,
            'From: Organizer <org@lab.test>',
            `To: ${USER}@lab.test`,
            `Subject: Filed invite ${token}`,
            'Date: Tue, 01 Dec 2026 10:00:00 +0000',
            'MIME-Version: 1.0',
            'Content-Type: multipart/alternative; boundary="b"',
            '',
            '--b',
            'Content-Type: text/plain; charset=utf-8',
            '',
            'You are invited.',
            '--b',
            'Content-Type: text/calendar; charset=utf-8; method=REQUEST',
            '',
            'BEGIN:VCALENDAR',
            'METHOD:REQUEST',
            'END:VCALENDAR',
            '--b--',
            '',
          ].join('\r\n'),
        );
      } finally {
        await sender.close();
      }
      const hit = await until(
        () => seen.flatMap((e) => e.messages).find((m) => m.ref.messageId === messageId),
        15_000,
        'the invitation hook',
      );
      expect(hit.ref).toMatchObject({ accountId, folder: 'Archive' });
      expect(seen.find((e) => e.messages.includes(hit))?.folder).toBe('Archive');
      const parts = await engine.fetchParts(hit.ref, ['2']);
      expect(Buffer.from(parts[0]?.data ?? []).toString()).toContain('BEGIN:VCALENDAR');
    } finally {
      await engine.stop(accountId);
      await engine.shutdown();
    }
  }, 90_000);
});
