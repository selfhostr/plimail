// The accounts an administrator sets up for someone (specs/api/admin.md#admin-user-accounts), on a real schema with the
// real account store: who may, what never leaves, what must be typed again, whose account it becomes, what is
// logged, and the two-factor exception with its end.
import { adminAccountsRoutes } from '@plimail/contract';
import { decrypt, encrypt } from '@plimail/core';
import { generate } from 'otplib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { ConnectionPolicy } from '../accounts/support.ts';
import { type FakeRemoteDav, fakeRemoteDav } from '../addressBooks/fakeRemoteDav.ts';
import { hashApiToken } from '../auth/apiTokens.ts';
import { createDevice } from '../auth/deviceTokens.ts';
import { hashPassword } from '../auth/password.ts';
import { encryptTotpSecret, newTotpSecret } from '../auth/totp.ts';
import { backgroundIdle } from '../background.ts';
import { type FakeCaldav, fakeCaldav } from '../calendar/fakeCaldav.ts';
import { calendarRuntime } from '../calendar/runtime.ts';
import { addUser } from '../calendar/testDb.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, TEST_ENCRYPTION_KEY } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';
import { addressBookRuntime } from './addressBooks.ts';
import { asUser, bareUrl, davReason } from './adminAccounts.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const ADMIN_PASSWORD = 'the-administrators-own-password';
const SECRET = 'stored-imap-secret';
const SMTP_SECRET = 'stored-smtp-secret';
const DAV_SECRET = 'stored-dav-secret';
const NOBODY = '00000000-0000-4000-8000-000000000000';

