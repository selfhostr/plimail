import { autoreplyRoutes } from '@plimail/contract';
import { encrypt } from '@plimail/core';
import { generateScript } from '@plimail/sieve';
import type { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AccountRow } from '../accounts/store.ts';
import { maintainSieve } from '../autoreply/service.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import type { AppEnv } from '../env.ts';
import { appSieve } from '../sieve/accountSieve.ts';
import { type FakeSieve, startFakeSieve } from '../sieve/fakeManageSieve.ts';
import {
  createTestApp,
  createTestDeps,
  jsonOf,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { registerAutoreplyRoutes } from './autoreply.ts';
import { registerSieveRoutes } from './sieve.ts';

const ACCOUNT = '21111111-2222-4333-8444-555555555555';
const POP = '21111111-2222-4333-8444-777777777777';
const JSON_HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'Plimail' };

let pg: PgliteDb;
let userId: string;
let deps: TestDeps;
let app: Hono<AppEnv>;
let cookie: string;
let otherCookie: string;
let sieve: FakeSieve | null = null;

function accountRow(id: string, over: Partial<AccountRow> = {}): AccountRow {
  return {
    id,
    user_id: userId,
    name: 'Ann',
    sender_name: null,
    email_address: 'ann@example.org',
    color: '#000',
    icon: null,
    protocol: 'imap',
    imap_host: '127.0.0.1',
    imap_port: 143,
    imap_tls: false,
    imap_skip_tls_verify: false,
    smtp_host: 'smtp.example.org',
    smtp_port: 587,
    smtp_tls: 'starttls',
    auth_user: 'ann@example.org',
    auth_pass: encrypt('secret', TEST_ENCRYPTION_KEY) as string,
    smtp_auth_user: null,
    smtp_auth_pass: null,
    oauth_provider: null,
    oauth_tenant_id: null,
    oauth_public_client: false,
    enabled: true,
    include_in_unified_inbox: true,
    notifications_muted: false,
    notification_places: 'all',
    notification_folders: ['INBOX'],
    last_sync: null,
    sync_error: null,
    sync_error_code: null,
    sort_order: 0,
    folder_mappings: {},
    signature: null,
    signature_id: null,
    signature_enabled: false,
    created_at: new Date(),
    categorization_enabled: false,
    auto_cc_addresses: [],
    auto_bcc_addresses: [],
    ...over,
  };
}

beforeAll(async () => {
  pg = await createPgliteDb();
  userId = await addUser(pg.db, 'ann');
  await pg.db
    .insertInto('email_accounts')
    .values({ id: ACCOUNT, user_id: userId, name: 'Ann', email_address: 'ann@example.org' } as never)
    .execute();
  await pg.pool.query(
    `INSERT INTO account_aliases (account_id, name, email) VALUES ($1, 'Ann Work', 'Ann@Work.example')`,
    [ACCOUNT],
  );
});
afterAll(() => pg.close());
afterEach(async () => {
  vi.unstubAllEnvs();
  await sieve?.close();
  sieve = null;
  await pg.pool.query('DELETE FROM mail_autoreply_settings');
});

/** The app with a fake ManageSieve server (or a closed port when `reachable` is false). */
async function boot(fake: Parameters<typeof startFakeSieve>[0] = {}, reachable = true) {
  sieve = await startFakeSieve(fake);
  deps = createTestDeps();
  deps.db = pg.db;
  deps.sieve = { port: reachable ? sieve.port : 1, timeoutMs: 2000 };
  const store = deps.mailAccounts.store;
  store.settings = { allowPrivateHosts: true, allowInsecureTls: true, allowNonstandardPorts: true };
  store.accounts.set(ACCOUNT, accountRow(ACCOUNT));
  store.accounts.set(POP, accountRow(POP, { protocol: 'pop3' }));
  deps.users.add(userId);
  app = createTestApp(deps, { routes: [registerAutoreplyRoutes] }).app;
  cookie = await loginCookie(deps, { userId });
  const otherId = '99999999-2222-4333-8444-555555555555';
  deps.users.add(otherId);
  otherCookie = await loginCookie(deps, { userId: otherId });
  return sieve;
}

