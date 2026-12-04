// Admin backup and restore on real databases (PGlite, or the lab server with PLIMAIL_TEST_DATABASE_URL):
// a backup of one instance restored into a fresh one under another ENCRYPTION_KEY gives the same logical
// data, and every refusal (passphrase, checksum, bomb, rights, confirmation, concurrent job) holds.
import { randomUUID } from 'node:crypto';
import { createLogger, decrypt, encrypt } from '@plimail/core';
import { aad, open, seal } from '@plimail/smtp';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { packArchive, sha256Hex, unpackArchive } from '../backup/archive.ts';
import { collect } from '../backup/export.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const KEY_A = 'aa'.repeat(32);
const KEY_B = 'bb'.repeat(32);
const PASSPHRASE = 'correct horse battery staple';
const ADMIN_PASSWORD = 'admin-password-1';
const XRW = { 'X-Requested-With': 'Plimail' };

type Instance = { t: TestDb; deps: TestDeps; app: ReturnType<typeof createTestApp>['app']; key: string };

let a: TestDb;
let b: TestDb;
let adminHash: string;

function instance(t: TestDb, key: string): Instance {
  const deps = createTestDeps({ encryptionKey: key }, t.db);
  const log = createLogger({ logLevel: 'silent' });
  (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, log);
  (deps as { backup: unknown }).backup = { kdfLogN: 10 };
  return { t, deps, app: createTestApp(deps).app, key };
}

async function wipe(t: TestDb) {
  await sql`TRUNCATE users, oidc_providers, system_settings, instance_keys, auth_events, sessions CASCADE`.execute(
    t.db,
  );
}

async function addUser(t: TestDb, username: string, isAdmin: boolean, extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  await t.db
    .insertInto('users')
    .values({ id, username, is_admin: isAdmin, password_hash: adminHash, ...extra } as never)
    .execute();
  return id;
}