let t: TestDb;
let adminHash: string;
beforeEach(async () => {
  t = await createTestDb();
  adminHash ??= await hashPassword(ADMIN_PASSWORD);
});
afterEach(async () => {
  await backgroundIdle();
  await t.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
const setting = (key: string, value: string) =>
  q('INSERT INTO system_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', [
    key,
    value,
  ]);

type Probe = { host: string; port: number; user: string; pass: string };

async function build() {
  const deps = createTestDeps({}, t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, deps.log);
  const store = new PgAccountStore(t.db);
  (deps.mailAccounts as { store: unknown }).store = store;
  deps.mailAccounts.policy = new ConnectionPolicy(() => store.connectionSettings());
  deps.mailAccounts.resolveHost = async () => ['93.184.216.34'];
  const probes: { imap: Probe[]; smtp: Probe[] } = { imap: [], smtp: [] };
  deps.mailAccounts.prober = {
    imap: async (target) => {
      probes.imap.push(target as never);
      return { ok: true };
    },
    smtp: async (target) => {
      probes.smtp.push(target as never);
      return { ok: true };
    },
    jmap: async () => {
      throw new Error('no JMAP here');
    },
  };
  const carddav: FakeRemoteDav = fakeRemoteDav();
  deps.remoteDav = carddav.clients;
  const caldav: FakeCaldav = fakeCaldav();
  deps.calendar.dav.handler = caldav.handler;

  const adminId = await addUser(t.db, 'root', { is_admin: true, password_hash: adminHash });
  const annId = await addUser(t.db, 'ann', { password_hash: adminHash });
  const { app } = createTestApp(deps);
  const cookieOf = (userId: string, username: string) =>
    loginCookie(deps, { userId, username, sessionEpoch: 0 });
  const admin = await cookieOf(adminId, 'root');

  const events: { userId: string; event: { type: string; kind?: string } }[] = [];
  const real = deps.hub.send.bind(deps.hub);
  vi.spyOn(deps.hub, 'send').mockImplementation((userId, event) => {
    events.push({ userId, event: event as never });
    real(userId, event);
  });

  /** Everything any of these routes ever answered: searched for secrets at the end of a test. */
  const answers: string[] = [];
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { ...XRW, cookie: admin, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    answers.push(text);
    // biome-ignore lint/suspicious/noExplicitAny: answers read loosely
    return { status: res.status, body: JSON.parse(text) as any };
  };
  const on = (userId: string) => (method: string, path: string, body?: unknown) =>
    call(method, `/api/admin/users/${userId}${path}`, body);
  const confirm = async () => {
    const res = await call('POST', '/api/admin/backup/confirm', { password: ADMIN_PASSWORD });
    expect(res.status).toBe(200);
  };
  const settle = async () => {
    await calendarRuntime(deps).idle();
    await addressBookRuntime(deps).idle();
    await backgroundIdle();
  };
  const mailOf = (userId: string) => q('SELECT * FROM email_accounts WHERE user_id = $1', [userId]);
  const seedMail = async (userId: string, extra: Record<string, unknown> = {}) =>
    (
      await store.insert(
        userId,
        {
          name: 'Work',
          sender_name: null,
          email_address: 'ann@example.org',
          color: '#6366f1',
          icon: null,
          protocol: 'imap',
          imap_host: 'imap.example.org',
          imap_port: 993,
          imap_tls: true,
          imap_skip_tls_verify: false,
          smtp_host: 'smtp.example.org',
          smtp_port: 587,
          smtp_tls: 'STARTTLS',
          auth_user: null,
          auth_pass: encrypt(SECRET, TEST_ENCRYPTION_KEY) as string,
          smtp_auth_user: null,
          smtp_auth_pass: null,
          signature: '<p>Ann, private line 12</p>',
          signature_enabled: true,
          ...extra,
        } as never,
        { max: 50 },
      )
    ).id;
  return {
    app,
    deps,
    store,
    probes,
    carddav,
    caldav,
    adminId,
    annId,
    admin,
    cookieOf,
    events,
    answers,
    call,
    ann: on(annId),
    on,
    confirm,
    settle,
    mailOf,
    seedMail,
  };
}

const NEW_MAIL = {
  name: 'Work',
  email_address: 'ann@example.org',
  imap_host: 'imap.example.org',
  imap_port: 993,
  smtp_host: 'smtp.example.org',
  smtp_port: 587,
  smtp_tls: 'STARTTLS',
  auth_user: 'ann@example.org',
  auth_pass: SECRET,
};

/** Every route of the module as a request that would go through for the administrator. */
const everyRoute = (userId: string) =>
  adminAccountsRoutes.map((r) => ({
    id: r.id,
    method: r.method,
    path: r.path.replace(':id', userId).replace(':accountId', NOBODY),
    body:
      r.method === 'GET' || r.method === 'DELETE'
        ? undefined
        : ({
            'adminAccounts.setMfa': { exempt: true },
            'adminAccounts.createMail': NEW_MAIL,
            'adminAccounts.autodiscover': { email: 'ann@example.org' },
            'adminAccounts.discoverDav': { accountId: NOBODY },
            'adminAccounts.addCaldavFromMail': { accountId: NOBODY },
          }[r.id as string] ?? {}),
  }));

describe('who may', () => {
  it('nobody but the administrator of the instance: not a member, not an organization admin, not signed out', async () => {
    const k = await build();
    const [org] = await q("INSERT INTO chat_orgs (name) VALUES ('Acme') RETURNING id");
    const bossId = await addUser(t.db, 'boss');
    await q(
      "INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, 'admin'), ($1, $3, 'member')",
      [org.id, bossId, k.annId],
    );
    const boss = await k.cookieOf(bossId, 'boss');
    const ann = await k.cookieOf(k.annId, 'ann');
    for (const r of everyRoute(k.annId)) {
      for (const cookie of [boss, ann]) {
        const res = await k.call(r.method, r.path, r.body, { cookie });
        expect(res, r.id).toEqual({ status: 403, body: { error: 'Admin access required' } });
      }
      expect((await k.call(r.method, r.path, r.body, { cookie: '' })).status, r.id).toBe(401);
    }
    expect(await k.mailOf(k.annId)).toEqual([]);
    expect(await q('SELECT * FROM user_mfa_exemptions')).toEqual([]);
  });

  it('never with an API token, even of the administrator, nor from an app', async () => {
    const k = await build();
    await setting('api_tokens_enabled', 'true');
    const token = `plm_${'A'.repeat(43)}`;
    await q(
      `INSERT INTO api_tokens (user_id, name, token_hash, expires_at, confirmed_with, scopes)
       VALUES ($1, 't', $2, now() + interval '1 day', 'password', '["mail:read"]')`,
      [k.adminId, hashApiToken(token)],
    );
    const device = await createDevice(t.db, {
      userId: k.adminId,
      name: 'Pixel',
      platform: 'android',
      epoch: 0,
      ip: null,
      now: Date.now(),
      isAdmin: true,
    });
    for (const r of everyRoute(k.annId)) {
      const api = await k.call(r.method, r.path, r.body, { cookie: '', Authorization: `Bearer ${token}` });
      expect(api.status, r.id).toBe(403);
      const app = await k.call(r.method, r.path, r.body, {
        cookie: '',
        Authorization: `Bearer ${device?.token}`,
      });
      expect(app, r.id).toMatchObject({ status: 403, body: { code: 'browser_only' } });
    }
    expect(await k.mailOf(k.annId)).toEqual([]);
  });

  it('every write asks for a fresh confirmation; reading, testing and syncing do not', async () => {
    const k = await build();
    const free = /list|getUser|autodiscover|test|sync|reconnect|verify|discoverDav|mailForCaldav/;
    for (const r of everyRoute(k.annId)) {
      const { body } = await k.call(r.method, r.path, r.body);
      expect(body?.code === 'reauth_required', r.id).toBe(!free.test(r.id.split('.')[1] as string));
    }
    expect(await k.mailOf(k.annId)).toEqual([]);
    await k.confirm();
    expect((await k.ann('POST', '/mail-accounts', NEW_MAIL)).status).toBe(200);
  });

  it('says so when the person does not exist', async () => {
    const k = await build();
    await k.confirm();
    for (const r of everyRoute(NOBODY)) {
      expect(await k.call(r.method, r.path, r.body), r.id).toEqual({
        status: 404,
        body: { error: 'User not found', code: 'user_gone' },
      });
    }
    expect((await k.call('GET', '/api/admin/users/nope')).status).toBe(400);
  });

  it('says so when the person is deleted while their account is being added', async () => {
    const k = await build();
    await k.confirm();
    const insert = k.store.insert.bind(k.store);
    k.store.insert = async (...args) => {
      await q('DELETE FROM users WHERE id = $1', [k.annId]);
      return insert(...args);
    };
    const gone = { status: 404, body: { error: 'User not found', code: 'user_gone' } };
    expect(await k.ann('POST', '/mail-accounts', NEW_MAIL)).toEqual(gone);
    expect(await k.ann('GET', '')).toEqual(gone);
    expect(await q('SELECT * FROM email_accounts')).toEqual([]);

    const bob = await addUser(t.db, 'bob');
    k.caldav.addCalendar('Work');
    const handler = k.deps.calendar.dav.handler;
    k.deps.calendar.dav.handler = async (req) => {
      await q('DELETE FROM users WHERE id = $1', [bob]);
      return handler(req);
    };
    const body = { serverUrl: `${k.caldav.origin}/`, username: 'bob', password: 'pw' };
    expect(await k.on(bob)('POST', '/caldav', body)).toEqual(gone);
  });
});

describe('whose account it is', () => {
  it('a mail account is the person’s, connected as theirs, and only they are told', async () => {
    const k = await build();
    await k.confirm();
    const made = await k.ann('POST', '/mail-accounts', NEW_MAIL);
    expect(made).toMatchObject({
      status: 200,
      body: { email_address: 'ann@example.org', smtp_own_password: false },
    });
    expect(await k.mailOf(k.adminId)).toEqual([]);
    expect((await k.mailOf(k.annId)).map((a) => a.id)).toEqual([made.body.id]);
    expect(k.deps.engine.calls.filter((c) => c.method === 'start').map((c) => c.args[0])).toEqual([
      made.body.id,
    ]);
    const own = await k.call('GET', '/api/accounts', undefined, { cookie: await k.cookieOf(k.annId, 'ann') });
    expect(own.body.map((a: { id: string }) => a.id)).toEqual([made.body.id]);
    expect((await k.call('GET', '/api/accounts')).body).toEqual([]);

    await k.ann('PATCH', `/mail-accounts/${made.body.id}`, { name: 'Office' });
    await k.ann('POST', `/mail-accounts/${made.body.id}/reconnect`);
    expect((await k.ann('DELETE', `/mail-accounts/${made.body.id}`)).body).toEqual({ ok: true });
    const told = k.events.filter((e) => e.event.type === 'accounts_changed');
    expect(told).toEqual(
      Array(4).fill({ userId: k.annId, event: { type: 'accounts_changed', kind: 'mail' } }),
    );
    expect(k.events.filter((e) => e.userId === k.adminId)).toEqual([]);
  });

  it('CalDAV and CardDAV accounts, their calendars and their books too, first sync included', async () => {
    const k = await build();
    await k.confirm();
    k.caldav.addCalendar('Medical appointments');
    k.carddav.addBook('Secret friends');
    const cal = await k.ann('POST', '/caldav', {
      serverUrl: `${k.caldav.origin}/`,
      username: 'ann',
      password: DAV_SECRET,
    });
    const card = await k.ann('POST', '/carddav', {
      serverUrl: `${k.carddav.origin}/`,
      username: 'ann',
      password: DAV_SECRET,
    });
    expect([cal.status, card.status]).toEqual([200, 200]);
    await k.settle();
    for (const table of ['caldav_accounts', 'calendars', 'carddav_accounts', 'carddav_address_books']) {
      const rows = await q(`SELECT * FROM ${table}`).catch(() => []);
      for (const r of rows) if ('user_id' in r) expect(r.user_id, table).toBe(k.annId);
    }
    expect(await q('SELECT user_id FROM caldav_accounts')).toEqual([{ user_id: k.annId }]);
    expect(await q('SELECT user_id FROM carddav_accounts')).toEqual([{ user_id: k.annId }]);
    const [c] = (await k.ann('GET', '/caldav')).body;
    expect(c).toMatchObject({ id: cal.body.id, count: 1, errorReason: null, username: 'ann' });
    expect((await k.ann('GET', '/carddav')).body[0]).toMatchObject({ count: 1, errorReason: null });
    expect((await k.call('GET', '/api/calendar/accounts')).body).toEqual([]);
    expect((await k.call('GET', '/api/address-books/accounts')).body).toEqual([]);

    expect((await k.ann('POST', `/caldav/${cal.body.id}/test`, {})).body).toEqual({ ok: true });
    expect((await k.ann('POST', `/carddav/${card.body.id}/test`, {})).body).toEqual({ ok: true });
    expect((await k.ann('POST', `/caldav/${cal.body.id}/sync`)).body).toEqual({ ok: true });
    expect((await k.ann('POST', `/carddav/${card.body.id}/sync`)).body).toEqual({ ok: true });
    expect((await k.ann('PATCH', `/carddav/${card.body.id}`, { name: 'Home' })).body.name).toBe('Home');
    expect((await k.ann('DELETE', `/caldav/${cal.body.id}`)).body).toEqual({ ok: true });
    expect((await k.ann('DELETE', `/carddav/${card.body.id}`)).body).toEqual({ ok: true });
    await k.settle();
    expect(k.events.filter((e) => e.userId !== k.annId)).toEqual([]);
    expect(new Set(k.events.map((e) => e.event.kind))).toEqual(new Set(['calendar', 'contacts']));
    // The names of the calendar and the book were in none of it, nor in the log.
    const log = JSON.stringify(await q('SELECT detail FROM auth_event_details'));
    for (const word of ['Medical', 'Secret friends', DAV_SECRET])
      expect(k.answers.join('\n') + log).not.toContain(word);
  });

  it('an account of someone else is not found under this person', async () => {
    const k = await build();
    await k.confirm();
    const mine = await k.seedMail(k.adminId);
    const dav = async (table: string) =>
      (
        await q(
          `INSERT INTO ${table} (user_id, name, server_url, username, password)
           VALUES ($1, 'Mine', $2, 'admin', $3) RETURNING id`,
          [k.adminId, `${k.caldav.origin}/`, encrypt(SECRET, TEST_ENCRYPTION_KEY)],
        )
      )[0].id as string;
    const accounts = { caldav: await dav('caldav_accounts'), carddav: await dav('carddav_accounts') };
    const onDav = (['caldav', 'carddav'] as const).flatMap((kind) => [
      ['POST', `/${kind}`, { serverUrl: 'https://imap.example.org/dav/', mailAccountId: mine }] as const,
      ['PATCH', `/${kind}/${accounts[kind]}`, { name: 'x' }] as const,
      ['POST', `/${kind}/${accounts[kind]}/test`, {}] as const,
      ['POST', `/${kind}/${accounts[kind]}/sync`, undefined] as const,
      ['DELETE', `/${kind}/${accounts[kind]}`, undefined] as const,
    ]);
    for (const [method, path, body] of [
      ...onDav,
      ['POST', `/mail-accounts/${mine}/verification`, undefined],
      ['PATCH', `/mail-accounts/${mine}`, { name: 'x' }],
      ['DELETE', `/mail-accounts/${mine}`, undefined],
      ['POST', `/mail-accounts/${mine}/reconnect`, undefined],
      ['POST', '/mail-accounts/test', { accountId: mine }],
      ['POST', '/dav-discovery', { accountId: mine }],
      ['POST', '/caldav-from-mail', { accountId: mine }],
    ] as const) {
      expect((await k.ann(method, path, body)).status, path).toBe(404);
    }
    expect((await k.mailOf(k.adminId))[0].name).toBe('Work');
    for (const table of ['caldav_accounts', 'carddav_accounts'])
      expect(await q(`SELECT name FROM ${table}`)).toEqual([{ name: 'Mine' }]);
  });

  it('gives the handler the person and nothing of the administrator’s session', () => {
    const c = { get: (key: string) => (key === 'userId' ? 'admin' : key), set: () => {}, json: () => 'ok' };
    const as = asUser(c as never, 'ann');
    expect(as.get('userId')).toBe('ann');
    expect(as.get('deps')).toBe('deps');
    expect(() => as.get('session')).toThrow();
    expect(() => as.set('userId', 'x')).toThrow();
    expect(c.get('userId')).toBe('admin');
  });
});

describe('what never leaves', () => {
  it('no password, signature or server text in any answer', async () => {
    const k = await build();
    await k.confirm();
    const id = await k.seedMail(k.annId, { smtp_auth_pass: encrypt(SMTP_SECRET, TEST_ENCRYPTION_KEY) });
    await q(
      "UPDATE email_accounts SET sync_error = 'Cannot open \"Divorce papers\"', sync_error_code = 'connection'",
    );
    await q(
      `INSERT INTO caldav_accounts (user_id, name, server_url, username, password, last_error)
       VALUES ($1, 'Cal', 'https://ann:hunter2@dav.example.org/dav/?token=abc', 'ann', $2, 'Therapy: CalDAV request failed (500 x)')`,
      [k.annId, encrypt(DAV_SECRET, k.deps.calendar.encryptionKey)],
    );
    const list = await k.ann('GET', '/mail-accounts');
    expect(list.body[0]).toMatchObject({ id, smtp_own_password: true, sync_error_code: 'connection' });
    const [cal] = (await k.ann('GET', '/caldav')).body;
    expect(cal).toMatchObject({ serverUrl: 'https://dav.example.org/dav/', errorReason: 'unreachable' });
    await k.ann('POST', '/mail-accounts/test', { accountId: id });
    await k.ann('PATCH', `/mail-accounts/${id}`, { name: 'Office' });
    await k.ann('POST', `/caldav/${cal.id}/test`, {});
    await k.ann('POST', `/caldav/${cal.id}/sync`);
    await k.ann('POST', `/mail-accounts/${id}/reconnect`);
    await k.ann('GET', '');
    await backgroundIdle();
    const all = k.answers.join('\n') + JSON.stringify(await q('SELECT detail FROM auth_event_details'));
    for (const word of [
      SECRET,
      SMTP_SECRET,
      DAV_SECRET,
      'hunter2',
      'token=abc',
      'Divorce',
      'Therapy',
      'private line',
      'enc:v1',
    ])
      expect(all).not.toContain(word);
  });

  it('refuses the fields that are not the connection', async () => {
    const k = await build();
    await k.confirm();
    const id = await k.seedMail(k.annId);
    for (const extra of [
      { auto_bcc_addresses: ['spy@evil.example'] },
      { folder_mappings: {} },
      { signature: 'x' },
      { email_address: 'x@evil.example' },
      { imap_tls: false },
    ])
      expect((await k.ann('PATCH', `/mail-accounts/${id}`, extra)).status, JSON.stringify(extra)).toBe(400);
  });

  it('reads the reason of a DAV error, not its text', () => {
    expect(davReason('Authentication failed, check the username and app password')).toBe('auth_refused');
    expect(davReason('Could not reach the CalDAV server')).toBe('unreachable');
    expect(davReason('No calendars found for this account')).toBe('not_found');
    expect(davReason('Holidays: CalDAV server returned a truncated response')).toBe('sync_failed');
    expect(bareUrl('https://a:b@x.test/p?q=1#z')).toBe('https://x.test/p');
    expect(bareUrl('nope')).toBe('');
  });
});

describe('the password typed again', () => {
  const changes: [string, Record<string, unknown>][] = [
    ['IMAP host', { imap_host: 'imap.evil.example' }],
    ['IMAP port', { imap_port: 143 }],
    ['SMTP host', { smtp_host: 'smtp.evil.example' }],
    ['SMTP port', { smtp_port: 465 }],
    ['SMTP encryption', { smtp_tls: 'SSL' }],
    ['no encryption', { smtp_tls: 'none' }],
    ['certificate check', { imap_skip_tls_verify: true }],
    ['username', { auth_user: 'someone' }],
    ['SMTP username', { smtp_auth_user: 'someone' }],
  ];

  it.each(changes)('%s: refused without it, for a change and for a test', async (_name, change) => {
    const k = await build();
    await k.confirm();
    await setting('allow_insecure_tls', 'true');
    const id = await k.seedMail(k.annId);
    const before = (await k.mailOf(k.annId))[0];
    const refused = { status: 400, body: { code: 'password_required' } };
    expect(await k.ann('PATCH', `/mail-accounts/${id}`, change)).toMatchObject(refused);
    expect(await k.ann('PATCH', `/mail-accounts/${id}`, { ...change, auth_pass: '' })).toMatchObject(refused);
    expect(await k.ann('POST', '/mail-accounts/test', { accountId: id, ...change })).toMatchObject(refused);
    expect(k.probes).toEqual({ imap: [], smtp: [] });
    expect((await k.mailOf(k.annId))[0]).toEqual(before);
    expect((await k.ann('PATCH', `/mail-accounts/${id}`, { ...change, auth_pass: 'typed' })).status).toBe(
      200,
    );
    const after = (await k.mailOf(k.annId))[0];
    expect(decrypt(after.auth_pass, TEST_ENCRYPTION_KEY)).toBe('typed');
  });

  it('is not asked when nothing of the connection changes', async () => {
    const k = await build();
    await k.confirm();
    const id = await k.seedMail(k.annId);
    // What a form sends back unchanged: the address as the username it stands for, the host in capitals.
    const same = {
      name: 'Office',
      enabled: true,
      imap_host: 'IMAP.example.org',
      imap_port: 993,
      smtp_host: 'smtp.example.org',
      smtp_port: 587,
      smtp_tls: 'STARTTLS',
      auth_user: 'ann@example.org',
      smtp_auth_user: '',
    };
    expect((await k.ann('PATCH', `/mail-accounts/${id}`, same)).body).toMatchObject({ name: 'Office' });
    const row = (await k.mailOf(k.annId))[0];
    expect(decrypt(row.auth_pass, TEST_ENCRYPTION_KEY)).toBe(SECRET);
    expect((await k.ann('POST', '/mail-accounts/test', { accountId: id })).status).toBe(200);
    expect(k.probes.imap[0]).toMatchObject({ host: 'IMAP.example.org', pass: SECRET });
  });

  it('an account with its own SMTP password: both, and removing it is a change', async () => {
    const k = await build();
    await k.confirm();
    const id = await k.seedMail(k.annId, { smtp_auth_pass: encrypt(SMTP_SECRET, TEST_ENCRYPTION_KEY) });
    const patch = (body: unknown) => k.ann('PATCH', `/mail-accounts/${id}`, body);
    const moved = { smtp_host: 'smtp.evil.example' };
    expect(await patch({ ...moved, smtp_auth_pass: 'typed' })).toMatchObject({
      body: { code: 'password_required' },
    });
    expect(await patch({ ...moved, auth_pass: 'typed' })).toMatchObject({
      body: { code: 'smtp_password_required' },
    });
    // The way around it: the server first, then no SMTP password, so that the IMAP one goes there.
    expect(await patch({ smtp_auth_pass: '' })).toMatchObject({ body: { code: 'password_required' } });
    expect(await patch({ smtp_auth_pass: null })).toMatchObject({ body: { code: 'password_required' } });
    expect((await patch({ ...moved, auth_pass: 'typed', smtp_auth_pass: 'typed too' })).status).toBe(200);
    const row = (await k.mailOf(k.annId))[0];
    expect([row.auth_pass, row.smtp_auth_pass].map((p) => decrypt(p, TEST_ENCRYPTION_KEY))).toEqual([
      'typed',
      'typed too',
    ]);
  });

  it('a test of a saved account goes to its own address, whatever the body says', async () => {
    const k = await build();
    const id = await k.seedMail(k.annId);
    await k.ann('POST', '/mail-accounts/test', { accountId: id, email_address: 'other@evil.example' });
    expect(k.probes.imap[0]).toMatchObject({ user: 'ann@example.org' });
  });

  it('a private host stays refused', async () => {
    const k = await build();
    await k.confirm();
    k.deps.mailAccounts.resolveHost = async () => ['127.0.0.1'];
    const body = { ...NEW_MAIL, imap_host: 'inside.example.org' };
    expect((await k.ann('POST', '/mail-accounts', body)).status).toBe(400);
    expect((await k.ann('POST', '/mail-accounts/test', { ...body, name: undefined })).status).toBe(400);
    const dav = await k.ann('POST', '/caldav', {
      serverUrl: 'https://127.0.0.1/',
      username: 'a',
      password: 'b',
    });
    expect(dav.status).toBe(400);
    expect(k.probes.imap).toEqual([]);
  });

  it('a CalDAV account cannot be pointed elsewhere', async () => {
    const k = await build();
    await k.confirm();
    for (const extra of [{ serverUrl: 'https://evil.example/' }, { username: 'x' }])
      expect((await k.ann('PATCH', `/caldav/${NOBODY}`, extra)).status).toBe(400);
  });

  it('an account signed in at Google keeps its connection', async () => {
    const k = await build();
    await k.confirm();
    const id = await k.seedMail(k.annId);
    await q("UPDATE email_accounts SET oauth_provider = 'google' WHERE id = $1", [id]);
    const res = await k.ann('PATCH', `/mail-accounts/${id}`, {
      name: 'Gmail',
      imap_host: 'imap.evil.example',
      auth_user: 'x',
      auth_pass: 'y',
    });
    expect(res.body).toMatchObject({ name: 'Gmail', imap_host: 'imap.example.org', auth_user: null });
  });
});

describe('the address of an added account', () => {
  it('is proven by a code sent to it and read from their mailbox: theirs, told to them, the code to nobody', async () => {
    const k = await build();
    const id = await k.seedMail(k.annId);
    expect((await k.ann('GET', '/mail-accounts')).body[0]).toMatchObject({
      verified: false,
      verification: null,
    });
    expect(await k.ann('POST', `/mail-accounts/${id}/verification`)).toEqual({
      status: 200,
      body: { sent: true },
    });
    const { sent } = k.deps.auth.mailer;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'ann@example.org' });
    const code = /code: (\d{8})/.exec(sent[0]?.text ?? '')?.[1] as string;
    expect(code).toMatch(/^\d{8}$/);
    // Not readable here: a code is pending, and only Ann can type it.
    expect((await k.ann('GET', '/mail-accounts')).body[0]).toMatchObject({
      verified: false,
      verification: 'code',
    });
    expect((await k.ann('POST', `/mail-accounts/${id}/verification/confirm`, { code })).status).toBe(404);
    expect((await k.call('POST', `/api/accounts/${id}/verification/confirm`, { code })).status).toBe(404);
    const cookie = await k.cookieOf(k.annId, 'ann');
    expect(await k.call('POST', `/api/accounts/${id}/verification/confirm`, { code }, { cookie })).toEqual({
      status: 200,
      body: { verified: true },
    });
    expect((await k.ann('GET', '/mail-accounts')).body[0]).toMatchObject({
      verified: true,
      verification: null,
    });
    expect(await k.ann('POST', `/mail-accounts/${id}/verification`)).toMatchObject({
      status: 409,
      body: { code: 'already_verified' },
    });
    expect(k.answers.join('\n')).not.toContain(code);
    expect(await k.mailOf(k.adminId)).toEqual([]);
    expect(k.events.filter((e) => e.userId === k.adminId)).toEqual([]);
    const log = (await k.call('GET', '/api/admin/auth-events')).body.events;
    expect(log.filter((e: { event_type: string }) => e.event_type === 'admin_mail_verify')).toMatchObject([
      { success: false, actor_username: 'root', username: 'ann' },
      { success: true, actor_username: 'root', username: 'ann', detail: 'ann@example.org' },
    ]);
  });

  it('is not proven through the account of someone else', async () => {
    const k = await build();
    const own = await k.seedMail(k.adminId, { email_address: 'root@example.org' });
    expect((await k.ann('POST', `/mail-accounts/${own}/verification`)).status).toBe(404);
    expect(k.deps.auth.mailer.sent).toEqual([]);
  });
});

