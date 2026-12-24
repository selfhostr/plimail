// The original of a reply or a forward is marked once the mail left (specs/api/mail-send.md, `handled`):
// `\Answered`, `$ReplyAll`, `$Forwarded` on the lab Dovecot, in the cached row, in a `message_flags` event and on
// the list and reader rows. Real mail engine, Postgres and Mailpit. Needs `pnpm lab:up`, runs with
// `pnpm --filter @plimail/api test:db`.
import { randomUUID } from 'node:crypto';
import type { WsServerEvent } from '@plimail/contract';
import { encrypt } from '@plimail/core';
import { createMailEngine } from '@plimail/imap';
import { connect, lab, labUser } from '@plimail/lab';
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
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
const lease = labUser('answered');
const XRW = { 'X-Requested-With': 'Plimail' };

const silent = {
  debug() {},
  info() {},
  warn: (...a: unknown[]) => console.warn('[warn]', ...a),
  error: (...a: unknown[]) => console.error('[error]', ...a),
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const stamp = Date.now();
const ids = {
  reply: `<reply-${stamp}@lab.test>`,
  forward: `<forward-${stamp}@lab.test>`,
  held: `<held-${stamp}@lab.test>`,
  cancelled: `<cancelled-${stamp}@lab.test>`,
  scheduled: `<scheduled-${stamp}@lab.test>`,
  stale: `<stale-${stamp}@lab.test>`,
  gone: `<gone-${stamp}@lab.test>`,
};

const message = (id: string) =>
  Buffer.from(
    [
      'From: Someone <someone@lab.test>',
      `To: ${lease.user}@lab.test`,
      `Subject: original ${id}`,
      `Message-ID: ${id}`,
      'Date: Tue, 03 Feb 2015 09:30:00 +0000',
      '',
      'Body of the original.',
      '',
    ].join('\r\n'),
  );

/** The flags the server holds now on the INBOX message with this Message-ID. */
async function serverFlags(messageId: string): Promise<string[]> {
  const client = await connect({ user: lease.user });
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      for await (const m of client.fetch('1:*', { envelope: true, flags: true }))
        if (m.envelope?.messageId === messageId) return [...(m.flags ?? [])].sort();
      return [];
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
}

async function until<T>(what: string, read: () => Promise<T | null | undefined>, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v !== null && v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`${what}: timed out`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe.skipIf(!url)('the original is marked answered or forwarded once the mail left (lab)', () => {
  const { db, pool, close } = testDb;
  const engine = createMailEngine({
    db,
    config: { encryptionKey: TEST_ENCRYPTION_KEY },
    log: silent,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    timings: { poolSize: 2 },
  });
  const deps = createTestDeps({}, db);
  Object.assign(deps, { engine });
  const accounts = new PgAccountStore(db);
  const store = sendStore(accountsOf(accounts), new PgSendStore(db));
  const events: Array<{ userId: string; event: WsServerEvent }> = [];
  const send = createSendServices({
    store,
    mailbox: engineMailbox(engine),
    smtp: smtpConnector(store, TEST_ENCRYPTION_KEY, {}, silent),
    key: TEST_ENCRYPTION_KEY,
    push: (userId, event) => {
      events.push({ userId, event });
      deps.hub.send(userId, event);
    },
    log: silent,
    db,
    later: () => {},
  });
  deps.send = send;
  const sender = new ScheduledSender({
    ...send.deliver,
    db,
    key: TEST_ENCRYPTION_KEY,
    mailer: scheduledMailer(send, silent),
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
  const rowOf = async (messageId: string) =>
    (
      await pool.query(
        `SELECT id, flags FROM messages WHERE account_id = $1 AND folder = 'INBOX' AND message_id = $2`,
        [accountId, messageId],
      )
    ).rows[0] as { id: string; flags: string[] } | undefined;
  const reply = (messageId: string, kind: 'reply' | 'replyAll' | 'forward', extra: object = {}) =>
    call('POST', '/api/mail/send', {
      accountId,
      to: ['rcpt@lab.test'],
      subject: `${kind} ${randomUUID()}`,
      body: 'An answer.',
      handled: { messageId, kind },
      ...extra,
    });

  beforeAll(async () => {
    const client = await connect({ user: lease.user });
    try {
      for (const id of Object.values(ids)) await client.append('INBOX', message(id), []);
    } finally {
      await client.logout().catch(() => {});
    }
    const u = await pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `answered-${randomUUID()}`,
    ]);
    userId = u.rows[0].id;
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
      email_address: `${lease.user}@lab.test`,
      color: '#000000',
      icon: null,
      protocol: 'imap',
      imap_host: lab.host,
      imap_port: lab.imap.port,
      imap_tls: false,
      imap_skip_tls_verify: false,
      smtp_host: lab.host,
      smtp_port: lab.smtp.port,
      smtp_tls: 'none',
      auth_user: lease.user,
      auth_pass: encrypt(lab.password, TEST_ENCRYPTION_KEY) as string,
      smtp_auth_user: null,
      smtp_auth_pass: null,
      signature: null,
      signature_enabled: false,
    });
    accountId = acc.id;
    await engine.start(accountId);
    for (const id of Object.values(ids)) await until(`row ${id}`, () => rowOf(id));
  }, 120_000);

  afterAll(async () => {
    await sender.stop(1000);
    await engine.stop(accountId).catch(() => {});
    await engine.shutdown().catch(() => {});
    await lease.dispose();
    if (userId) await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await close?.();
  });

  it('a reply sets \\Answered on the server, in the row, in an event, on the list and in the reader', async () => {
    const row = (await rowOf(ids.reply)) as { id: string };
    expect((await reply(row.id, 'reply')).status).toBe(200);
    expect(await serverFlags(ids.reply)).toContain('\\Answered');
    expect((await rowOf(ids.reply))?.flags).toContain('\\Answered');
    expect(events.map((e) => e.event)).toContainEqual({
      type: 'message_flags',
      accountId,
      changes: [{ id: row.id, is_answered: true }],
    });
    const detail = (await (await call('GET', `/api/mail/messages/${row.id}`)).json()) as Record<
      string,
      unknown
    >;
    expect(detail).toMatchObject({ is_answered: true, is_forwarded: false, is_replied_all: false });
    const list = (await (
      await call('GET', `/api/mail/messages?accountId=${accountId}&folder=INBOX&limit=50`)
    ).json()) as { messages: Array<Record<string, unknown>> };
    expect(list.messages.find((m) => m.id === row.id)).toMatchObject({ is_answered: true });
  });

  it('a forward sets $Forwarded (Dovecot keeps any keyword: \\* in PERMANENTFLAGS)', async () => {
    const row = (await rowOf(ids.forward)) as { id: string };
    expect((await reply(row.id, 'forward')).status).toBe(200);
    expect(await serverFlags(ids.forward)).toEqual(['$Forwarded']);
    expect((await rowOf(ids.forward))?.flags).toContain('$Forwarded');
    const detail = (await (await call('GET', `/api/mail/messages/${row.id}`)).json()) as Record<
      string,
      unknown
    >;
    expect(detail).toMatchObject({ is_answered: false, is_forwarded: true });
  });

  it('an undo-send hold marks the original only once it went out, and a cancelled one never', async () => {
    const held = (await rowOf(ids.held)) as { id: string };
    const res = await reply(held.id, 'reply', { undoSeconds: 2 });
    expect(res.status).toBe(202);
    // Still in the undo window: nothing on the original yet.
    expect(await serverFlags(ids.held)).toEqual([]);
    expect((await rowOf(ids.held))?.flags ?? []).not.toContain('\\Answered');
    await until('held reply marked', async () =>
      ((await rowOf(ids.held))?.flags ?? []).includes('\\Answered') ? true : null,
    );
    expect(await serverFlags(ids.held)).toContain('\\Answered');

    const cancelled = (await rowOf(ids.cancelled)) as { id: string };
    const queued = await reply(cancelled.id, 'forward', { undoSeconds: 2 });
    expect(queued.status).toBe(202);
    const first = (await queued.json()) as { pendingId: string };
    expect((await call('POST', `/api/mail/send/${first.pendingId}/cancel`, {})).status).toBe(200);
    await new Promise((r) => setTimeout(r, 3_000));
    expect(await serverFlags(ids.cancelled)).toEqual([]);
    expect((await rowOf(ids.cancelled))?.flags ?? []).not.toContain('$Forwarded');
  });

  it('a scheduled reply to all marks the original when the sender delivers it, not when it is scheduled', async () => {
    const row = (await rowOf(ids.scheduled)) as { id: string };
    const created = await call('POST', '/api/mail/scheduled', {
      accountId,
      to: ['rcpt@lab.test'],
      subject: `scheduled ${randomUUID()}`,
      body: 'Later.',
      sendAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      clientKey: randomUUID(),
      handled: { messageId: row.id, kind: 'replyAll' },
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(await serverFlags(ids.scheduled)).toEqual([]);
    await pool.query("UPDATE scheduled_messages SET due_at = now() - interval '1 second' WHERE id = $1", [
      id,
    ]);
    await sender.tick();
    await sender.idle();
    expect(await serverFlags(ids.scheduled)).toEqual(['$ReplyAll', '\\Answered']);
    expect((await rowOf(ids.scheduled))?.flags).toEqual(expect.arrayContaining(['\\Answered', '$ReplyAll']));
  });

  it('a reply whose original was expunged meanwhile caches no \\Answered and announces nothing', async () => {
    const row = (await rowOf(ids.gone)) as { id: string };
    const client = await connect({ user: lease.user });
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const uids = await client.search({ header: { 'message-id': ids.gone } }, { uid: true });
        await client.messageDelete(uids || [], { uid: true });
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => {});
    }
    const before = events.length;
    expect((await reply(row.id, 'reply')).status).toBe(200);
    expect((await rowOf(ids.gone))?.flags ?? []).not.toContain('\\Answered');
    const marked = events
      .slice(before)
      .filter((e) => e.event.type === 'message_flags')
      .flatMap((e) => (e.event as { changes: Array<Record<string, unknown>> }).changes)
      .filter((c) => c.id === row.id);
    expect(marked).toEqual([]);
  });

  // Last: the folder's cached UIDVALIDITY is made stale, which the next sync of INBOX repairs.
  it('a reply whose original has a stale UIDVALIDITY marks nothing: not on the server, the row or an event', async () => {
    const row = (await rowOf(ids.stale)) as { id: string };
    const validity = async () =>
      Number(
        (
          await pool.query(`SELECT uid_validity FROM folders WHERE account_id = $1 AND path = 'INBOX'`, [
            accountId,
          ])
        ).rows[0].uid_validity,
      );
    const stale = (await validity()) + 1000;
    // Every write gives the stale value, the engine's included: its next look at INBOX, often under way since the
    // tests before, puts the true one back, and the reply would then rightly mark the message.
    await pool.query(`CREATE FUNCTION keep_stale() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.uid_validity := ${stale}; RETURN NEW; END $$`);
    await pool.query(
      `CREATE TRIGGER keep_stale BEFORE INSERT OR UPDATE ON folders FOR EACH ROW EXECUTE FUNCTION keep_stale()`,
    );
    await pool.query('UPDATE folders SET uid_validity = uid_validity WHERE account_id = $1', [accountId]);
    const before = events.length;
    expect((await reply(row.id, 'replyAll')).status).toBe(200);
    expect(await serverFlags(ids.stale)).toEqual([]);
    expect(await validity()).toBe(stale);
    expect((await rowOf(ids.stale))?.flags ?? []).not.toContain('\\Answered');
    const marked = events
      .slice(before)
      .filter((e) => e.event.type === 'message_flags')
      .flatMap((e) => (e.event as { changes: Array<Record<string, unknown>> }).changes)
      .filter((c) => c.is_answered === true || c.is_replied_all === true);
    expect(marked).toEqual([]);
  });
});