/** A browser of an admin: the session row, then the confirmation the backup routes ask for. */
async function adminBrowser(i: Instance, userId: string, username: string) {
  let cookie = await loginCookie(i.deps, { userId, username, isAdmin: true, sessionEpoch: 0 }, randomUUID());
  const call = async (
    method: string,
    path: string,
    init: { body?: string | Uint8Array; headers?: Record<string, string> } = {},
  ) => {
    const res = await i.app.request(path, {
      method,
      headers: { ...XRW, cookie, ...init.headers },
      body: init.body,
    });
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';')[0] ?? '';
      if (pair.startsWith('connect.sid=') && !/Expires=Thu, 01 Jan 1970/.test(c)) cookie = pair;
    }
    return res;
  };
  const json = (method: string, path: string, body: unknown) =>
    call(method, path, { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return { call, json, cookie: () => cookie };
}

async function confirmed(i: Instance, userId: string, username: string) {
  const br = await adminBrowser(i, userId, username);
  const res = await br.json('POST', '/api/admin/backup/confirm', { password: ADMIN_PASSWORD });
  expect(res.status).toBe(200);
  return br;
}

async function backupOf(
  br: Awaited<ReturnType<typeof adminBrowser>>,
  body: object = { passphrase: PASSPHRASE },
) {
  const prep = await br.json('POST', '/api/admin/backup/prepare', body);
  expect(prep.status).toBe(200);
  const { token } = (await jsonOf(prep)) as { token: string };
  const dl = await br.call('GET', `/api/admin/backup?token=${token}`);
  expect(dl.status).toBe(200);
  expect(dl.headers.get('content-type')).toBe('application/gzip');
  return Buffer.from(await dl.arrayBuffer());
}

const restore = (
  br: Awaited<ReturnType<typeof adminBrowser>>,
  file: Buffer,
  query: string,
  passphrase: string | null = PASSPHRASE,
) =>
  br.call('POST', `/api/admin/backup/restore?${query}`, {
    body: new Uint8Array(file),
    headers: {
      'Content-Type': 'application/gzip',
      ...(passphrase ? { 'X-Backup-Passphrase': encodeURIComponent(passphrase) } : {}),
    },
  });

/** Every carried row, secrets in clear: what "the same logical data" means. */
async function logical(t: TestDb, key: string) {
  const got = await collect(t.db, {
    encryptionKey: key,
    includeSecrets: true,
    log: createLogger({ logLevel: 'silent' }),
  });
  return { lines: Object.fromEntries(got.lines), secrets: got.secrets, files: got.files, counts: got.counts };
}

const SCHEDULED = {
  v: 1,
  messageId: '<m1@example.com>',
  to: ['bob@example.com'],
  subject: 'Later',
  body: 'Hi',
};

/** An instance with something in every carried kind, plus cache and session rows that must not travel. */
async function seed(t: TestDb, key: string) {
  const admin = await addUser(t, 'rox', true, { preferences: JSON.stringify({ unifiedAccounts: ['x'] }) });
  const alice = await addUser(t, 'alice', false, {
    totp_secret: encrypt('JBSWY3DPEHPK3PXP', key),
    totp_enabled: true,
    lock_pin_hash: '$2b$10$pinhash',
    recovery_email: 'alice@example.org',
  });
  const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
  const provider = randomUUID();
  await q(
    `INSERT INTO oidc_providers (id, name, slug, issuer_url, client_id, client_secret) VALUES ($1, 'Corp', 'corp', 'https://id.example.com', 'plimail', $2)`,
    [provider, encrypt('oidc-secret', key)],
  );
  await q(
    `INSERT INTO user_identities (user_id, provider_id, issuer, subject) VALUES ($1, $2, 'https://id.example.com', 'sub-1')`,
    [alice, provider],
  );
  await q(`INSERT INTO instance_keys (name, value) VALUES ('totp_recovery_codes', $1)`, [
    encrypt(`totp-recovery-key:v1:${'cd'.repeat(32)}`, key),
  ]);
  await q(
    `INSERT INTO totp_recovery_codes (user_id, code_hash, secret_hash) VALUES ($1, 'code-hmac', 'secret-hmac')`,
    [alice],
  );
  await q(
    `INSERT INTO system_settings (key, value) VALUES ('registration_open', 'false'), ('system_email_config', $1)`,
    [
      JSON.stringify({
        host: 'smtp.example.com',
        port: 587,
        user: 'noreply',
        pass: encrypt('smtp-secret', key),
      }),
    ],
  );
  const sig = randomUUID();
  await q(`INSERT INTO signatures (id, user_id, name, html) VALUES ($1, $2, 'Work', '<p>Alice</p>')`, [
    sig,
    alice,
  ]);
  await q(
    `INSERT INTO signature_images (user_id, content_type, data, width, height) VALUES ($1, 'image/png', $2, 2, 2)`,
    [alice, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])],
  );
  const account = randomUUID();
  await q(
    `INSERT INTO email_accounts (id, user_id, name, email_address, imap_host, smtp_host, auth_user, auth_pass, auto_cc_addresses, folder_mappings, signature_id, sync_error)
     VALUES ($1, $2, 'Work', 'alice@example.com', 'imap.example.com', 'smtp.example.com', 'alice', $3, '{"cc@example.com"}', '{"sent":"Sent"}', $4, 'old error')`,
    [account, alice, encrypt('imap-secret', key), sig],
  );
  await q(`INSERT INTO account_aliases (account_id, name, email) VALUES ($1, 'Alias', 'alias@example.com')`, [
    account,
  ]);
  await q(`INSERT INTO account_notification_folders (account_id, folders) VALUES ($1, '{INBOX,Work}')`, [
    account,
  ]);
  await q(`INSERT INTO folder_sync_exclusions (account_id, path) VALUES ($1, 'Spam')`, [account]);
  await q(
    `INSERT INTO inbox_rules (user_id, account_id, name, conditions, actions) VALUES ($1, $2, 'r', '[{"field":"from"}]', '[]')`,
    [alice, account],
  );
  await q(`INSERT INTO block_list (user_id, email_address) VALUES ($1, 'spam@example.com')`, [alice]);
  const caldav = randomUUID();
  await q(
    `INSERT INTO caldav_accounts (id, user_id, name, server_url, username, password) VALUES ($1, $2, 'Cal', 'https://dav.example.com', 'alice', $3)`,
    [caldav, alice, encrypt('dav-secret', key)],
  );
  const cal = randomUUID();
  await q(`INSERT INTO calendars (id, account_id, user_id, url, name) VALUES ($1, $2, $3, '/cal/', 'Home')`, [
    cal,
    caldav,
    alice,
  ]);
  await q(
    `INSERT INTO calendar_events (calendar_id, user_id, href, ical, range_start) VALUES ($1, $2, '/cal/e.ics', 'BEGIN:VCALENDAR', '2026-12-24T10:00:00Z')`,
    [cal, alice],
  );
  const book = randomUUID();
  await q(`INSERT INTO address_books (id, user_id) VALUES ($1, $2)`, [book, alice]);
  const contact = randomUUID();
  await q(
    `INSERT INTO contacts (id, address_book_id, user_id, uid, display_name, emails) VALUES ($1, $2, $3, 'c1', 'Bob', '[{"value":"bob@example.com"}]')`,
    [contact, book, alice],
  );
  const group = randomUUID();
  await q(
    `INSERT INTO contact_groups (id, user_id, address_book_id, uid, name) VALUES ($1, $2, $3, 'g1', 'Friends')`,
    [group, alice, book],
  );
  await q(`INSERT INTO contact_group_members (group_id, contact_id) VALUES ($1, $2)`, [group, contact]);
  await q(
    `INSERT INTO pgp_keys (user_id, fingerprint, armored_public, armored_private) VALUES ($1, 'ABCD', 'PUBLIC', 'PRIVATE')`,
    [alice],
  );
  const sched = randomUUID();
  const row = { id: sched, user_id: alice, version: 1 };
  await q(
    `INSERT INTO scheduled_messages (id, user_id, account_id, client_key, send_at, due_at, summary_enc, payload_enc)
     VALUES ($1, $2, $3, $4, '2027-01-01T08:00:00Z', '2027-01-01T08:00:00Z', $5, $6)`,
    [
      sched,
      alice,
      account,
      randomUUID(),
      seal({ subject: 'Later' }, key, aad.summary(row)),
      seal(SCHEDULED, key, aad.payload(row)),
    ],
  );
  await q(
    `INSERT INTO scheduled_message_attachments (scheduled_id, attachment_index, chunk_index, meta_enc, data_enc) VALUES ($1, 0, 0, $2, $3)`,
    [
      sched,
      seal({ name: 'a.txt' }, key, aad.meta(sched, 0, 1)),
      seal('chunk', key, aad.chunk(sched, 0, 0, 1)),
    ],
  );
  await q(
    `INSERT INTO snoozed_messages (user_id, account_id, message_id_header, original_folder, snooze_until) VALUES ($1, $2, '<s@example.com>', 'INBOX', '2027-01-01T00:00:00Z')`,
    [alice, account],
  );
  // Not carried: the mail cache, a passkey, a session.
  await q(`INSERT INTO folders (account_id, path, name) VALUES ($1, 'INBOX', 'Inbox')`, [account]);
  await q(
    `INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES ($1, 'cred', '\\x01', 'Phone')`,
    [alice],
  );
  return { admin, alice, account, sched };
}

