// Admin settings, invites and system email on a database with no rows (emptyDb): guards, refusals and
// answers that need nothing stored. The stored flows are in test/auth.db.test.ts (lab Postgres).
import { adminRoutes } from '@plimail/contract';
import type { DB } from '@plimail/core';
import { SmtpDisabledError } from '@plimail/smtp';
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult,
} from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import { registerAccountRoutes } from './accounts.ts';
import { registerAdminBackupRoutes } from './adminBackup.ts';
import { BACKUP_MAIL_REFUSED, inviteEmailError, registerAdminSettingsRoutes } from './adminSettings.ts';
import { registerAdminUserRoutes } from './adminUsers.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const ADMIN = '0f8fad5b-d9cb-469f-a165-70867728950e';
const USER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

async function build(config = {}) {
  const deps = createTestDeps(config);
  deps.users.add(ADMIN, true);
  deps.users.add(USER, false);
  const { app } = createTestApp(deps);
  const admin = await loginCookie(deps, {
    userId: ADMIN,
    username: 'root',
    isAdmin: true,
    backupConfirmation: { userId: ADMIN, until: Date.now() + 60_000 },
  });
  const user = await loginCookie(deps, { userId: USER, username: 'bob' });
  const call = (method: string, path: string, body?: unknown, cookie = admin, headers = {}) =>
    app.request(path, {
      method,
      headers: { ...XRW, cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { app, deps, call, user };
}

describe('adminRoutes', () => {
  it('serves every route of the contract, behind the admin guard', async () => {
    const deps = createTestDeps();
    deps.users.add(USER, false);
    const { app } = createTestApp(deps, {
      routes: [
        registerAdminUserRoutes,
        registerAdminSettingsRoutes,
        registerAdminBackupRoutes,
        registerAccountRoutes,
      ],
    });
    const cookie = await loginCookie(deps, { userId: USER });
    for (const route of adminRoutes) {
      const path = route.path.replace(/:\w+/g, ADMIN);
      const res = await app.request(path, {
        method: route.method,
        headers: { ...XRW, cookie },
        body: route.method === 'GET' ? undefined : '{}',
      });
      expect(res.status, route.id).toBe(403);
    }
  });
});

describe('admin guard', () => {
  it('refuses a non-admin on every new route', async () => {
    const { call, user } = await build();
    for (const [method, path] of [
      ['GET', '/api/admin/settings'],
      ['PATCH', '/api/admin/settings'],
      ['GET', '/api/admin/invites'],
      ['POST', '/api/admin/invites'],
      ['GET', '/api/admin/system-email'],
      ['POST', '/api/admin/system-email/test'],
      ['GET', '/api/admin/oidc'],
      ['GET', '/api/admin/backup/check'],
    ] as const) {
      const res = await call(method, path, method === 'GET' ? undefined : {}, user);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await jsonOf(res)).toEqual({ error: 'Admin access required' });
    }
  });
});

describe('admin.updateSettings', () => {
  it('saves nothing and answers ok for an empty patch', async () => {
    const { call } = await build();
    expect(await jsonOf(await call('PATCH', '/api/admin/settings', {}))).toEqual({ ok: true });
  });

  it('never turns password sign-in off: V1 has no SSO provider', async () => {
    const { call } = await build();
    const res = await call('PATCH', '/api/admin/settings', { internal_auth_disabled: true });
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toEqual({
      error: 'Cannot disable password login: no enabled SSO providers are configured.',
    });
  });

  it.each([
    [{ auth_max_attempts: 0 }, 'auth_max_attempts must be between 1 and 100'],
    [{ auth_max_attempts: 'many' }, 'auth_max_attempts must be between 1 and 100'],
    [{ auth_window_minutes: 1441 }, 'auth_window_minutes must be between 1 and 1440'],
    [{ mfa_enforcement: 'sometimes' }, 'mfa_enforcement must be "off" or "required"'],
    [{ mfa_device_trust: '1y' }, 'mfa_device_trust must be "never", "7d", "30d", or "permanent"'],
    [{ custom_css: 42 }, 'custom_css must be a string'],
    [{ custom_css: 'a'.repeat(50_001) }, 'custom_css must not exceed 50,000 characters'],
    [{ backup_include_mail: true }, BACKUP_MAIL_REFUSED],
  ])('refuses %j', async (body, error) => {
    const { call } = await build();
    const res = await call('PATCH', '/api/admin/settings', body);
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toEqual({ error });
  });

  it('accepts backup_include_mail false without storing it: backups never hold mail', async () => {
    const { call } = await build();
    const res = await call('PATCH', '/api/admin/settings', { backup_include_mail: false });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ok: true });
  });

  it('drops the cached connection policy, so allowing private hosts applies at once', async () => {
    const { call, deps } = await build();
    let loads = 0;
    const policy = deps.mailAccounts.policy as unknown as { load: () => Promise<unknown> };
    const original = policy.load;
    policy.load = async () => {
      loads++;
      return original();
    };
    await deps.mailAccounts.policy.get();
    await call('PATCH', '/api/admin/settings', { allow_private_hosts: true });
    await deps.mailAccounts.policy.get();
    expect(loads).toBe(2);
  });
});

