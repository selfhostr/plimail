import { encrypt } from '@plimail/core';
// An iMIP invitation sent by POST /api/mail/send reaches the invitee's pending list while the invitee's
// account is already running (incremental sync: IDLE, not the first sync). Real engine on the lab's Dovecot,
// lab Postgres. Needs `pnpm lab:up`; runs with `pnpm --filter @plimail/api test:db`.
import { createMailEngine } from '@plimail/imap';
import { deliver, lab } from '@plimail/lab';
import { buildMessage, renderRaw, validateSendInput } from '@plimail/smtp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { catchUpInvites } from '../src/calendar/inviteRecorder.ts';
import { calendarRuntime } from '../src/calendar/runtime.ts';
import { engineInvitePartReader } from '../src/mail/inviteParts.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const USER = 'u1';
const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);

const silent = {
  debug() {},
  info() {},
  warn: (...a: unknown[]) => console.warn('[warn]', ...a),
  error: (...a: unknown[]) => console.error('[error]', ...a),
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

async function until<T>(get: () => Promise<T | undefined | null | false> | T, ms: number, what: string) {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const ics = (uid: string, start: Date) => {
  const z = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//lab//invite//EN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'SEQUENCE:0',
    `DTSTAMP:${z(new Date())}`,
    `DTSTART:${z(start)}`,
    `DTEND:${z(new Date(start.getTime() + 3600_000))}`,
    'SUMMARY:Planning',
    'ORGANIZER;CN=u2:mailto:u2@lab.test',
    'ATTENDEE;CN=u1;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:u1@lab.test',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
};

/** The raw message POST /api/mail/send puts on the wire for an invitation attached as `invite.ics`. */
async function sentInvite(uid: string, start: Date): Promise<string> {
  const input = validateSendInput({
    accountId: '00000000-0000-4000-8000-000000000000',
    to: ['u1@lab.test'],
    subject: `Invitation ${uid}`,
    body: 'You are invited.',
    attachments: [
      {
        filename: 'invite.ics',
        contentType: 'text/calendar; method=REQUEST',
        content: Buffer.from(ics(uid, start)).toString('base64'),
      },
    ],
  });
  const built = buildMessage(
    input,
    { fromName: 'u2', fromEmail: 'u2@lab.test', replyTo: null, signature: null, plaintextEmail: true },
    { sanitizeCompose: (h) => h, toText: (h) => h },
  );
  return (await renderRaw(built.mail)).toString('latin1');
}

describe.skipIf(!url)('invitations received during incremental sync (lab)', () => {
  const { db, pool, close } = testDb;
  const engine = createMailEngine({
    db,
    config: { encryptionKey: TEST_ENCRYPTION_KEY },
    log: silent,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    timings: { poolSize: 2 },
    backfill: { batchSize: 500, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 50 },
    onNewMessages: (e) => {
      return hookOn ? hook(e) : Promise.resolve();
    },
  });
  const deps = createTestDeps({}, db);
  Object.assign(deps, { engine });
  deps.calendar.parts = engineInvitePartReader(engine);
  const hook = calendarRuntime(deps).newMessagesHook();
  const { app } = createTestApp(deps);
  let hookOn = true;
  let userId = '';
  let accountId = '';

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('invite-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, 'u1', 'u1@lab.test', $2, $3, false, $4, $5) RETURNING id`,
      [userId, lab.host, lab.imap.port, USER, encrypt(lab.password, TEST_ENCRYPTION_KEY)],
    );
    accountId = a.rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await engine.stop(accountId).catch(() => {});
    await engine.shutdown().catch(() => {});
    await close?.();
  });

  it('lists an invitation attached as invite.ics that arrives while the account idles', async () => {
    await engine.start(accountId);
    await until(() => engine.health(accountId).idling, 60_000, 'IDLE after the first sync');

    const uid = `inv-${Date.now()}-${Math.random().toString(36).slice(2)}@lab.test`;
    const text = await sentInvite(uid, new Date(Date.now() + 3 * 86400_000));
    await deliver(USER, text, { from: 'u2@lab.test' });

    const row = await until(
      async () =>
        (
          await pool.query(
            `SELECT m.id, m.folder, m.uid, i.parts FROM messages m LEFT JOIN mail_invites i ON i.message_id = m.id
             WHERE m.account_id = $1 AND m.subject = $2`,
            [accountId, `Invitation ${uid}`],
          )
        ).rows[0],
      20_000,
      'the message row',
    );
    await until(
      async () =>
        (await pool.query('SELECT 1 FROM mail_invites WHERE message_id = $1', [row.id])).rows.length,
      10_000,
      'the mail_invites row',
    );

    deps.users.add(userId);
    const cookie = await loginCookie(deps, { userId });
    const res = await app.request('/api/calendar/invitations', { headers: { Cookie: cookie } });
    const body = (await res.json()) as { invitations: Array<{ uid: string }> };
    expect(body.invitations.map((i) => i.uid)).toContain(uid);
  }, 120_000);
  it('the catch-up records an invitation the hook missed', async () => {
    hookOn = false;
    const uid = `inv-cu-${Date.now()}-${Math.random().toString(36).slice(2)}@lab.test`;
    const text = await sentInvite(uid, new Date(Date.now() + 10 * 86400_000));
    await deliver(USER, text, { from: 'u2@lab.test' });
    const row = await until(
      async () =>
        (
          await pool.query('SELECT id FROM messages WHERE account_id = $1 AND subject = $2', [
            accountId,
            `Invitation ${uid}`,
          ])
        ).rows[0],
      20_000,
      'the message row',
    );
    expect((await pool.query('SELECT 1 FROM mail_invites WHERE message_id = $1', [row.id])).rows.length).toBe(
      0,
    );
    const rt = calendarRuntime(deps);
    await catchUpInvites({ db, engine, mailInvites: rt.mailInvites, log: silent });
    const cookie = await loginCookie(deps, { userId });
    const res = await app.request('/api/calendar/invitations', { headers: { Cookie: cookie } });
    const body = (await res.json()) as { invitations: Array<{ uid: string }> };
    expect(body.invitations.map((i) => i.uid)).toContain(uid);
  }, 120_000);
});