function call(method: string, path: string, body?: unknown, who = cookie) {
  return app.request(`/api/autoreply${path}`, {
    method,
    headers: { ...JSON_HEADERS, cookie: who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** A fake server holding the old backend's vacation, on, in Plimail's script. */
const legacy = () => {
  const extensions = ['fileinto', 'imap4flags', 'vacation', 'date', 'relational'];
  const content = generateScript(
    {
      rules: [],
      vacation: {
        enabled: true,
        subject: 'Old away',
        body: 'Back soon.',
        start: null,
        end: '2027-01-10',
        days: 4,
        addresses: [],
      },
    },
    { extensions },
  );
  return { extensions, scripts: { plimail: content }, active: 'plimail' };
};

const reply = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  startDate: '2026-12-20',
  endDate: '2027-01-04',
  timeZone: 'Europe/Zurich',
  subjectMode: 'custom',
  subject: 'Away until January 4',
  bodyText: 'I am away.\nBack on January 4.',
  bodyHtml: null,
  intervalDays: 5,
  mode: 'auto',
  ...over,
});

describe('contract', () => {
  it('has the two routes', () => {
    expect(autoreplyRoutes.map((r) => r.id)).toEqual(['autoreply.get', 'autoreply.update']);
  });
});

describe('autoreply.get', () => {
  it('answers the defaults before any save, reading the server once and writing nothing', async () => {
    const s = await boot();
    const res = await call('GET', `/${ACCOUNT}`);
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toMatchObject({
      accountId: ACCOUNT,
      enabled: false,
      intervalDays: 7,
      mode: 'auto',
      engine: null,
      updatedAt: null,
      sievePending: false,
    });
    expect(s.connections).toBe(1);
    expect(s.commands).not.toContain('PUTSCRIPT');
  });

  it('remembers a server without vacation, and reads on a budget apart from the saves', async () => {
    const s = await boot();
    await call('GET', `/${ACCOUNT}`);
    await call('GET', `/${ACCOUNT}`);
    expect(s.connections).toBe(1);
    // the read budget spent: the defaults, no connection, and saves still go through
    for (let i = 0; i < 10; i++)
      deps.mailAccounts.rateLimiter.consume(`autoreply-read:${userId}`, 10, 60_000);
    const fresh = createTestApp(deps, { routes: [registerAutoreplyRoutes] }).app;
    const res = await fresh.request(`/api/autoreply/${ACCOUNT}`, { headers: { ...JSON_HEADERS, cookie } });
    expect(await jsonOf(res)).toMatchObject({ enabled: false, engine: null });
    expect(s.connections).toBe(1);
    expect((await call('PUT', `/${ACCOUNT}`, reply())).status).toBe(200);
  });

  it('shows a vacation already on the server (old backend) and keeps it as the Sieve reply', async () => {
    const s = await boot(legacy());
    const body = await jsonOf(await call('GET', `/${ACCOUNT}`));
    expect(body).toMatchObject({
      enabled: true,
      engine: 'sieve',
      subject: 'Old away',
      bodyText: 'Back soon.',
      intervalDays: 4,
      endDate: '2027-01-10',
    });
    expect(s.commands).not.toContain('PUTSCRIPT');
    // read once: the row exists now, the next GET does not connect
    const before = s.connections;
    await call('GET', `/${ACCOUNT}`);
    expect(s.connections).toBe(before);
  });

  it('turns an old server vacation off before Plimail answers, even without a prior GET', async () => {
    const s = await boot(legacy());
    const res = await call('PUT', `/${ACCOUNT}`, reply({ mode: 'plimail' }));
    expect(await jsonOf(res)).toMatchObject({ enabled: true, engine: 'plimail' });
    expect(s.scripts.get('plimail')).toMatch(/^if (allof \()?false/m);
  });

  it('turns an old server vacation off when the reply is turned off', async () => {
    const s = await boot(legacy());
    const res = await call('PUT', `/${ACCOUNT}`, reply({ enabled: false }));
    expect(await jsonOf(res)).toMatchObject({ enabled: false, engine: 'sieve', sievePending: false });
    expect(s.scripts.get('plimail')).toMatch(/^if (allof \()?false/m);
  });

  it('is 404 for another user, a POP3 account or a bad id, and 401 without a session', async () => {
    await boot();
    expect((await call('GET', `/${ACCOUNT}`, undefined, otherCookie)).status).toBe(404);
    expect((await call('GET', `/${POP}`)).status).toBe(404);
    expect((await call('GET', '/nope')).status).toBe(404);
    expect((await app.request(`/api/autoreply/${ACCOUNT}`)).status).toBe(401);
  });
});

describe('autoreply.update', () => {
  it.each([
    [{ intervalDays: 0 }, 'Days must be between 1 and 30'],
    [{ intervalDays: 31 }, 'Days must be between 1 and 30'],
    [{ startDate: '2026-02-30' }, 'Invalid date'],
    [{ startDate: '2027-01-05' }, 'The end date is before the start date'],
    [{ timeZone: 'Mars/Olympus' }, 'Unknown time zone'],
    [{ bodyText: '  ' }, 'Write the message to send'],
    [{ subject: '' }, 'Write the subject of the reply'],
    [{ subject: 'a\nBcc: x@y' }, 'Invalid subject'],
  ])('refuses %j', async (over, error) => {
    const s = await boot();
    const res = await call('PUT', `/${ACCOUNT}`, reply(over));
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toEqual({ error, code: 'invalid_autoreply' });
    expect(s.connections).toBe(0);
  });

  it('runs on Sieve when the server can, with the aliases and the dates', async () => {
    const s = await boot();
    const res = await call('PUT', `/${ACCOUNT}`, reply());
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toMatchObject({ enabled: true, engine: 'sieve', engineReason: null });
    const script = s.scripts.get('plimail') ?? '';
    expect(script).toContain('vacation :days 5 :subject "Away until January 4"');
    expect(script).toContain('"ann@example.org"');
    expect(script).toContain('"ann@work.example"');
    expect(script).toContain('currentdate :value "ge" "date" "2026-12-20"');
    expect(s.active).toBe('plimail');
    const again = await jsonOf(await call('GET', `/${ACCOUNT}`));
    expect(again).toMatchObject({ engine: 'sieve', subject: 'Away until January 4', intervalDays: 5 });
  });

  it('lets the server build the subject in reply mode', async () => {
    const s = await boot();
    await call('PUT', `/${ACCOUNT}`, reply({ subjectMode: 'reply', subject: '' }));
    expect(s.scripts.get('plimail')).not.toContain(':subject');
  });

  it('falls back to Plimail when the server is unreachable, has no vacation, or Sieve writes are off', async () => {
    await boot({}, false);
    let res = await call('PUT', `/${ACCOUNT}`, reply());
    expect(await jsonOf(res)).toMatchObject({ engine: 'plimail', engineReason: 'unavailable' });

    await pg.pool.query('DELETE FROM mail_autoreply_settings');
    await boot({ extensions: ['fileinto'] });
    res = await call('PUT', `/${ACCOUNT}`, reply());
    expect(await jsonOf(res)).toMatchObject({ engine: 'plimail', engineReason: 'no_vacation' });

    await pg.pool.query('DELETE FROM mail_autoreply_settings');
    const s = await boot();
    vi.stubEnv('IMAP_READ_ONLY', '1');
    res = await call('PUT', `/${ACCOUNT}`, reply());
    expect(await jsonOf(res)).toMatchObject({ engine: 'plimail', engineReason: 'read_only' });
    expect(s.commands.filter((c) => c === 'PUTSCRIPT')).toEqual([]);
  });

  it('keeps an HTML reply on Plimail in auto mode', async () => {
    const s = await boot();
    const res = await call('PUT', `/${ACCOUNT}`, reply({ bodyHtml: '<p>Away<script>x</script></p>' }));
    const body = await jsonOf(res);
    expect(body).toMatchObject({ engine: 'plimail', engineReason: 'html', bodyHtml: '<p>Away</p>' });
    expect(s.commands).not.toContain('PUTSCRIPT');
  });

  it('refuses mode sieve when the server cannot, and stores nothing', async () => {
    await boot({}, false);
    const res = await call('PUT', `/${ACCOUNT}`, reply({ mode: 'sieve' }));
    expect(res.status).toBe(502);
    expect((await jsonOf(res)).code).toBe('sieve_unavailable');
    expect((await jsonOf(await call('GET', `/${ACCOUNT}`))).enabled).toBe(false);
  });

  it('refuses when another script is active and cannot include Plimail, in mode sieve', async () => {
    await boot({
      extensions: ['vacation', 'date', 'relational'],
      scripts: { mine: 'keep;' },
      active: 'mine',
    });
    const res = await call('PUT', `/${ACCOUNT}`, reply({ mode: 'sieve' }));
    expect(res.status).toBe(409);
    expect((await jsonOf(res)).code).toBe('sieve_other_active');
  });

  it('turns the Sieve reply off on the server when it is disabled, keeping its text', async () => {
    const s = await boot();
    await call('PUT', `/${ACCOUNT}`, reply());
    const res = await call('PUT', `/${ACCOUNT}`, reply({ enabled: false }));
    expect(await jsonOf(res)).toMatchObject({ enabled: false, engine: 'sieve' });
    const script = s.scripts.get('plimail') ?? '';
    expect(script).toMatch(/if allof \(false,/);
    expect(script).toContain('I am away.');
  });

  it('turns the Sieve reply off before Plimail takes over, so only one answers', async () => {
    const s = await boot();
    await call('PUT', `/${ACCOUNT}`, reply());
    const res = await call('PUT', `/${ACCOUNT}`, reply({ mode: 'plimail' }));
    expect(await jsonOf(res)).toMatchObject({ enabled: true, engine: 'plimail', engineReason: null });
    expect(s.scripts.get('plimail')).toMatch(/if allof \(false,/);
  });

  it('never falls back while a Sieve reply is on and the server cannot be reached', async () => {
    await boot();
    await call('PUT', `/${ACCOUNT}`, reply());
    // the same database, a server that no longer answers (the session options are bound per app)
    const fresh = createTestDeps();
    Object.assign(fresh, { ...deps, sieve: { port: 1, timeoutMs: 2000 } });
    const app2 = createTestApp(fresh, { routes: [registerAutoreplyRoutes] }).app;
    const res = await app2.request(`/api/autoreply/${ACCOUNT}`, {
      method: 'PUT',
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify(reply({ subject: 'Changed' })),
    });
    expect(res.status).toBe(502);
    expect((await jsonOf(await call('GET', `/${ACCOUNT}`))).subject).toBe('Away until January 4');

    // turning it off still works here, with the server marked as pending and the reason
    const off = await app2.request(`/api/autoreply/${ACCOUNT}`, {
      method: 'PUT',
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify(reply({ enabled: false })),
    });
    expect(off.status).toBe(200);
    expect(await jsonOf(off)).toMatchObject({
      enabled: false,
      engine: 'sieve',
      sievePending: true,
      engineReason: 'unavailable',
    });
  });
});

describe('the Sieve upkeep', () => {
  const upkeep = () =>
    maintainSieve(
      {
        db: pg.db,
        sieve: appSieve(deps),
        log: deps.log,
        trashFolder: async () => null,
        account: (u, a) => deps.mailAccounts.store.find(u, a),
      },
      60_000,
    );

  it('writes a pending turn-off once the server answers again', async () => {
    const s = await boot();
    await call('PUT', `/${ACCOUNT}`, reply());
    await pg.pool.query(`UPDATE mail_autoreply_settings SET enabled = false, sieve_pending = true`);
    await upkeep();
    expect(s.scripts.get('plimail')).toMatch(/^if allof \(false,/m);
    expect(await jsonOf(await call('GET', `/${ACCOUNT}`))).toMatchObject({ sievePending: false });
  });

  it('never tries a refused password again, only a new one', async () => {
    const s = await boot({ pass: 'other' });
    const saved = await jsonOf(await call('PUT', `/${ACCOUNT}`, reply()));
    expect(saved).toMatchObject({ engine: 'plimail', engineReason: 'auth_failed' });
    const logins = s.logins.length;
    await pg.pool.query('UPDATE mail_autoreply_settings SET sieve_retry_at = NULL');
    await upkeep();
    expect(s.logins.length).toBe(logins);

    // the user stores the right password: tried at once
    const row = deps.mailAccounts.store.accounts.get(ACCOUNT);
    if (row) row.auth_pass = encrypt('other', TEST_ENCRYPTION_KEY) as string;
    await upkeep();
    expect(s.logins.length).toBe(logins + 1);
    expect(await jsonOf(await call('GET', `/${ACCOUNT}`))).toMatchObject({ engine: 'sieve' });
  });

  it('moves an auto reply to Sieve when the server came back, and backs off while it is down', async () => {
    await boot({}, false);
    await call('PUT', `/${ACCOUNT}`, reply());
    await upkeep();
    const row = await pg.pool.query('SELECT engine, sieve_retry_at FROM mail_autoreply_settings');
    expect(row.rows[0]).toMatchObject({ engine: 'plimail' });
    expect(row.rows[0].sieve_retry_at).not.toBeNull();

    await pg.pool.query('UPDATE mail_autoreply_settings SET sieve_retry_at = NULL');
    await sieve?.close();
    const s = await boot();
    await upkeep();
    expect(await jsonOf(await call('GET', `/${ACCOUNT}`))).toMatchObject({
      engine: 'sieve',
      engineReason: null,
    });
    expect(s.scripts.get('plimail')).toContain('vacation :days 5');
  });
});

describe('the server filters route', () => {
  it('keeps the reply settings in step when it writes the vacation', async () => {
    await boot();
    const app2 = createTestApp(deps, { routes: [registerAutoreplyRoutes, registerSieveRoutes] }).app;
    const res = await app2.request(`/api/sieve/${ACCOUNT}/vacation`, {
      method: 'PUT',
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({
        vacation: {
          enabled: true,
          subject: 'Via filters',
          body: 'Out.',
          start: null,
          end: null,
          days: 3,
          addresses: [],
        },
      }),
    });
    expect(res.status).toBe(200);
    expect(await jsonOf(await call('GET', `/${ACCOUNT}`))).toMatchObject({
      enabled: true,
      engine: 'sieve',
      subject: 'Via filters',
      intervalDays: 3,
    });
  });
});