beforeAll(async () => {
  [a, b] = await Promise.all([createTestDb(), createTestDb()]);
  adminHash = await hashPassword(ADMIN_PASSWORD, 4);
});
afterAll(async () => {
  await Promise.all([a.close(), b.close()]);
});
beforeEach(async () => {
  await Promise.all([wipe(a), wipe(b)]);
});
afterEach(async () => {
  await backgroundIdle();
});

describe('admin backup round trip', () => {
  it('restores into a fresh instance under another key with the same logical data', async () => {
    const A = instance(a, KEY_A);
    const ids = await seed(a, KEY_A);
    const file = await backupOf(await confirmed(A, ids.admin, 'rox'));

    const B = instance(b, KEY_B);
    const bAdmin = await addUser(b, 'rox', true);
    const br = await confirmed(B, bAdmin, 'rox');
    const dry = await restore(br, file, 'mode=replace&dryRun=1');
    expect(dry.status).toBe(200);
    const plan = await jsonOf(dry);
    expect(plan).toMatchObject({
      dryRun: true,
      mode: 'replace',
      includesSecrets: true,
      needsWipeConfirm: false,
      alreadyRestored: false,
      staysSignedIn: true,
    });
    expect(plan.counts).toMatchObject({ user: 2, account: 1, scheduledMessage: 1, signatureImage: 1 });
    expect(plan.warnings.map((w: { code: string }) => w.code)).toContain('passkeys_excluded');
    // The dry run wrote nothing.
    expect((await b.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1);

    const run = await restore(br, file, `mode=replace&planHash=${plan.planHash}`);
    expect(run.status).toBe(200);
    expect(run.headers.get('content-type')).toContain('application/x-ndjson');
    const lines = (await run.text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines.at(-1)).toMatchObject({
      ok: true,
      alreadyRestored: false,
      signedOut: false,
      backupId: plan.backupId,
    });
    expect(lines[0]).toMatchObject({ kind: 'user', rows: 2 });

    const [la, lb] = await Promise.all([logical(a, KEY_A), logical(b, KEY_B)]);
    expect(lb.lines).toEqual(la.lines);
    expect(lb.secrets).toEqual(la.secrets);
    expect(lb.files).toEqual(la.files);

    // Secrets are re-encrypted under B's key; sealed scheduled messages open there.
    const acc = (await b.pool.query('SELECT auth_pass, sync_error FROM email_accounts')).rows[0];
    expect(acc.auth_pass).not.toContain('imap-secret');
    expect(decrypt(acc.auth_pass, KEY_B)).toBe('imap-secret');
    expect(acc.sync_error).toBeNull();
    const s = (await b.pool.query('SELECT id, user_id, version, payload_enc FROM scheduled_messages'))
      .rows[0];
    expect(open(s.payload_enc, KEY_B, aad.payload(s))).toEqual(SCHEDULED);
    // Left out: mail cache, passkeys, A's sessions; the restoring admin is signed in as the backup's rox.
    for (const table of ['folders', 'passkeys']) {
      expect((await b.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, table).toBe(0);
    }
    const sessions = (await b.pool.query('SELECT user_id FROM sessions')).rows;
    expect(sessions).toEqual([{ user_id: ids.admin }]);
    expect((await br.call('GET', '/api/admin/backup/reauth')).status).toBe(200);

    // Replaying the same backup writes nothing.
    const again = await jsonOf(await restore(br, file, 'dryRun=1'));
    expect(again.alreadyRestored).toBe(true);
    const replay = await restore(br, file, `planHash=${again.planHash}`);
    const last = (await replay.text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .at(-1);
    expect(last).toMatchObject({ ok: true, alreadyRestored: true, rows: 0 });
    expect(await logical(b, KEY_B)).toEqual(lb);
  });

  it('without secrets: no password leaves, accounts ask for theirs again', async () => {
    const A = instance(a, KEY_A);
    const ids = await seed(a, KEY_A);
    const file = await backupOf(await confirmed(A, ids.admin, 'rox'), { includeSecrets: false });
    const entries = await unpackArchive(file);
    expect(entries.has('secrets.jsonl.enc')).toBe(false);
    const all = [...entries.values()].map((v) => v.toString('latin1')).join('\n');
    for (const secret of ['imap-secret', 'dav-secret', 'smtp-secret', 'PRIVATE', adminHash, 'enc:v1:']) {
      expect(all.includes(secret), secret).toBe(false);
    }

    const B = instance(b, KEY_B);
    const bAdmin = await addUser(b, 'rox', true);
    const br = await confirmed(B, bAdmin, 'rox');
    const plan = await jsonOf(await restore(br, file, 'dryRun=1', null));
    expect(plan.includesSecrets).toBe(false);
    expect(plan.staysSignedIn).toBe(true);
    const run = await restore(br, file, `planHash=${plan.planHash}`, null);
    expect(run.status).toBe(200);
    const acc = (await b.pool.query('SELECT auth_pass, sync_error_code FROM email_accounts')).rows[0];
    expect(acc).toEqual({ auth_pass: null, sync_error_code: 'auth_failed' });
    const alice = (
      await b.pool.query(
        `SELECT password_hash, totp_enabled, totp_secret FROM users WHERE username = 'alice'`,
      )
    ).rows[0];
    expect(alice).toEqual({ password_hash: null, totp_enabled: false, totp_secret: null });
    for (const table of ['pgp_keys', 'scheduled_messages', 'totp_recovery_codes']) {
      expect((await b.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, table).toBe(0);
    }
  });
});

describe('admin backup refusals', () => {
  let file: Buffer;
  let B: Instance;
  let br: Awaited<ReturnType<typeof adminBrowser>>;

  beforeEach(async () => {
    const A = instance(a, KEY_A);
    const ids = await seed(a, KEY_A);
    file = await backupOf(await confirmed(A, ids.admin, 'rox'));
    B = instance(b, KEY_B);
    br = await confirmed(B, await addUser(b, 'rox', true), 'rox');
  });

  const codeOf = async (res: Response) => ((await jsonOf(res)) as { code: string }).code;

  it('refuses a wrong or missing passphrase', async () => {
    const wrong = await restore(br, file, 'dryRun=1', 'not the passphrase at all');
    expect(wrong.status).toBe(400);
    expect(await codeOf(wrong)).toBe('wrong_passphrase');
    const none = await restore(br, file, 'dryRun=1', null);
    expect(await codeOf(none)).toBe('passphrase_required');
  });

  it('refuses a data file that does not match its sha256, and a manifest edited to match', async () => {
    const entries = await unpackArchive(file);
    const users = (entries.get('data/users.jsonl') as Buffer)
      .toString('utf8')
      .replace('"is_admin":false', '"is_admin":true');
    entries.set('data/users.jsonl', Buffer.from(users));
    const repack = () => packArchive([...entries].map(([path, data]) => ({ path, data })));
    const bad = await restore(br, await repack(), 'dryRun=1');
    expect(bad.status).toBe(400);
    expect(await codeOf(bad)).toBe('tampered');

    const manifest = JSON.parse((entries.get('manifest.json') as Buffer).toString('utf8'));
    manifest.entities.users.sha256 = sha256Hex(users);
    entries.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
    const forged = await restore(br, await repack(), 'dryRun=1');
    expect(forged.status).toBe(400);
    expect(await codeOf(forged)).toBe('tampered');
    expect((await b.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1);
  });

  it('refuses a decompression bomb and an unsafe path', async () => {
    const bomb = await packArchive([{ path: 'manifest.json', data: Buffer.alloc(20 * 1024 * 1024, 0x20) }]);
    expect(bomb.length).toBeLessThan(200 * 1024);
    const res = await restore(br, bomb, 'dryRun=1');
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe('too_large');
    await expect(packArchive([{ path: '../etc/passwd', data: Buffer.from('x') }])).rejects.toThrow();
  });

  it('refuses a plan hash the instance no longer matches, and a replace over other users without confirm=wipe', async () => {
    const plan = await jsonOf(await restore(br, file, 'dryRun=1'));
    await addUser(b, 'carol', false);
    const stale = await restore(br, file, `planHash=${plan.planHash}`);
    expect(stale.status).toBe(409);
    expect(await codeOf(stale)).toBe('plan_changed');
    const fresh = await jsonOf(await restore(br, file, 'dryRun=1'));
    expect(fresh.needsWipeConfirm).toBe(true);
    const noWipe = await restore(br, file, `planHash=${fresh.planHash}`);
    expect(await codeOf(noWipe)).toBe('wipe_required');
    const wiped = await restore(br, file, `planHash=${fresh.planHash}&confirm=wipe`);
    expect(wiped.status).toBe(200);
    expect(
      (await b.pool.query(`SELECT count(*)::int AS n FROM users WHERE username = 'carol'`)).rows[0].n,
    ).toBe(0);
  });

  it('runs one job at a time', async () => {
    const [r1, r2] = await Promise.all([restore(br, file, 'dryRun=1'), restore(br, file, 'dryRun=1')]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const busy = r1.status === 409 ? r1 : r2;
    expect(await codeOf(busy)).toBe('job_running');
  });

  it('refuses merge, a wrong content type and an oversized upload', async () => {
    expect(await codeOf(await restore(br, file, 'mode=merge&dryRun=1'))).toBe('unsupported_mode');
    const json = await br.call('POST', '/api/admin/backup/restore?dryRun=1', {
      body: '{}',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(json.status).toBe(415);
    (B.deps.config as { backupMaxBytes: number }).backupMaxBytes = 100;
    const big = await restore(br, file, 'dryRun=1');
    expect(big.status).toBe(413);
  });
});

describe('admin backup access', () => {
  it('answers 403 to a non-admin on every backup route', async () => {
    const A = instance(a, KEY_A);
    const user = await addUser(a, 'mallory', false);
    const cookie = await loginCookie(
      A.deps,
      { userId: user, username: 'mallory', sessionEpoch: 0 },
      randomUUID(),
    );
    for (const [method, path] of [
      ['GET', '/api/admin/backup/reauth'],
      ['POST', '/api/admin/backup/confirm'],
      ['GET', '/api/admin/backup/check'],
      ['POST', '/api/admin/backup/prepare'],
      ['GET', '/api/admin/backup?token=x'],
      ['POST', '/api/admin/backup/restore'],
    ] as const) {
      const res = await A.app.request(path, {
        method,
        headers: { ...XRW, cookie, 'Content-Type': 'application/gzip' },
        body: method === 'POST' ? 'x' : undefined,
      });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await jsonOf(res)).toEqual({ error: 'Admin access required' });
    }
  });

  it('asks the admin to confirm first, then opens for 5 minutes', async () => {
    const A = instance(a, KEY_A);
    const admin = await addUser(a, 'rox', true);
    const br = await adminBrowser(A, admin, 'rox');
    const state = await jsonOf(await br.call('GET', '/api/admin/backup/reauth'));
    expect(state).toEqual({ reauth: 'password', confirmedUntil: null });
    for (const res of [
      await br.call('GET', '/api/admin/backup/check'),
      await br.json('POST', '/api/admin/backup/prepare', { passphrase: PASSPHRASE }),
      await restore(br, Buffer.from('x'), 'dryRun=1'),
    ]) {
      expect(res.status).toBe(403);
      expect(await jsonOf(res)).toMatchObject({ code: 'reauth_required' });
    }
    const wrong = await br.json('POST', '/api/admin/backup/confirm', { password: 'nope' });
    expect(wrong.status).toBe(400);
    expect(await jsonOf(wrong)).toEqual({ error: 'Incorrect password', reauth: 'password' });
    expect((await br.json('POST', '/api/admin/backup/confirm', { password: ADMIN_PASSWORD })).status).toBe(
      200,
    );
    expect((await br.call('GET', '/api/admin/backup/check')).status).toBe(200);
    const weak = await br.json('POST', '/api/admin/backup/prepare', { passphrase: 'short' });
    expect(await jsonOf(weak)).toMatchObject({ code: 'weak_passphrase' });
  });

  it('hands the archive out once, to the admin who prepared it, never to another site', async () => {
    const A = instance(a, KEY_A);
    const admin = await addUser(a, 'rox', true);
    const br = await confirmed(A, admin, 'rox');
    const { token } = await jsonOf(
      await br.json('POST', '/api/admin/backup/prepare', { includeSecrets: false }),
    );
    const cross = await br.call('GET', `/api/admin/backup?token=${token}`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(cross.status).toBe(403);
    expect((await br.call('GET', `/api/admin/backup?token=${token}`)).status).toBe(200);
    const twice = await br.call('GET', `/api/admin/backup?token=${token}`);
    expect(twice.status).toBe(404);
    expect(await jsonOf(twice)).toMatchObject({ code: 'token_unknown' });
  });
});
