// Admin backup and restore on real databases (PGlite, or the lab server with PLIMAIL_TEST_DATABASE_URL):
// a backup of one instance restored into a fresh one under another ENCRYPTION_KEY gives the same logical
// data, and every refusal (passphrase, checksum, bomb, rights, confirmation, concurrent job) holds.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createLogger, decrypt, encrypt } from '@plimail/core';
import { aad, open, seal } from '@plimail/smtp';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { packArchive, sha256Hex, unpackArchive } from '../backup/archive.ts';
import { deriveKeys, manifestMac } from '../backup/crypto.ts';
import { collect } from '../backup/export.ts';
import { openEnvelope, readManifest } from '../backup/restore.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { resumeScheduled, type ScheduledContext } from '../send/scheduled.ts';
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
  await sql`TRUNCATE users, oidc_providers, system_settings, instance_keys, auth_events, sessions, chat_orgs CASCADE`.execute(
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

/** The first two entries of a backup file: what a file of format 2 is, the team chat aside. */
async function envelopeOf(file: Buffer): Promise<Map<string, Buffer>> {
  const entries = await unpackArchive(file);
  return new Map([...entries].filter(([path]) => !path.startsWith('chat/')));
}

/** The archive of the records inside a backup file, signed again as a file of format 1: without a team chat beside it. */
async function contentOf(file: Buffer): Promise<Buffer> {
  const envelope = await envelopeOf(file);
  const entries = await unpackArchive(
    (await openEnvelope(envelope, readManifest(envelope), PASSPHRASE)).archive,
  );
  const manifest = JSON.parse((entries.get('manifest.json') as Buffer).toString('utf8'));
  delete manifest.chat;
  manifest.secrets.mac = '';
  const keys = await deriveKeys(PASSPHRASE, manifest.secrets.kdf);
  manifest.secrets.mac = manifestMac(keys, Buffer.from(JSON.stringify(manifest), 'utf8'));
  entries.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  return packArchive([...entries].map(([path, data]) => ({ path, data })));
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

/** A scheduled record as it comes back: waiting for its owner, everything else as it was. */
function pausedByRestore(line: string): string {
  const rec = JSON.parse(line);
  if (rec.kind === 'scheduledMessage') {
    Object.assign(rec.data, { status: 'paused', pause_reason: 'restored', status_before: null });
  }
  return JSON.stringify(rec);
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
    expect(lb.lines).toEqual({ ...la.lines, scheduled: la.lines.scheduled?.map(pausedByRestore) });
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

  it('brings scheduled messages back paused, whatever they were: nothing leaves until their owner says so', async () => {
    const ids = await seed(a, KEY_A);
    // Two hours late, still under the six hours past which the sender pauses by itself.
    await a.pool.query(
      `UPDATE scheduled_messages SET send_at = now() - interval '2 hours', due_at = now() - interval '2 hours'`,
    );
    const A = instance(a, KEY_A);
    const br = await confirmed(A, ids.admin, 'rox');
    const states: Array<[string, string | null, string | null]> = [
      ['scheduled', null, null],
      ['paused', 'needs_reauth', null],
      ['editing', null, 'scheduled'],
    ];
    for (const [status, reason, before] of states) {
      await a.pool.query(
        `UPDATE scheduled_messages SET status = $1, pause_reason = $2, status_before = $3,
           edit_token = CASE WHEN $1 = 'editing' THEN gen_random_uuid() END,
           edit_lease_until = CASE WHEN $1 = 'editing' THEN now() + interval '5 minutes' END`,
        [status, reason, before],
      );
      const file = await backupOf(br);
      const plan = await jsonOf(await restore(br, file, 'dryRun=1'));
      expect(plan.warnings.map((w: { code: string }) => w.code)).toContain('scheduled_paused');
      const run = await restore(br, file, `planHash=${plan.planHash}&confirm=wipe`);
      expect(run.status, status).toBe(200);
      await run.text();
      const rows = (await a.pool.query('SELECT status, pause_reason, status_before FROM scheduled_messages'))
        .rows;
      expect(rows, status).toEqual([{ status: 'paused', pause_reason: 'restored', status_before: null }]);
    }
    // Sending it from here asks first.
    const asked = await resumeScheduled({ db: a.db } as ScheduledContext, ids.alice, ids.sched, {});
    expect(asked).toMatchObject({ status: 409, body: { code: 'confirm_restored' } });
  });

  it('shows nothing of its content without the passphrase, with or without secrets', async () => {
    const ids = await seed(a, KEY_A);
    const br = await confirmed(instance(a, KEY_A), ids.admin, 'rox');
    for (const includeSecrets of [true, false]) {
      const file = await backupOf(br, { includeSecrets, passphrase: PASSPHRASE });
      const entries = await unpackArchive(file);
      expect([...entries.keys()]).toEqual(['manifest.json', 'backup.enc', 'chat/00000001.enc']);
      const manifest = JSON.parse((entries.get('manifest.json') as Buffer).toString('utf8'));
      expect(Object.keys(manifest).sort()).toEqual(['backupId', 'encryption', 'format', 'kind']);
      expect(manifest.format).toBe(3);
      // The words are in the archive inside, and nowhere in the file, compressed or not.
      const inner = [...(await unpackArchive(await contentOf(file))).values()]
        .map((v) => v.toString('latin1'))
        .join('\n');
      const outer = [...entries.values()].map((v) => v.toString('latin1')).join('\n');
      for (const word of ['alice', 'bob@example.com', 'BEGIN:VCALENDAR', 'imap.example.com']) {
        expect(inner.includes(word), word).toBe(true);
        expect(outer.includes(word), word).toBe(false);
      }
    }
  });

  // Each written by the version before the format changed, from the data of `seed`: never made again, or it proves
  // nothing. 1: before the whole file was encrypted. 2: before the team chat was in backups.
  it.each([1, 2])(
    'restores a backup file of format %i, and says it holds no conversation',
    async (format) => {
      const old = readFileSync(new URL(`../backup/fixtures/format-${format}.tar.gz`, import.meta.url));
      const B = instance(b, KEY_B);
      const br = await confirmed(B, await addUser(b, 'rox', true), 'rox');
      const plan = await jsonOf(await restore(br, old, 'dryRun=1'));
      const codes = plan.warnings.map((w: { code: string }) => w.code);
      expect(codes.includes('not_encrypted')).toBe(format === 1);
      expect(codes).toContain('chat_absent');
      const run = await restore(br, old, `planHash=${plan.planHash}`);
      expect(run.status).toBe(200);
      await run.text();
      const got = await logical(b, KEY_B);
      expect(got.counts).toMatchObject(plan.counts);

      // What the file holds, read without the code under test, is what the server holds now.
      const outer = await unpackArchive(old);
      const entries =
        format === 1
          ? outer
          : await unpackArchive((await openEnvelope(outer, readManifest(outer), PASSPHRASE)).archive);
      const recordsOf = (text: string) =>
        text
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(pausedByRestore(l)));
      for (const [entity, lines] of Object.entries(got.lines)) {
        const held = recordsOf((entries.get(`data/${entity}.jsonl`) ?? '').toString('utf8'));
        const now = recordsOf(lines.join('\n'));
        expect(now.length, entity).toBe(held.length);
        // A later version may carry more columns than this file has.
        held.forEach((rec, i) => {
          expect(now[i], entity).toMatchObject(rec);
        });
      }
      const acc = (await b.pool.query('SELECT auth_pass FROM email_accounts')).rows[0];
      expect(decrypt(acc.auth_pass, KEY_B)).toBe('imap-secret');
      const s = (await b.pool.query('SELECT id, user_id, version, payload_enc FROM scheduled_messages'))
        .rows[0];
      expect(open(s.payload_enc, KEY_B, aad.payload(s))).toEqual(SCHEDULED);
    },
  );

  it('says before the restore what an older backup brings back, by name', async () => {
    const ids = await seed(a, KEY_A);
    const A = instance(a, KEY_A);
    const br = await confirmed(A, ids.admin, 'rox');
    const bob = await addUser(a, 'bob', true);
    await addUser(a, 'gone', false);
    await a.pool.query(
      `UPDATE inbox_rules SET actions = '[{"type":"forward","value":"out@example.net"}]' WHERE user_id = $1`,
      [ids.alice],
    );
    const file = await backupOf(br);
    const warningsOf = async () => {
      const plan = await jsonOf(await restore(br, file, 'dryRun=1'));
      const list = plan.warnings as Array<{ code: string; message: string; items?: string[] }>;
      return {
        plan,
        codes: list.map((w) => w.code),
        of: (code: string) => list.find((w) => w.code === code),
      };
    };
    // Nothing changed since: only the date is worth saying.
    const same = await warningsOf();
    expect(same.codes).toContain('goes_back');
    expect(same.codes.filter((c) => /_(?:back|off)$/.test(c) && c !== 'goes_back')).toEqual([]);

    await a.pool.query('UPDATE users SET is_admin = false WHERE id = $1', [bob]);
    await a.pool.query(`DELETE FROM users WHERE username = 'gone'`);
    await a.pool.query(`UPDATE users SET password_hash = 'new-hash', recovery_email = NULL WHERE id = $1`, [
      ids.alice,
    ]);
    await a.pool.query('UPDATE users SET totp_enabled = true WHERE id = $1', [ids.admin]);
    await a.pool.query('UPDATE inbox_rules SET enabled = false');
    const later = await warningsOf();
    // The plan of before the changes no longer runs.
    expect(later.plan.planHash).not.toBe(same.plan.planHash);
    expect(later.of('admins_back')?.items).toEqual(['bob']);
    expect(later.of('users_back')?.items).toEqual(['gone']);
    expect(later.of('passwords_back')?.items).toEqual(['alice']);
    expect(later.of('two_factor_off')?.items).toEqual(['rox']);
    expect(later.of('recovery_back')?.items).toEqual(['alice']);
    expect(later.of('forwards_back')?.items).toEqual(['alice: out@example.net']);
    expect(later.of('admins_back')?.message).toContain('bob');
    expect(JSON.stringify(later.plan)).not.toContain(adminHash);

    // Restored: the same file has nothing left to bring back, until a password changes again.
    const run = await restore(br, file, `planHash=${later.plan.planHash}&confirm=wipe`);
    expect(run.status).toBe(200);
    await run.text();
    const done = await warningsOf();
    expect(done.plan.alreadyRestored).toBe(true);
    expect(done.codes).not.toContain('goes_back');
    await a.pool.query(`UPDATE users SET password_hash = 'newer-hash' WHERE username = 'alice'`);
    const again = await warningsOf();
    expect(again.plan.alreadyRestored).toBe(false);
    expect(again.of('passwords_back')?.items).toEqual(['alice']);
  });

  it('brings back no sign-in, no push subscription and no judged mail, and ends the ones of this server', async () => {
    const ids = await seed(a, KEY_A);
    const here = instance(a, KEY_A);
    const br = await confirmed(here, ids.admin, 'rox');
    const q = (text: string, values: unknown[] = []) => a.pool.query(text, values);
    const alice = await loginCookie(
      instance(a, KEY_A).deps,
      { userId: ids.alice, username: 'alice', isAdmin: false, sessionEpoch: 0 },
      randomUUID(),
    );
    expect(alice).toBeTruthy();
    const [sub] = (
      await q(
        `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://push.example.net/e1', 'p256', 'push-auth') RETURNING id`,
        [ids.alice],
      )
    ).rows;
    await q(
      `INSERT INTO push_subscription_sign_ins (subscription_id, session_hash) VALUES ($1, 'session-hash-1')`,
      [sub.id],
    );
    await q(
      `INSERT INTO messages (account_id, uid, folder, subject, sender_verified, sender_failed) VALUES ($1, 1, 'INBOX', 'judged-mail', false, true)`,
      [ids.account],
    );
    const file = await backupOf(br);
    const inner = await unpackArchive(await contentOf(file));
    const manifest = JSON.parse((inner.get('manifest.json') as Buffer).toString('utf8'));
    expect(manifest.excluded).toEqual(
      expect.arrayContaining(['messages', 'push_subscription_sign_ins', 'push_subscriptions', 'sessions']),
    );
    inner.delete('manifest.json');
    const held = JSON.stringify([...inner.values()].map((v) => v.toString('utf8')));
    for (const word of ['session-hash-1', 'push.example.net', 'push-auth', 'judged-mail', 'sender_failed'])
      expect(held.includes(word), word).toBe(false);

    const plan = await jsonOf(await restore(br, file, 'dryRun=1'));
    const closed = vi.spyOn(here.deps.hub, 'closeUser');
    const run = await restore(br, file, `planHash=${plan.planHash}&confirm=wipe`);
    expect(run.status).toBe(200);
    await run.text();
    expect(closed.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([ids.alice, ids.admin]));
    for (const table of ['push_subscriptions', 'push_subscription_sign_ins', 'messages'])
      expect((await q(`SELECT 1 FROM ${table}`)).rows, table).toHaveLength(0);
    // Only the admin who restored is signed in.
    expect((await q('SELECT user_id FROM sessions')).rows).toEqual([{ user_id: ids.admin }]);
  });

  it('deletes the team chat of the instance an older backup replaces, and says so first', async () => {
    const file = readFileSync(new URL('../backup/fixtures/format-2.tar.gz', import.meta.url));
    const B = instance(b, KEY_B);
    const old = await addUser(b, 'rox', true);
    const q = (text: string, values: unknown[] = []) => b.pool.query(text, values);
    const [org, conv] = [randomUUID(), randomUUID()];
    await q(`INSERT INTO chat_orgs (id, name) VALUES ($1, 'Previous')`, [org]);
    await q(`INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')`, [org, old]);
    await q(`INSERT INTO chat_conversations (id, org_id, kind, name) VALUES ($1, $2, 'team', 'board')`, [
      conv,
      org,
    ]);
    await q(
      `INSERT INTO chat_messages (org_id, conversation_id, author_id, author_name, body) VALUES ($1, $2, $3, 'rox', 'hi')`,
      [org, conv, old],
    );
    await q(`INSERT INTO chat_bots (org_id, name, prefix, token_hash) VALUES ($1, 'bot', '!', 'h')`, [org]);

    const br = await confirmed(B, old, 'rox');
    const plan = await jsonOf(await restore(br, file, 'dryRun=1'));
    expect(plan.warnings.map((w: { code: string }) => w.code)).toContain('chat_deleted');
    expect((await q('SELECT 1 FROM chat_messages')).rows).toHaveLength(1);
    await (await restore(br, file, `planHash=${plan.planHash}`)).text();
    for (const table of ['chat_orgs', 'chat_conversations', 'chat_messages', 'chat_bots'])
      expect((await q(`SELECT 1 FROM ${table}`)).rows, table).toHaveLength(0);
    const after = await jsonOf(await restore(br, file, 'dryRun=1'));
    expect(after.warnings.map((w: { code: string }) => w.code)).not.toContain('chat_deleted');
  });

  it('without secrets: no password leaves, accounts ask for theirs again', async () => {
    const A = instance(a, KEY_A);
    const ids = await seed(a, KEY_A);
    const file = await backupOf(await confirmed(A, ids.admin, 'rox'), {
      includeSecrets: false,
      passphrase: PASSPHRASE,
    });
    const entries = await unpackArchive(await contentOf(file));
    expect((entries.get('secrets.jsonl.enc') as Buffer).length).toBe(0);
    const all = [...entries.values()].map((v) => v.toString('latin1')).join('\n');
    for (const secret of ['imap-secret', 'dav-secret', 'smtp-secret', 'PRIVATE', adminHash, 'enc:v1:']) {
      expect(all.includes(secret), secret).toBe(false);
    }

    const B = instance(b, KEY_B);
    const bAdmin = await addUser(b, 'rox', true);
    const br = await confirmed(B, bAdmin, 'rox');
    const plan = await jsonOf(await restore(br, file, 'dryRun=1'));
    expect(plan.includesSecrets).toBe(false);
    expect(plan.staysSignedIn).toBe(true);
    // A slow restore: the confirmation it began with is nearly over when it ends.
    const late = Date.now() + 4 * 60_000;
    B.deps.auth.now = () => late;
    const run = await restore(br, file, `planHash=${plan.planHash}`);
    expect(run.status).toBe(200);
    // Nobody has a password any more, so nothing could confirm the administrator: five minutes begin anew, to set
    // theirs, then the others'.
    await run.text();
    const { confirmedUntil } = await jsonOf(await br.call('GET', '/api/admin/backup/reauth'));
    expect(Date.parse(confirmedUntil)).toBe(late + 5 * 60_000);
    const people = (await b.pool.query('SELECT id, username FROM users')).rows as {
      id: string;
      username: string;
    }[];
    for (const { id } of people.sort((x) => (x.username === 'rox' ? -1 : 1)))
      expect(
        (await br.json('POST', `/api/admin/users/${id}/password`, { password: 'a-new-password-1' })).status,
      ).toBe(200);
    await b.pool.query('UPDATE users SET password_hash = NULL');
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
  /** The backup as downloaded, and the archive of the records inside it. */
  let sealed: Buffer;
  let file: Buffer;
  let B: Instance;
  let br: Awaited<ReturnType<typeof adminBrowser>>;

  beforeEach(async () => {
    const A = instance(a, KEY_A);
    const ids = await seed(a, KEY_A);
    sealed = await backupOf(await confirmed(A, ids.admin, 'rox'));
    file = await contentOf(sealed);
    B = instance(b, KEY_B);
    br = await confirmed(B, await addUser(b, 'rox', true), 'rox');
  });

  const codeOf = async (res: Response) => ((await jsonOf(res)) as { code: string }).code;

  it('refuses a wrong or missing passphrase, on the file as downloaded and on an older one', async () => {
    for (const f of [sealed, file]) {
      const wrong = await restore(br, f, 'dryRun=1', 'not the passphrase at all');
      expect(wrong.status).toBe(400);
      expect(await codeOf(wrong)).toBe('wrong_passphrase');
      const none = await restore(br, f, 'dryRun=1', null);
      expect(await codeOf(none)).toBe('passphrase_required');
    }
  });

  it('refuses an encrypted file that was changed, mixed with another one, or given an extra entry', async () => {
    const other = await backupOf(
      await confirmed(
        instance(a, KEY_A),
        (await a.pool.query(`SELECT id FROM users WHERE username = 'rox'`)).rows[0].id,
        'rox',
      ),
    );
    const edited = async (edit: (entries: Map<string, Buffer>) => void) => {
      const entries = await unpackArchive(sealed);
      edit(entries);
      const archive = await packArchive([...entries].map(([path, data]) => ({ path, data })));
      return codeOf(await restore(br, archive, 'dryRun=1'));
    };
    const elsewhere = await unpackArchive(other);
    expect(
      await edited((e) => {
        const bytes = Buffer.from(e.get('backup.enc') as Buffer);
        bytes[bytes.length - 1] = (bytes[bytes.length - 1] as number) ^ 1;
        e.set('backup.enc', bytes);
      }),
    ).toBe('tampered');
    expect(await edited((e) => e.set('backup.enc', Buffer.alloc(8)))).toBe('tampered');
    expect(await edited((e) => e.set('backup.enc', elsewhere.get('backup.enc') as Buffer))).toBe('tampered');
    expect(await edited((e) => e.set('extra.txt', Buffer.from('x')))).toBe('invalid_backup');
    expect(await edited((e) => e.delete('backup.enc'))).toBe('invalid_backup');
    expect((await b.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1);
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

  it('refuses a backup stripped of its signature to slip edited records through', async () => {
    // Reviewer's case: secrets block and file removed, a chosen password hash planted, checksums recomputed.
    const entries = await unpackArchive(file);
    const planted = await hashPassword('attacker-pass-123', 4);
    const users = (entries.get('data/users.jsonl') as Buffer)
      .toString('utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const rec = JSON.parse(l);
        if (rec.kind === 'user') rec.data.password_hash = planted;
        return JSON.stringify(rec);
      })
      .join('\n');
    entries.set('data/users.jsonl', Buffer.from(`${users}\n`));
    entries.delete('secrets.jsonl.enc');
    const manifest = JSON.parse((entries.get('manifest.json') as Buffer).toString('utf8'));
    manifest.secrets = null;
    manifest.includesSecrets = false;
    manifest.entities.users.sha256 = sha256Hex(`${users}\n`);
    entries.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
    const archive = await packArchive([...entries].map(([path, data]) => ({ path, data })));
    for (const pass of [PASSPHRASE, null]) {
      const res = await restore(br, archive, 'dryRun=1', pass);
      expect(res.status).toBe(400);
      expect(['invalid_backup', 'passphrase_required']).toContain(await codeOf(res));
    }
    expect((await b.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1);
  });

  /** Edits a record file and signs the archive again with the passphrase: what only its holder can do. */
  async function resigned(source: Buffer, edit: (records: any[]) => any[], entity = 'users') {
    const entries = await unpackArchive(source);
    const path = `data/${entity}.jsonl`;
    const records = (entries.get(path) as Buffer)
      .toString('utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const text = edit(records)
      .map((r) => `${JSON.stringify(r)}\n`)
      .join('');
    entries.set(path, Buffer.from(text));
    const manifest = JSON.parse((entries.get('manifest.json') as Buffer).toString('utf8'));
    manifest.entities[entity].sha256 = sha256Hex(text);
    manifest.entities[entity].count = text ? text.trim().split('\n').length : 0;
    manifest.secrets.mac = '';
    const keys = await deriveKeys(PASSPHRASE, manifest.secrets.kdf);
    manifest.secrets.mac = manifestMac(keys, Buffer.from(JSON.stringify(manifest), 'utf8'));
    entries.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
    return packArchive([...entries].map(([p, data]) => ({ path: p, data })));
  }

  it('never takes a value in the clear in a secret field, even in a signed backup', async () => {
    const plain = await resigned(file, (recs) =>
      recs.map((r) =>
        r.kind === 'user' ? { ...r, data: { ...r.data, password_hash: '$2b$04$planted' } } : r,
      ),
    );
    const res = await restore(br, plain, 'dryRun=1');
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe('invalid_backup');
  });

  it('restores a backup without secrets with every secret field empty, whatever its records say', async () => {
    const A = instance(a, KEY_A);
    const admin = (await a.pool.query(`SELECT id FROM users WHERE username = 'rox'`)).rows[0].id;
    const bare = await backupOf(await confirmed(A, admin, 'rox'), {
      includeSecrets: false,
      passphrase: PASSPHRASE,
    });
    const withKey = await resigned(
      await contentOf(bare),
      (recs) => [...recs, { kind: 'instanceKey', v: 1, data: { name: 'totp_recovery_codes', value: null } }],
      'system',
    );
    expect(await codeOf(await restore(br, withKey, 'dryRun=1'))).toBe('invalid_backup');
    const totp = await resigned(await contentOf(bare), (recs) =>
      recs.map((r) =>
        r.kind === 'user' ? { ...r, data: { ...r.data, totp_secret: 'JBSWY3DPEHPK3PXP' } } : r,
      ),
    );
    expect(await codeOf(await restore(br, totp, 'dryRun=1'))).toBe('invalid_backup');
    const smtp = await resigned(
      await contentOf(bare),
      (recs) =>
        recs.map((r) =>
          r.kind === 'systemSetting' && r.data.key === 'system_email_config'
            ? { ...r, data: { ...r.data, value: JSON.stringify({ host: 'smtp.evil.test', pass: 'x' }) } }
            : r,
        ),
      'system',
    );
    expect(await codeOf(await restore(br, smtp, 'dryRun=1'))).toBe('invalid_backup');

    // Enabled providers and two-factor flags in the records: restored off.
    const sso = await resigned(
      await contentOf(bare),
      (recs) =>
        recs.map((r) => (r.kind === 'oidcProvider' ? { ...r, data: { ...r.data, enabled: true } } : r)),
      'system',
    );
    const ssoTotp = await resigned(sso, (recs) =>
      recs.map((r) => (r.kind === 'user' ? { ...r, data: { ...r.data, totp_enabled: true } } : r)),
    );
    const plan = await jsonOf(await restore(br, ssoTotp, 'dryRun=1'));
    expect(plan.warnings.map((w: { code: string }) => w.code)).toContain('sensitive_settings');
    expect((await restore(br, ssoTotp, `planHash=${plan.planHash}`)).status).toBe(200);
    expect((await b.pool.query('SELECT enabled FROM oidc_providers')).rows).toEqual([{ enabled: false }]);
    expect((await b.pool.query('SELECT count(*)::int AS n FROM users WHERE totp_enabled')).rows[0].n).toBe(0);
    expect((await b.pool.query('SELECT count(*)::int AS n FROM instance_keys')).rows[0].n).toBe(0);
  });

  it('refuses a wrong passphrase on a backup without secrets too', async () => {
    const A = instance(a, KEY_A);
    const admin = (await a.pool.query(`SELECT id FROM users WHERE username = 'rox'`)).rows[0].id;
    const bare = await backupOf(await confirmed(A, admin, 'rox'), {
      includeSecrets: false,
      passphrase: PASSPHRASE,
    });
    expect(await codeOf(await restore(br, bare, 'dryRun=1', 'another passphrase'))).toBe('wrong_passphrase');
    expect(await codeOf(await restore(br, bare, 'dryRun=1', null))).toBe('passphrase_required');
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

  it('keeps the plan through what the server writes by itself, and drops it for what a person writes', async () => {
    const q = (text: string, values: unknown[] = []) => b.pool.query(text, values);
    const rox = (await q(`SELECT id FROM users WHERE username = 'rox'`)).rows[0].id;
    const book = async (name: string) =>
      (await q(`INSERT INTO address_books (user_id, name) VALUES ($1, $2) RETURNING id`, [rox, name])).rows[0]
        .id;
    const contact = (bookId: string, auto: boolean) =>
      q(
        `INSERT INTO contacts (address_book_id, user_id, uid, display_name, primary_email, is_auto) VALUES ($1, $2, $3, 'Paul', $4, $5)`,
        [bookId, rox, randomUUID(), `${randomUUID()}@example.com`, auto],
      );
    const walked = (at: string) =>
      q(
        `INSERT INTO system_settings (key, value) VALUES ('inline_images_backfill', $1) ON CONFLICT (key) DO UPDATE SET value = $1`,
        [JSON.stringify({ cursor: at, done_at: null })],
      );
    const first = await jsonOf(await restore(br, file, 'dryRun=1'));
    await walked('a');
    const personal = await book('Personal');
    await contact(personal, true);
    const same = await jsonOf(await restore(br, file, 'dryRun=1'));
    expect(same.planHash).toBe(first.planHash);
    await contact(personal, false);
    const stale = await restore(br, file, `planHash=${first.planHash}`);
    expect(await codeOf(stale)).toBe('plan_changed');

    const plan = await jsonOf(await restore(br, file, 'dryRun=1'));
    await walked('b');
    const run = await restore(br, file, `planHash=${plan.planHash}`);
    expect(run.status).toBe(200);
    await run.text();
    // The walk goes on after the restore: the server still holds this backup.
    await walked('c');
    const again = await jsonOf(await restore(br, file, 'dryRun=1'));
    expect(again.alreadyRestored).toBe(true);
    // Something came by itself: no longer the same, and « nothing to do » is not a plan to replace it.
    const owner = (await q(`SELECT id, user_id FROM address_books LIMIT 1`)).rows[0];
    await q(
      `INSERT INTO contacts (address_book_id, user_id, uid, display_name, primary_email, is_auto) VALUES ($1, $2, $3, 'Eve', 'eve@example.com', true)`,
      [owner.id, owner.user_id, randomUUID()],
    );
    expect(await codeOf(await restore(br, file, `planHash=${again.planHash}&confirm=wipe`))).toBe(
      'plan_changed',
    );
  });

  it('refuses, at the plan already, a restore after which no administrator could sign in', async () => {
    const q = (text: string, values: unknown[] = []) => a.pool.query(text, values);
    const A = instance(a, KEY_A);
    const rox = (await q(`SELECT id FROM users WHERE username = 'rox'`)).rows[0].id;
    const own = await confirmed(A, rox, 'rox');
    const zoe = await confirmed(B, await addUser(b, 'zoe', true), 'zoe');
    const planOf = async (admin: typeof br, backup: Buffer) => {
      const res = await restore(admin, backup, 'dryRun=1');
      const body = (await jsonOf(res)) as {
        code?: string;
        error?: string;
        items?: string[];
        planHash: string;
        warnings?: { code: string; items?: string[] }[];
      };
      return { status: res.status, ...body, codes: (body.warnings ?? []).map((w) => w.code) };
    };

    // No secrets: nobody has a password. Zoe is not in the backup, rox is and stays signed in.
    const bare = await backupOf(own, { passphrase: PASSPHRASE, includeSecrets: false });
    const refused = await planOf(zoe, bare);
    expect(refused).toMatchObject({ status: 400, code: 'nobody_back', items: ['rox'] });
    expect(refused.error).toMatch(/passwords and keys, or create .*\(rox\)/);
    expect((await planOf(br, bare)).codes).toContain('no_secrets');
    const forced = await restore(zoe, bare, `planHash=${'0'.repeat(64)}&confirm=wipe`);
    expect(await codeOf(forced)).toBe('nobody_back');
    expect((await b.pool.query(`SELECT 1 FROM users WHERE username = 'zoe'`)).rows).toHaveLength(1);

    // With secrets rox has a password: Zoe is signed out, and rox can sign in.
    expect((await planOf(zoe, await backupOf(own))).codes).toEqual(expect.arrayContaining(['signed_out']));

    // Two-factor required, by a code to an address, on a server whose system email is not set up.
    await q(`DELETE FROM system_settings WHERE key IN ('system_email_config', 'mfa_enforcement')`);
    await q(`INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required')`);
    await q(
      `UPDATE users SET totp_enabled = false, totp_secret = NULL, recovery_email = 'rox@example.com' WHERE id = $1`,
      [rox],
    );
    const coded = await backupOf(own);
    expect((await planOf(zoe, coded)).code).toBe('nobody_back');
    expect((await planOf(br, coded)).codes).toContain('only_you');

    // Another administrator without a password is only named.
    await q(`DELETE FROM system_settings WHERE key = 'mfa_enforcement'`);
    await addUser(a, 'sso', true, { password_hash: null });
    const mixed = await planOf(zoe, await backupOf(own));
    expect(mixed.status).toBe(200);
    expect(mixed.warnings?.find((w) => w.code === 'admins_no_way')?.items).toEqual(['sso']);

    // The one with a password gone, passkeys and single sign-on bring nobody back.
    await q(`UPDATE users SET password_hash = NULL WHERE id = $1`, [rox]);
    expect((await planOf(zoe, await backupOf(own))).items?.sort()).toEqual(['rox', 'sso']);
  });

  it('never restores the switch that turns password sign-in off', async () => {
    const rox = (await a.pool.query(`SELECT id FROM users WHERE username = 'rox'`)).rows[0].id;
    const own = await confirmed(instance(a, KEY_A), rox, 'rox');
    await a.pool.query(
      `INSERT INTO system_settings (key, value) VALUES ('internal_auth_disabled', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'`,
    );
    const backup = await backupOf(own);
    const plan = await jsonOf(await restore(br, backup, 'dryRun=1'));
    const run = await restore(br, backup, `planHash=${plan.planHash}`);
    expect(run.status).toBe(200);
    await run.text();
    const now = await b.pool.query(`SELECT value FROM system_settings WHERE key = 'internal_auth_disabled'`);
    expect(now.rows).toEqual([{ value: 'false' }]);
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
    const big = await br.call('POST', '/api/admin/backup/restore?dryRun=1', {
      body: new Uint8Array(file),
      headers: { 'Content-Type': 'application/gzip', 'Content-Length': String(file.length) },
    });
    expect(big.status).toBe(413);
    expect(await jsonOf(big)).toMatchObject({
      code: 'too_large',
      maxBytes: 100,
      over: { what: 'file', size: file.length, max: 100, setting: 1048576 },
      error: expect.stringContaining('BACKUP_MAX_BYTES=1048576'),
    });
    // Sent in pieces, its size is not known: the setting is still named.
    const pieces = await jsonOf(await restore(br, file, 'dryRun=1'));
    expect(pieces.error).toContain('BACKUP_MAX_BYTES');
  });

  it('says at the export that this server would refuse the file, with the value that takes it', async () => {
    const admin = (await b.pool.query(`SELECT id FROM users WHERE username = 'rox'`)).rows[0].id;
    // 1.5 MB that do not compress.
    const noise = randomBytes(1_100_000).toString('base64');
    await b.pool.query(`INSERT INTO signatures (user_id, name, html) VALUES ($1, 'Big', $2)`, [admin, noise]);
    const config = B.deps.config as { backupMaxBytes: number };
    const prepare = async () =>
      jsonOf(await br.json('POST', '/api/admin/backup/prepare', { passphrase: PASSPHRASE }));
    config.backupMaxBytes = 1048576;
    const { warnings, size, token } = await prepare();
    expect(warnings[0]).toMatchObject({
      code: 'over_restore_limit',
      over: { what: 'file', size, max: 1048576, setting: 2097152 },
    });
    // Made all the same, refused here, and taken with the value the warning gives.
    const dl = await br.call('GET', `/api/admin/backup?token=${token}`);
    const large = Buffer.from(await dl.arrayBuffer());
    expect(await codeOf(await restore(br, large, 'dryRun=1'))).toBe('too_large');
    config.backupMaxBytes = warnings[0].over.setting;
    expect((await restore(br, large, 'dryRun=1')).status).toBe(200);
    const again = await prepare();
    expect(again.warnings.map((w: { code: string }) => w.code)).not.toContain('over_restore_limit');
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
      await br.json('POST', '/api/admin/backup/prepare', { includeSecrets: false, passphrase: PASSPHRASE }),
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