describe('admin.createInvite', () => {
  it('asks for a valid address', async () => {
    const { call } = await build();
    for (const email of [undefined, '', 'nope', 'a@b']) {
      const res = await call('POST', '/api/admin/invites', { email });
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toEqual({ error: 'Valid email address required' });
    }
  });

  it('refuses without APP_URL, before storing anything', async () => {
    const { call } = await build({ appUrl: null });
    const res = await call('POST', '/api/admin/invites', { email: 'new@example.com' });
    expect(res.status).toBe(500);
    expect(await jsonOf(res)).toEqual({
      error: 'APP_URL is not configured, set it in .env before sending invites.',
    });
  });

  it('mails the link through the system email, falling back to the admin account', async () => {
    const { call, deps } = await build({ appUrl: 'https://mail.example.com/' });
    const body = await jsonOf(await call('POST', '/api/admin/invites', { email: ' New@Example.com ' }));
    expect(body).toMatchObject({ ok: true, emailSent: true, emailError: null });
    expect(body.inviteUrl).toMatch(/^https:\/\/mail\.example\.com\/register\?invite=[0-9a-f]{64}$/);
    const mail = deps.auth.mailer.sent[0];
    expect(mail).toMatchObject({ to: 'New@Example.com', opts: { fallbackUserId: ADMIN } });
    expect(mail?.text).toContain(body.inviteUrl);
  });

  it("writes the invitation in the administrator's language", async () => {
    const { call, deps } = await build({ appUrl: 'https://mail.example.com' });
    const invite = { email: 'new@example.com', expiresInDays: 3 };
    await call('POST', '/api/admin/invites', invite, undefined, { 'accept-language': 'fr' });
    const mail = deps.auth.mailer.sent[0];
    expect(mail?.subject).toBe('Votre invitation à rejoindre Plimail');
    expect(mail?.text).toContain('valable 3 jours');
  });

  it('still answers ok when there is no way to send, or the send fails', async () => {
    const { call, deps } = await build();
    deps.auth.mailer.fail = true;
    expect(await jsonOf(await call('POST', '/api/admin/invites', { email: 'a@b.co' }))).toMatchObject({
      emailSent: false,
      emailError: null,
    });
    deps.auth.mailer.fail = '535 5.7.8 Authentication failed';
    expect(await jsonOf(await call('POST', '/api/admin/invites', { email: 'a@b.co' }))).toMatchObject({
      emailSent: false,
      emailError: 'Mail server error. Check your SMTP account settings.',
    });
  });

  it('maps send errors to the two messages the admin page shows', () => {
    expect(inviteEmailError('connect ECONNREFUSED 127.0.0.1:25')).toBe(
      'Mail server error. Check your SMTP account settings.',
    );
    expect(inviteEmailError('Message too big')).toBe('Failed to send invite email.');
  });
});

