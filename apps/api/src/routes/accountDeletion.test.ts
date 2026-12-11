// A user's own account deletion on a real schema (PGlite, or the server in PLIMAIL_TEST_DATABASE_URL):
// specs/api/auth.md#account-deletion. Password and second factor, the sign-in's limits, the grace period, the
// last administrator, the tick that deletes every row of the user and never asks the mail server anything.
import { createLogger, type Database } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_DELETION_GRACE_MS, runDueAccountDeletions } from '../auth/accountDeletion.ts';
import { hashPassword } from '../auth/password.ts';
import { EngineMailConnections } from '../auth/services.ts';
import { encryptTotpSecret, newTotpSecret } from '../auth/totp.ts';
import { backgroundIdle } from '../background.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestAuthServices,
  createTestDeps,
  jsonOf,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const PASSWORD = 'password-123';
const PATH = '/api/auth/account/deletion';
const DAY = 24 * 60 * 60 * 1000;

let testDb: TestDb;
let db: Database;
let hash: string;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  hash = await hashPassword(PASSWORD, 4);
});

afterAll(async () => {
  await testDb?.close();
});

beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions, instance_keys CASCADE`.execute(db);
});

afterEach(async () => {
  await backgroundIdle();
});

let clock = Date.now();

function build() {
  clock = Date.now();
  const deps = createTestDeps({}, db);
  (deps as { users: unknown }).users = new PgUserDirectory(db, createLogger({ logLevel: 'silent' }));
  deps.auth = createTestAuthServices(() => clock);
  // The real stop path, on the fake engine: what reaches the "server" is recorded in `engine.calls`.
  (deps.auth as { mail: unknown }).mail = new EngineMailConnections(db, deps.engine, deps.log);
  return { app: createTestApp(deps).app, deps };
}

type App = ReturnType<typeof build>['app'];

class Browser {
  readonly cookies = new Map<string, string>();
  readonly app: App;
  constructor(app: App) {
    this.app = app;
  }
  async req(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { ...XRW };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair = ''] = c.split(';');
      const eq = pair.indexOf('=');
      this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    // biome-ignore lint/suspicious/noExplicitAny: read loosely
    const json: any = await jsonOf(res);
    return { status: res.status, body: json, headers: res.headers };
  }
  get = (path: string) => this.req('GET', path);
  post = (path: string, body: unknown = {}) => this.req('POST', path, body);
  del = (path: string) => this.req('DELETE', path);
  schedule = (extra: Record<string, unknown> = {}) =>
    this.post(PATH, { password: PASSWORD, confirmation: 'supprimer', ...extra });
}

/** A user signed in on a browser; `totp` turns two-factor on after the sign-in. */
async function user(
  app: App,
  username: string,
  opts: { admin?: boolean; totp?: boolean; recoveryEmail?: string; passwordHash?: string | null } = {},
) {
  const { id } = await db
    .insertInto('users')
    .values({
      username,
      password_hash: hash,
      is_admin: opts.admin ?? false,
      recovery_email: opts.recoveryEmail ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const b = new Browser(app);
  expect((await b.post('/api/auth/login', { username, password: PASSWORD })).status).toBe(200);
  const secret = newTotpSecret();
  if (opts.totp) {
    await db
      .updateTable('users')
      .set({ totp_enabled: true, totp_secret: encryptTotpSecret(secret, TEST_ENCRYPTION_KEY) })
      .where('id', '=', id)
      .execute();
  }
  if (opts.passwordHash !== undefined) {
    await db.updateTable('users').set({ password_hash: opts.passwordHash }).where('id', '=', id).execute();
  }
  return { id, b, secret };
}

const pending = async (userId: string) =>
  (
    await sql<{
      scheduled_for: Date;
    }>`SELECT scheduled_for FROM account_deletions WHERE user_id = ${userId}`.execute(db)
  ).rows[0]?.scheduled_for ?? null;

const events = async (type: string) => {
  await backgroundIdle();
  return (
    await sql<{ n: number }>`SELECT count(*)::int AS n FROM auth_events WHERE event_type = ${type}`.execute(
      db,
    )
  ).rows[0]?.n;
};

const exists = async (userId: string) =>
  (await db.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst()) !== undefined;

describe('scheduling', () => {
  it('needs the password, then schedules for the grace period, and says when', async () => {
    const { app } = build();
    const { id, b } = await user(app, 'alice');
    expect((await b.get(PATH)).body).toEqual({ scheduledFor: null });
    const r = await b.schedule();
    expect(r.status).toBe(200);
    expect(r.body.scheduledFor).toBe(new Date(clock + ACCOUNT_DELETION_GRACE_MS).toISOString());
    expect(ACCOUNT_DELETION_GRACE_MS).toBe(7 * DAY);
    expect((await b.get(PATH)).body).toEqual({ scheduledFor: r.body.scheduledFor });
    expect((await pending(id))?.toISOString()).toBe(r.body.scheduledFor);
    expect(await events('account_deletion_scheduled')).toBe(1);
  });

  it('refuses a wrong password with 403, schedules nothing and logs the attempt', async () => {
    const { app } = build();
    const { id, b } = await user(app, 'alice');
    const r = await b.schedule({ password: 'not-the-password' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('wrong_password');
    expect(await pending(id)).toBeNull();
    expect(await events('account_deletion_fail')).toBe(1);
  });

  it('counts wrong passwords against the sign-in limit: the 11th try is refused, even a right one', async () => {
    const { app } = build();
    const { id, b } = await user(app, 'alice');
    for (let i = 0; i < 10; i++) expect((await b.schedule({ password: `wrong-${i}` })).status).toBe(403);
    const r = await b.schedule();
    expect(r.status).toBe(429);
    expect(r.body.code).toBe('rate_limited');
    expect(r.headers.get('retry-after')).toBeTruthy();
    expect(await pending(id)).toBeNull();
  });

  it('needs the typed word and a password, and a recent sign-in does not stand in for it', async () => {
    const { app } = build();
    const { id, b } = await user(app, 'alice');
    const noWord = await b.post(PATH, { password: PASSWORD, confirmation: 'delete' });
    expect([noWord.status, noWord.body.code]).toEqual([400, 'confirmation_required']);
    // Signed in a moment ago: the 10-minute re-authentication of other routes does not apply.
    const noPassword = await b.post(PATH, { password: '', confirmation: 'supprimer' });
    expect([noPassword.status, noPassword.body.code]).toEqual([400, 'password_required']);
    expect((await b.post(PATH, { confirmation: 'supprimer' })).status).toBe(400);
    expect(await pending(id)).toBeNull();
  });

  it('refuses an account without a password (single sign-on) cleanly', async () => {
    const { app } = build();
    const { id, b } = await user(app, 'alice', { passwordHash: null });
    const r = await b.schedule();
    expect([r.status, r.body.code]).toEqual([400, 'no_password']);
    expect(await pending(id)).toBeNull();
  });

  it('keeps the first date when asked again', async () => {
    const { app } = build();
    const { b } = await user(app, 'alice');
    const first = await b.schedule();
    clock += DAY;
    const again = await b.schedule();
    expect(again.status).toBe(200);
    expect(again.body.scheduledFor).toBe(first.body.scheduledFor);
    expect(await events('account_deletion_scheduled')).toBe(1);
  });

  it('mails a notice to the recovery address', async () => {
    const { app, deps } = build();
    const { b } = await user(app, 'alice', { recoveryEmail: 'alice@example.test' });
    expect((await b.schedule()).status).toBe(200);
    await vi.waitFor(() => expect(deps.auth.mailer.sent).toHaveLength(1));
    expect(deps.auth.mailer.sent[0]?.to).toBe('alice@example.test');
    expect(deps.auth.mailer.sent[0]?.subject).toBe('Your Plimail account will be deleted');
  });

  it('answers the same without a configured system email', async () => {
    const { app, deps } = build();
    deps.auth.mailer.fail = true;
    const { id, b } = await user(app, 'alice', { recoveryEmail: 'alice@example.test' });
    expect((await b.schedule()).status).toBe(200);
    expect(await pending(id)).not.toBeNull();
  });
});

describe('two-factor', () => {
  it('needs the code when two-factor is on, and refuses a wrong one with 403', async () => {
    const { app } = build();
    const { id, b, secret } = await user(app, 'alice', { totp: true });
    const none = await b.schedule();
    expect([none.status, none.body.code]).toEqual([400, 'code_required']);
    const wrong = await b.schedule({ code: '000000' });
    expect([wrong.status, wrong.body.code]).toEqual([403, 'wrong_code']);
    expect(await pending(id)).toBeNull();
    expect(await events('account_deletion_fail')).toBe(1);
    const code = await generate({ secret, epoch: Math.floor(clock / 1000) });
    const ok = await b.schedule({ code });
    expect(ok.status).toBe(200);
    expect(await pending(id)).not.toBeNull();
  });

  it('refuses a wrong password before it looks at the code', async () => {
    const { app } = build();
    const { id, b, secret } = await user(app, 'alice', { totp: true });
    const code = await generate({ secret, epoch: Math.floor(clock / 1000) });
    const r = await b.schedule({ password: 'not-the-password', code });
    expect([r.status, r.body.code]).toEqual([403, 'wrong_password']);
    expect(await pending(id)).toBeNull();
  });

  it('shares the sign-in second factor budget: the 6th code in 15 minutes is refused, even a right one', async () => {
    const { app } = build();
    const { id, b, secret } = await user(app, 'alice', { totp: true });
    for (let i = 0; i < 5; i++) expect((await b.schedule({ code: '000000' })).status).toBe(403);
    const code = await generate({ secret, epoch: Math.floor(clock / 1000) });
    const r = await b.schedule({ code });
    expect([r.status, r.body.code]).toEqual([429, 'rate_limited']);
    expect(await pending(id)).toBeNull();
  });

  it('fails closed when the two-factor secret cannot be read', async () => {
    const { app } = build();
    const { id, b } = await user(app, 'alice', { totp: true });
    // Encrypted under another key: what a changed ENCRYPTION_KEY leaves behind.
    const foreign = encryptTotpSecret(newTotpSecret(), 'ab'.repeat(32));
    await db.updateTable('users').set({ totp_secret: foreign }).where('id', '=', id).execute();
    const r = await b.schedule({ code: '123456' });
    expect(r.status).toBe(500);
    expect(await pending(id)).toBeNull();
  });
});

describe('cancelling and ownership', () => {
  it('cancels, logs it, and the status says nothing is pending', async () => {
    const { app } = build();
    const { id, b } = await user(app, 'alice');
    await b.schedule();
    expect((await b.del(PATH)).body).toEqual({ ok: true });
    expect(await pending(id)).toBeNull();
    expect((await b.get(PATH)).body).toEqual({ scheduledFor: null });
    expect(await events('account_deletion_cancelled')).toBe(1);
    // Nothing pending: the same answer, no event.
    expect((await b.del(PATH)).status).toBe(200);
    expect(await events('account_deletion_cancelled')).toBe(1);
  });

  it("one user never sees nor cancels another's deletion", async () => {
    const { app } = build();
    const alice = await user(app, 'alice');
    const bob = await user(app, 'bob');
    await alice.b.schedule();
    expect((await bob.b.get(PATH)).body).toEqual({ scheduledFor: null });
    expect((await bob.b.del(PATH)).status).toBe(200);
    expect(await pending(alice.id)).not.toBeNull();
    expect(await pending(bob.id)).toBeNull();
  });
});

describe('the last administrator', () => {
  it('cannot delete their account; with another admin they can, and that admin then cannot', async () => {
    const { app } = build();
    const a = await user(app, 'admin-a', { admin: true });
    const r = await a.b.schedule();
    expect([r.status, r.body.code]).toEqual([409, 'last_admin']);
    expect(await pending(a.id)).toBeNull();
    const b = await user(app, 'admin-b', { admin: true });
    expect((await a.b.schedule()).status).toBe(200);
    // a is leaving: b is now the last one.
    expect((await b.b.schedule()).status).toBe(409);
  });

  it('is checked again at the due date: the deletion is cancelled and the account stays', async () => {
    const { app, deps } = build();
    const a = await user(app, 'admin-a', { admin: true });
    const b = await user(app, 'admin-b', { admin: true });
    expect((await a.b.schedule()).status).toBe(200);
    await db.updateTable('users').set({ is_admin: false }).where('id', '=', b.id).execute();
    clock += ACCOUNT_DELETION_GRACE_MS + 1;
    expect(await runDueAccountDeletions(deps)).toBe(0);
    expect(await exists(a.id)).toBe(true);
    expect(await pending(a.id)).toBeNull();
    expect(await events('account_deletion_cancelled')).toBe(1);
  });
});

/** Every row of every table whose uuid or text column holds one of `ids`, as `table.column`. */
async function rowsNaming(ids: string[]): Promise<string[]> {
  const { rows: columns } = await testDb.pool.query(
    `SELECT c.table_name, c.column_name FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
        AND c.data_type IN ('uuid', 'text', 'character varying')
      ORDER BY 1, 2`,
  );
  const found: string[] = [];
  for (const { table_name: table, column_name: column } of columns) {
    const { rows } = await testDb.pool.query(
      `SELECT count(*)::int AS n FROM "${table}" WHERE "${column}"::text = ANY($1::text[])`,
      [ids],
    );
    if (rows[0].n > 0) found.push(`${table}.${column}`);
  }
  return found;
}

/** A mail account with a folder, two cached messages, a snooze, and DAV, contacts, rules and the rest around it. */
async function seed(userId: string, tag: string): Promise<string> {
  const q = testDb.pool.query.bind(testDb.pool);
  const account = (
    await q('INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, $2, $3) RETURNING id', [
      userId,
      tag,
      `${tag}@example.test`,
    ])
  ).rows[0].id as string;
  await q("INSERT INTO folders (account_id, path, name) VALUES ($1, 'INBOX', 'INBOX')", [account]);
  await q("INSERT INTO messages (account_id, uid, folder, message_id) VALUES ($1, 1, 'INBOX', $2)", [
    account,
    `<1.${tag}@example.test>`,
  ]);
  await q("INSERT INTO messages (account_id, uid, folder, message_id) VALUES ($1, 2, 'INBOX', $2)", [
    account,
    `<2.${tag}@example.test>`,
  ]);
  await q(
    `INSERT INTO snoozed_messages (user_id, account_id, message_id_header, original_folder, snooze_until)
     VALUES ($1, $2, $3, 'INBOX', NOW() + interval '1 day')`,
    [userId, account, `<1.${tag}@example.test>`],
  );
  const book = (await q('INSERT INTO address_books (user_id) VALUES ($1) RETURNING id', [userId])).rows[0].id;
  await q("INSERT INTO contacts (address_book_id, user_id, uid) VALUES ($1, $2, 'c1')", [book, userId]);
  const dav = (
    await q(
      `INSERT INTO caldav_accounts (user_id, name, server_url, username, password)
       VALUES ($1, 'dav', 'https://dav.example.test/', $2, 'x') RETURNING id`,
      [userId, tag],
    )
  ).rows[0].id;
  const cal = (
    await q(
      "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://dav.example.test/c/', 'c') RETURNING id",
      [dav, userId],
    )
  ).rows[0].id;
  await q(
    "INSERT INTO calendar_events (calendar_id, user_id, href, ical, range_start) VALUES ($1, $2, '/e.ics', 'BEGIN:VCALENDAR', NOW())",
    [cal, userId],
  );
  await q("INSERT INTO signatures (user_id, name) VALUES ($1, 'sig')", [userId]);
  await q('INSERT INTO inbox_rules (user_id) VALUES ($1)', [userId]);
  await q("INSERT INTO block_list (user_id, email_address) VALUES ($1, 'spam@example.test')", [userId]);
  await q(
    "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://push.example.test/1', 'k', 'a')",
    [userId],
  );
  return account;
}

describe('the deletion at the due date', () => {
  async function scheduled(deps: TestDeps, app: App) {
    const alice = await user(app, 'alice');
    const bob = await user(app, 'bob');
    const aliceAccount = await seed(alice.id, 'alice');
    const bobAccount = await seed(bob.id, 'bob');
    expect((await alice.b.schedule()).status).toBe(200);
    deps.engine.calls.length = 0;
    return { alice, bob, aliceAccount, bobAccount };
  }

  it('waits for the grace period: before it the account works and nothing is deleted', async () => {
    const { app, deps } = build();
    const { alice } = await scheduled(deps, app);
    clock += ACCOUNT_DELETION_GRACE_MS - 60_000;
    expect(await runDueAccountDeletions(deps)).toBe(0);
    expect(await exists(alice.id)).toBe(true);
    expect((await alice.b.get('/api/auth/me')).status).toBe(200);
    expect(deps.engine.calls).toEqual([]);
  });

  it('then deletes every row of the user and of their mail accounts, and only theirs', async () => {
    const { app, deps } = build();
    const { alice, bob, aliceAccount, bobAccount } = await scheduled(deps, app);
    const before = await rowsNaming([alice.id, aliceAccount]);
    expect(before).toEqual(
      expect.arrayContaining([
        'account_deletions.user_id',
        'email_accounts.user_id',
        'folders.account_id',
        'messages.account_id',
        'contacts.user_id',
        'calendar_events.user_id',
        'signatures.user_id',
        'push_subscriptions.user_id',
      ]),
    );
    const bobRows = await rowsNaming([bob.id, bobAccount]);
    clock += ACCOUNT_DELETION_GRACE_MS + 1;
    expect(await runDueAccountDeletions(deps)).toBe(1);
    expect(await rowsNaming([alice.id, aliceAccount])).toEqual([]);
    // Bob keeps everything (his pending deletion row aside, he has none).
    expect(await rowsNaming([bob.id, bobAccount])).toEqual(bobRows);
    expect(await events('account_deleted')).toBe(1);
    expect(
      (
        await sql<{ username: string; user_id: string | null }>`
          SELECT username, user_id FROM auth_events WHERE event_type = 'account_deleted'`.execute(db)
      ).rows,
    ).toEqual([{ username: 'alice', user_id: null }]);
  });

  it('closes the IMAP connections, the sessions and the sockets, and asks the mail server nothing else', async () => {
    const { app, deps } = build();
    const closeUser = vi.spyOn(deps.hub, 'closeUser');
    const { alice, aliceAccount } = await scheduled(deps, app);
    clock += ACCOUNT_DELETION_GRACE_MS + 1;
    expect(await runDueAccountDeletions(deps)).toBe(1);
    // The connection is closed; no delete, move, expunge, flag or append reached the server.
    expect(deps.engine.calls).toEqual([{ method: 'stop', args: [aliceAccount] }]);
    expect(closeUser).toHaveBeenCalledWith(alice.id);
    expect(await deps.sessions.destroyUser(alice.id)).toEqual([]);
    expect((await alice.b.get('/api/auth/me')).status).toBe(401);
  });

  it('starts the mail accounts again when the delete itself fails, and tries again at the next tick', async () => {
    const { app, deps } = build();
    const { alice, aliceAccount } = await scheduled(deps, app);
    clock += ACCOUNT_DELETION_GRACE_MS + 1;
    const real = db.transaction.bind(db);
    const tx = vi.spyOn(db, 'transaction').mockImplementationOnce(
      () =>
        ({
          execute: async () => {
            throw new Error('connection to the database lost');
          },
        }) as unknown as ReturnType<typeof real>,
    );
    expect(await runDueAccountDeletions(deps)).toBe(0);
    tx.mockRestore();
    expect(await exists(alice.id)).toBe(true);
    await vi.waitFor(() =>
      expect(deps.engine.calls).toEqual([
        { method: 'stop', args: [aliceAccount] },
        { method: 'start', args: [aliceAccount] },
      ]),
    );
    expect(await runDueAccountDeletions(deps)).toBe(1);
    expect(await exists(alice.id)).toBe(false);
  });

  it('does nothing for a deletion cancelled before the due date', async () => {
    const { app, deps } = build();
    const { alice } = await scheduled(deps, app);
    expect((await alice.b.del(PATH)).status).toBe(200);
    clock += ACCOUNT_DELETION_GRACE_MS + 1;
    expect(await runDueAccountDeletions(deps)).toBe(0);
    expect(await exists(alice.id)).toBe(true);
    expect(deps.engine.calls).toEqual([]);
  });
});