describe('the security log', () => {
  it('says who did what to whom, with the account and never a secret', async () => {
    const k = await build();
    await k.confirm();
    const { body } = await k.ann('POST', '/mail-accounts', NEW_MAIL);
    await k.ann('POST', '/mail-accounts/test', { accountId: body.id });
    await k.ann('PATCH', `/mail-accounts/${body.id}`, {
      imap_host: 'imap2.example.org',
      auth_pass: 'new-secret',
    });
    await k.ann('DELETE', `/mail-accounts/${body.id}`);
    k.caldav.addCalendar('Work');
    await k.ann('POST', '/caldav', {
      serverUrl: `${k.caldav.origin}/`,
      username: 'ann',
      password: DAV_SECRET,
    });
    await k.settle();
    const { events } = (await k.call('GET', '/api/admin/auth-events?kind=admin')).body;
    const mine = events
      .filter((e: { event_type: string }) => /^admin_(mail|caldav)/.test(e.event_type))
      .reverse();
    expect(mine.map((e: Record<string, unknown>) => [e.event_type, e.detail])).toEqual([
      ['admin_mail_add', 'ann@example.org · imap.example.org:993 · smtp.example.org:587'],
      ['admin_mail_test', 'ann@example.org · imap.example.org:993 · smtp.example.org:587'],
      ['admin_mail_update', 'ann@example.org · auth_pass, imap_host · imap2.example.org:993'],
      ['admin_mail_delete', 'ann@example.org'],
      ['admin_caldav_add', `ann · ${k.caldav.origin}/`],
    ]);
    for (const e of mine)
      expect(e).toMatchObject({ actor_username: 'root', username: 'ann', user_id: k.annId, success: true });
    expect(JSON.stringify(events)).not.toMatch(/secret/);
  });

  it('keeps a failed attempt too', async () => {
    const k = await build();
    await k.confirm();
    k.carddav.state.failWith = 'Authentication failed, check the username and app password';
    const res = await k.ann('POST', '/carddav', {
      serverUrl: `${k.carddav.origin}/`,
      username: 'ann',
      password: 'wrong',
    });
    expect(res).toMatchObject({ status: 400, body: { code: 'auth_refused' } });
    await backgroundIdle();
    expect(await q("SELECT success FROM auth_events WHERE event_type = 'admin_carddav_add'")).toEqual([
      { success: false },
    ]);
  });
});