describe('admin.createInvite: how long the link works', () => {
  it('for the days asked, seven when none or an unknown number is', async () => {
    const t = await createTestDb();
    try {
      const deps = createTestDeps({ appUrl: 'https://mail.example.com' });
      deps.db = t.db;
      const { rows } = await t.pool.query(
        "INSERT INTO users (username, password_hash, is_admin) VALUES ('root', 'x', true) RETURNING id",
      );
      deps.users.add(rows[0].id, true);
      const { app } = createTestApp(deps);
      const cookie = await loginCookie(deps, { userId: rows[0].id, username: 'root', isAdmin: true });
      const daysFor = async (expiresInDays?: number) => {
        await t.pool.query('DELETE FROM invites');
        const res = await app.request('/api/admin/invites', {
          method: 'POST',
          headers: { ...XRW, cookie },
          body: JSON.stringify({ email: 'nina@example.org', expiresInDays }),
        });
        expect(res.status).toBe(200);
        const made = await t.pool.query('SELECT expires_at FROM invites');
        return Math.round((made.rows[0].expires_at.getTime() - deps.auth.now()) / 86_400_000);
      };
      expect([await daysFor(), await daysFor(1), await daysFor(30), await daysFor(12)]).toEqual([
        7, 1, 30, 7,
      ]);
    } finally {
      await t.close();
    }
  });
});

describe('admin.deleteInvite', () => {
  it('checks the id, and answers ok whether or not the invite exists', async () => {
    const { call } = await build();
    expect((await call('DELETE', '/api/admin/invites/42')).status).toBe(400);
    const res = await call('DELETE', `/api/admin/invites/${USER}`);
    expect(await jsonOf(res)).toEqual({ ok: true });
  });
});

