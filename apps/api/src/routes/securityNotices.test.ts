// What a user is told when the ways into their account change, and what still acts for them once they took it back
// (specs/api/auth.md#security-notices, #authstillacting), over the real routes and schema.
import { createHash, randomUUID } from 'node:crypto';
import { createLogger, encrypt } from '@plimail/core';
import { sql } from 'kysely';
import { generate } from 'otplib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestAuthServices,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

const PASSWORD = 'the-real-password-1';
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let clock = 0;
let hash = '';
beforeAll(async () => {
  t = await createTestDb();
  hash = await hashPassword(PASSWORD, 4);
});
afterAll(() => t.close());
beforeEach(async () => {
  await sql`TRUNCATE users, auth_events, sessions, instance_keys CASCADE`.execute(t.db);
  clock = Date.now();
  deps = createTestDeps({ encryptionKey: TEST_ENCRYPTION_KEY }, t.db);
  Object.assign(deps, {
    sessions: new PgSessionStore(t.db),
    users: new PgUserDirectory(t.db, createLogger({ logLevel: 'silent' })),
    auth: createTestAuthServices(() => clock),
  });
  ({ app } = createTestApp(deps));
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function user(over: { admin?: boolean; totp?: boolean } = {}) {
  const id = randomUUID();
  const name = `u-${id.slice(0, 8)}`;
  await q(
    `INSERT INTO users (id, username, password_hash, recovery_email, is_admin, totp_enabled, totp_secret)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      name,
      hash,
      `${name}@recovery.example`,
      over.admin === true,
      over.totp === true,
      over.totp ? encrypt(SECRET, TEST_ENCRYPTION_KEY) : null,
    ],
  );
  const cookie = await loginCookie(deps, {
    userId: id,
    username: name,
    isAdmin: over.admin === true,
    sessionEpoch: 0,
    reauthAt: clock,
  });
  const call = async (method: string, path: string, body: unknown = {}) => {
    const res = await app.request(path, {
      method,
      headers: { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json', Cookie: cookie },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: read loosely
    const answer = { status: res.status, body: (await res.json()) as any };
    await backgroundIdle();
    return answer;
  };
  return { id, name, call };
}

const told = async (id: string) =>
  (
    await q("SELECT ref FROM user_notifications WHERE user_id = $1 AND kind = 'security' ORDER BY ref", [id])
  ).map((r) => r.ref);
const events = async (id: string) =>
  (await q('SELECT event_type FROM auth_events WHERE user_id = $1 ORDER BY id', [id])).map(
    (r) => r.event_type,
  );
const mails = (name: string) =>
  deps.auth.mailer.sent.filter((m) => m.to === `${name}@recovery.example`).map((m) => m.subject);
const trust = (id: string) =>
  q('INSERT INTO trusted_devices (user_id, token_hash) VALUES ($1, $2)', [id, randomUUID()]);
const trusted = async (id: string) =>
  (await q('SELECT 1 FROM trusted_devices WHERE user_id = $1', [id])).length;

const forward = (to: string, over = {}) => ({
  name: 'Copy',
  accountId: null,
  conditionLogic: 'AND',
  conditions: [{ field: 'subject', operator: 'contains', value: 'a' }],
  actions: [{ type: 'forward', value: to }],
  enabled: true,
  stopProcessing: false,
  ...over,
});

describe('security notices', () => {
  it('tells a password change in the app and by mail', async () => {
    const ann = await user();
    const r = await ann.call('POST', '/api/auth/password', {
      currentPassword: PASSWORD,
      newPassword: 'another-password-2',
    });
    expect(r.status).toBe(200);
    // Nothing acts for them: no second line.
    expect(await told(ann.id)).toEqual(['password_changed']);
    expect(mails(ann.name)).toEqual(['A security change on your Plimail account']);
  });

  it('tells two-factor turned on during a sign-in, on the web and in an app', async () => {
    await q(`INSERT INTO system_settings (key, value) VALUES ('mfa_enforcement', 'required')
             ON CONFLICT (key) DO UPDATE SET value = 'required'`);
    // No recovery address, so the sign-in asks for an authenticator and not for an emailed code.
    const [web, phone] = [await user(), await user()];
    await q('UPDATE users SET recovery_email = NULL');
    let cookie = '';
    const post = async (path: string, body: object, method = 'POST') => {
      const res = await app.request(path, {
        method,
        headers: { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json', Cookie: cookie },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
      });
      const set = res.headers.getSetCookie().find((c) => c.startsWith('connect.sid='));
      if (set) cookie = set.split(';')[0] as string;
      // biome-ignore lint/suspicious/noExplicitAny: read loosely
      return (await res.json()) as any;
    };
    await post('/api/auth/login', { username: web.name, password: PASSWORD });
    const setup = await post('/api/auth/2fa/enrollment/setup', {}, 'GET');
    const done = await post('/api/auth/2fa/enrollment/enable', {
      code: await generate({ secret: setup.secret }),
    });
    expect(done.recoveryCodes).toHaveLength(10);
    cookie = '';
    const first = await post('/api/auth/device-login', {
      username: phone.name,
      password: PASSWORD,
      deviceName: 'Pixel',
      platform: 'android',
    });
    const { enrollmentToken } = first;
    const { secret } = await post('/api/auth/device-login/enrollment/setup', { enrollmentToken });
    const enrolled = await post('/api/auth/device-login/enrollment/enable', {
      enrollmentToken,
      code: await generate({ secret }),
    });
    expect(enrolled.recoveryCodes, JSON.stringify(enrolled)).toHaveLength(10);
    await backgroundIdle();
    expect(await told(web.id)).toEqual(['totp_enabled']);
    expect(await told(phone.id)).toEqual(['totp_enabled']);
    await q("UPDATE system_settings SET value = 'off' WHERE key = 'mfa_enforcement'");
  });

  it('tells two-factor turned on and off, and forgets the trusted browsers both times', async () => {
    const ann = await user();
    await trust(ann.id);
    const setup = await ann.call('GET', '/api/totp/setup');
    const on = await ann.call('POST', '/api/totp/enable', {
      code: await generate({ secret: setup.body.secret }),
      password: PASSWORD,
    });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(await trusted(ann.id)).toBe(0);
    expect(await told(ann.id)).toEqual(['totp_enabled']);

    const bob = await user({ totp: true });
    await trust(bob.id);
    const off = await bob.call('POST', '/api/totp/disable', {
      password: PASSWORD,
      code: await generate({ secret: SECRET }),
    });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(await trusted(bob.id)).toBe(0);
    expect(await told(bob.id)).toEqual(['totp_disabled']);
    expect(mails(bob.name)).toHaveLength(1);
  });
});

describe('what still acts for the user', () => {
  async function planted() {
    const ann = await user();
    expect((await ann.call('POST', '/api/rules', forward('eve@else.example'))).status).toBe(201);
    await ann.call('POST', '/api/rules', forward('off@else.example', { enabled: false }));
    const [acc] = await q(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', 'ann@example.org') RETURNING id",
      [ann.id],
    );
    await q(
      "INSERT INTO account_aliases (account_id, name, email, reply_to) VALUES ($1, 'x', 'sales@example.org', 'eve@else.example'), ($1, 'y', 'same@example.org', 'Same@example.org')",
      [acc.id],
    );
    const [dav] = await q(
      "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://d.example/', 'u', 'p') RETURNING id",
      [ann.id],
    );
    const [cal] = await q(
      "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://d.example/c/', 'Work') RETURNING id",
      [dav.id, ann.id],
    );
    expect((await ann.call('PUT', `/api/calendar/calendars/${cal.id}/public-link`)).status).toBe(200);
    await ann.call('PUT', `/api/calendar/calendars/${cal.id}/public-link`);
    await q(
      "INSERT INTO user_ai_settings (user_id, enabled, provider, base_url) VALUES ($1, true, 'openai', 'https://ai.else.example')",
      [ann.id],
    );
    return ann;
  }

  it('is listed, the user’s own only, and what was added is in the security log once', async () => {
    const ann = await planted();
    const bob = await user();
    expect((await ann.call('GET', '/api/auth/still-acting')).body).toEqual({
      items: [
        { kind: 'assistant', name: 'openai', target: 'https://ai.else.example' },
        { kind: 'forward', name: 'Copy', target: 'eve@else.example' },
        { kind: 'public_link', name: 'Work', target: null },
        { kind: 'reply_to', name: 'sales@example.org', target: 'eve@else.example' },
      ],
    });
    expect((await bob.call('GET', '/api/auth/still-acting')).body).toEqual({ items: [] });
    expect(await events(ann.id)).toEqual([
      'rule_forward_added',
      'rule_forward_added',
      'calendar_link_created',
    ]);
  });

  it('logs a changed rule only when it forwards to a new address', async () => {
    const ann = await user();
    const { id } = (await ann.call('POST', '/api/rules', forward('me@else.example'))).body;
    await ann.call('PUT', `/api/rules/${id}`, forward('me@else.example', { name: 'Renamed' }));
    expect(await events(ann.id)).toEqual(['rule_forward_added']);
    expect((await ann.call('PUT', `/api/rules/${id}`, forward('eve@else.example'))).status).toBe(200);
    expect(await events(ann.id)).toEqual(['rule_forward_added', 'rule_forward_added']);
  });

  it.each(['the user', 'a reset', 'an administrator'])(
    'is pointed to after %s took the account back',
    async (who) => {
      const ann = await planted();
      if (who === 'the user') {
        await ann.call('POST', '/api/auth/password', {
          currentPassword: PASSWORD,
          newPassword: 'another-password-2',
        });
      } else if (who === 'a reset') {
        await q(
          "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + interval '1 hour')",
          [ann.id, createHash('sha256').update('tok').digest('hex')],
        );
        const r = await ann.call('POST', '/api/auth/reset-password', {
          token: 'tok',
          password: 'another-password-2',
        });
        expect(r.status).toBe(200);
      } else {
        const root = await user({ admin: true });
        await root.call('POST', '/api/admin/backup/confirm', { password: PASSWORD });
        expect((await root.call('POST', `/api/admin/users/${ann.id}/sessions/revoke`)).status).toBe(200);
      }
      expect(await told(ann.id)).toContain('still_acting');
    },
  );
});