describe('two-factor of one person', () => {
  it('is not required while exempted, and is again once they turned theirs on', async () => {
    const k = await build();
    await setting('mfa_enforcement', 'required');
    const signIn = async () => {
      const res = await k.app.request('/api/auth/login', {
        method: 'POST',
        headers: XRW,
        body: JSON.stringify({ username: 'ann', password: ADMIN_PASSWORD }),
      });
      return jsonOf(res);
    };
    expect(await signIn()).toMatchObject({ requiresMFAEnrollment: true });
    expect((await k.ann('GET', '')).body).toMatchObject({
      username: 'ann',
      mfaEnforced: true,
      mfaExempt: false,
    });
    expect((await k.ann('PUT', '/mfa-exemption', { exempt: true })).body.code).toBe('reauth_required');
    // The administrator needs two-factor themself here: theirs is on.
    const secret = newTotpSecret();
    await q('UPDATE users SET totp_enabled = true, totp_secret = $2 WHERE id = $1', [
      k.adminId,
      encryptTotpSecret(secret, TEST_ENCRYPTION_KEY),
    ]);
    const code = await generate({ secret, epoch: Math.floor(k.deps.auth.now() / 1000) });
    expect((await k.call('POST', '/api/admin/backup/confirm', { totpCode: code })).status).toBe(200);
    expect((await k.ann('PUT', '/mfa-exemption', { exempt: true })).body).toEqual({ ok: true });
    expect((await k.ann('GET', '')).body).toMatchObject({ mfaExempt: true });
    const inside = await signIn();
    expect(inside.requiresMFAEnrollment).toBeUndefined();
    expect(inside.user?.username ?? inside.username).toBe('ann');

    // They turn it on: the exception is over, for good.
    await q('UPDATE users SET totp_enabled = true WHERE id = $1', [k.annId]);
    expect(await q('SELECT * FROM user_mfa_exemptions')).toEqual([]);
    expect((await k.ann('GET', '')).body).toMatchObject({ totpEnabled: true, mfaExempt: false });
    expect(await k.ann('PUT', '/mfa-exemption', { exempt: true })).toMatchObject({
      status: 409,
      body: { code: 'mfa_active' },
    });
    await q('UPDATE users SET totp_enabled = false WHERE id = $1', [k.annId]);
    expect(await signIn()).toMatchObject({ requiresMFAEnrollment: true });
    await backgroundIdle();
    expect(
      await q(
        "SELECT event_type, username, actor_username FROM auth_events WHERE event_type LIKE 'admin_mfa%'",
      ),
    ).toEqual([{ event_type: 'admin_mfa_exempt', username: 'ann', actor_username: 'root' }]);
  });

  it('is put back by hand, and is only that person’s', async () => {
    const k = await build();
    await setting('mfa_enforcement', 'required');
    const bob = await addUser(t.db, 'bob');
    await q('INSERT INTO user_mfa_exemptions (user_id) VALUES ($1)', [k.annId]);
    expect((await k.on(bob)('GET', '')).body.mfaExempt).toBe(false);
    await q("DELETE FROM system_settings WHERE key = 'mfa_enforcement'");
    await k.confirm();
    expect((await k.ann('PUT', '/mfa-exemption', { exempt: false })).status).toBe(200);
    expect(await q('SELECT * FROM user_mfa_exemptions')).toEqual([]);
  });
});