describe('system email', () => {
  it('has no configuration on a fresh server', async () => {
    const { call, deps } = await build();
    expect(await jsonOf(await call('GET', '/api/admin/system-email'))).toEqual({ config: null });
    const test = await call('POST', '/api/admin/system-email/test');
    expect(test.status).toBe(400);
    expect(await jsonOf(test)).toEqual({ error: 'No system email configured' });
    expect(deps.auth.mailer.verified).toBe(0);
  });

  it('asks for host and username, and applies the host check', async () => {
    const { call } = await build();
    const missing = await call('POST', '/api/admin/system-email', { host: 'smtp.example.com' });
    expect(await jsonOf(missing)).toEqual({ error: 'SMTP host and username are required' });
    const local = await call('POST', '/api/admin/system-email', { host: 'localhost', user: 'x' });
    expect(local.status).toBe(400);
    expect(await jsonOf(local)).toEqual({ error: 'Host cannot be a local address' });
  });

  it('tells the admin page what the last try with it said, and forgets it when the configuration is replaced', async () => {
    const t = await createTestDb();
    try {
      const deps = createTestDeps();
      deps.db = t.db;
      const { rows } = await t.pool.query(
        "INSERT INTO users (username, password_hash, is_admin) VALUES ('root', 'x', true) RETURNING id",
      );
      deps.users.add(rows[0].id, true);
      const { app } = createTestApp(deps);
      const cookie = await loginCookie(deps, {
        userId: rows[0].id,
        username: 'root',
        isAdmin: true,
        backupConfirmation: { userId: rows[0].id, until: Date.now() + 60_000 },
      });
      const call = (method: string, body?: unknown) =>
        app.request('/api/admin/system-email', {
          method,
          headers: { ...XRW, cookie },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const config = { host: 'smtp.example.com', user: 'robot', pass: 'pw' };
      expect((await call('POST', config)).status).toBe(200);
      expect(await jsonOf(await call('GET'))).toMatchObject({ lastFailure: null });
      let failure: { at: string; message: string } | null = {
        at: '2026-12-24T13:00:00.000Z',
        message: 'Error upgrading connection with STARTTLS: 502 5.5.1 not implemented',
      };
      deps.auth.mailer.lastFailure = () => failure;
      deps.auth.mailer.clearFailure = () => {
        failure = null;
      };
      expect(await jsonOf(await call('GET'))).toMatchObject({ lastFailure: failure });
      expect((await call('POST', { ...config, pass: 'pw2' })).status).toBe(200);
      expect(failure).toBeNull();
      expect(await jsonOf(await call('GET'))).toMatchObject({ lastFailure: null });
    } finally {
      await t.close();
    }
  });

  it('deletes the configuration', async () => {
    const { call } = await build();
    expect(await jsonOf(await call('DELETE', '/api/admin/system-email'))).toEqual({ ok: true });
  });
});

describe('V1.1-empty admin routes', () => {
  it('lists no SSO provider and refuses to create one', async () => {
    const { call } = await build();
    expect(await jsonOf(await call('GET', '/api/admin/oidc'))).toEqual({ providers: [] });
    const create = await call('POST', '/api/admin/oidc', { name: 'x' });
    expect(create.status).toBe(400);
    expect(await jsonOf(create)).toEqual({ error: 'Single sign-on is not available on this server.' });
    expect((await call('PATCH', `/api/admin/oidc/${USER}`, {})).status).toBe(404);
    expect((await call('DELETE', '/api/admin/oidc/nope')).status).toBe(400);
  });
});

describe('SMTP_DISABLED', () => {
  afterEach(() => vi.unstubAllEnvs());
  const OFF = 'Sending mail is turned off on this server (SMTP_DISABLED).';

  it('the system email test opens no connection', async () => {
    const { call, deps } = await build();
    vi.stubEnv('SMTP_DISABLED', '1');
    const res = await call('POST', '/api/admin/system-email/test');
    expect(res.status).toBe(503);
    expect(await jsonOf(res)).toEqual({ error: OFF, code: 'smtp_disabled' });
    expect(deps.auth.mailer.verified).toBe(0);
  });

  it('an invite is still created, and says why no mail went out', async () => {
    const { call, deps } = await build({ appUrl: 'https://mail.example.com/' });
    deps.auth.mailer.send = async () => {
      throw new SmtpDisabledError();
    };
    const body = await jsonOf(await call('POST', '/api/admin/invites', { email: 'a@b.co' }));
    expect(body).toMatchObject({ ok: true, emailSent: false, emailError: OFF });
    expect(body.inviteUrl).toMatch(/register\?invite=/);
  });
});

/** A database with no rows whose `count(*)` answers 0: the paged lists run to their end. */
function countingDb(): Kysely<DB> {
  return new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: (): Driver => ({
        init: async () => {},
        acquireConnection: async (): Promise<DatabaseConnection> => ({
          executeQuery: async <R>(q: CompiledQuery): Promise<QueryResult<R>> => ({
            rows: (/count\(\*\)/i.test(q.sql) ? [{ n: '0' }] : []) as R[],
          }),
          streamQuery: async function* () {},
        }),
        beginTransaction: async () => {},
        commitTransaction: async () => {},
        rollbackTransaction: async () => {},
        releaseConnection: async () => {},
        destroy: async () => {},
      }),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

describe('paging of the admin lists', () => {
  it('reads a repeated limit or offset as the old backend did (parseInt of its text), not as a 400', async () => {
    const deps = createTestDeps({}, countingDb());
    deps.users.add(ADMIN, true);
    const { app } = createTestApp(deps);
    const cookie = await loginCookie(deps, { userId: ADMIN, username: 'root', isAdmin: true });
    for (const path of ['/api/admin/users', '/api/admin/invites', '/api/admin/auth-events']) {
      const res = await app.request(`${path}?limit=1&limit=2&offset=0&offset=5`, { headers: { cookie } });
      expect(res.status, path).toBe(200);
      expect(await jsonOf(res), path).toMatchObject({ total: 0 });
    }
  });
});
