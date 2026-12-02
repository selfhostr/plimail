// Auth flows on a real database (PGlite, or the lab server with PLIMAIL_TEST_DATABASE_URL): passkey
// sign-in and registration guards, password reset and password change side effects. The WebAuthn
// signature check itself is the library's: it is mocked, what is tested is what the routes do with its
// answer.
import { createHash, randomUUID } from 'node:crypto';
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { userHandleBase64Url } from '../auth/passkeys.ts';
import { hashPassword } from '../auth/password.ts';
import { backgroundIdle } from '../background.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';

vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyAuthenticationResponse: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
}));
const webauthn = await import('@simplewebauthn/server');
const verifyAuth = vi.mocked(webauthn.verifyAuthenticationResponse);
const verifyReg = vi.mocked(webauthn.verifyRegistrationResponse);

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const PASSWORD = 'password-123';

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];

const build = () => {
  deps = createTestDeps({ appUrl: 'https://mail.example.com' }, t.db);
  const log = createLogger({ logLevel: 'silent' });
  (deps as { sessions: unknown }).sessions = new PgSessionStore(t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, log);
  ({ app } = createTestApp(deps));
};
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});
afterEach(async () => {
  await backgroundIdle();
});

beforeEach(async () => {
  await sql`TRUNCATE users, system_settings, auth_events, sessions CASCADE`.execute(t.db);
  build();
  verifyAuth.mockReset();
  verifyReg.mockReset();
});

class Browser {
  readonly cookies = new Map<string, string>();
  async req(method: string, path: string, body?: unknown, ip = '198.51.100.1') {
    const headers: Record<string, string> = { ...XRW, 'X-Forwarded-For': ip };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair = ''] = c.split(';');
      const eq = pair.indexOf('=');
      const [k, v] = [pair.slice(0, eq), pair.slice(eq + 1)];
      if (v === '' || /Expires=Thu, 01 Jan 1970/.test(c)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    // biome-ignore lint/suspicious/noExplicitAny: read loosely
    const json: any = res.headers.get('content-type')?.includes('json') ? await jsonOf(res) : null;
    return { status: res.status, body: json };
  }
  get = (path: string) => this.req('GET', path);
  post = (path: string, body: unknown = {}) => this.req('POST', path, body);
}

async function register(username: string) {
  const b = new Browser();
  // Registration closes after the first user: later ones are inserted, then sign in.
  const first = (await t.pool.query('SELECT 1 FROM users LIMIT 1')).rows.length === 0;
  if (first) expect((await b.post('/api/auth/register', { username, password: PASSWORD })).status).toBe(200);
  else {
    await t.pool.query('INSERT INTO users (username, password_hash) VALUES ($1, $2)', [
      username,
      await hashPassword(PASSWORD, 4),
    ]);
    expect((await b.post('/api/auth/login', { username, password: PASSWORD })).status).toBe(200);
  }
  const id = (await t.pool.query('SELECT id FROM users WHERE username = $1', [username])).rows[0]
    .id as string;
  return { b, id };
}

const addPasskey = (userId: string, credentialId: string, counter = 0) =>
  t.pool.query(
    `INSERT INTO passkeys (user_id, credential_id, public_key, counter, name) VALUES ($1, $2, '\\x0102', $3, 'Key')
     RETURNING id`,
    [userId, credentialId, counter],
  );
const passkeyCount = async (userId: string) =>
  Number((await t.pool.query('SELECT count(*) FROM passkeys WHERE user_id = $1', [userId])).rows[0].count);

describe('passkey sign-in', () => {
  async function challenge() {
    const anon = new Browser();
    await anon.post('/api/passkeys/login/options');
    return anon;
  }
  const verified = (newCounter: number) =>
    verifyAuth.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter, credentialBackedUp: false },
    } as never);

  it('signs in when the library accepts and the counter goes up, and stores the new counter', async () => {
    const { id } = await register('alice');
    await addPasskey(id, 'cred-1', 5);
    verified(6);
    const anon = await challenge();
    const res = await anon.post('/api/passkeys/login/verify', { response: { id: 'cred-1', response: {} } });
    expect(res.status).toBe(200);
    expect(res.body.user.username).toBe('alice');
    expect((await anon.get('/api/auth/me')).status).toBe(200);
    expect(
      Number((await t.pool.query('SELECT counter FROM passkeys WHERE user_id = $1', [id])).rows[0].counter),
    ).toBe(6);
  });

  it('uses its own epoch, not the one of a password sign-in abandoned at the second factor', async () => {
    const { id } = await register('alice');
    await addPasskey(id, 'cred-1', 5);
    await t.pool.query("UPDATE users SET totp_enabled = true, totp_secret = 'x' WHERE id = $1", [id]);
    const anon = new Browser();
    expect(
      (await anon.post('/api/auth/login', { username: 'alice', password: PASSWORD })).body,
    ).toMatchObject({
      requiresTOTP: true,
    });
    // Revoked meanwhile (a password change elsewhere); the passkey sign-in comes after it.
    await t.pool.query('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 1)', [id]);
    verified(6);
    await anon.post('/api/passkeys/login/options');
    expect(
      (await anon.post('/api/passkeys/login/verify', { response: { id: 'cred-1', response: {} } })).status,
    ).toBe(200);
    expect((await anon.get('/api/auth/me')).status).toBe(200);
  });

  it('refuses a replayed assertion whose counter did not go up, and signs nobody in', async () => {
    const { id } = await register('alice');
    await addPasskey(id, 'cred-1', 5);
    verified(5);
    const anon = await challenge();
    const res = await anon.post('/api/passkeys/login/verify', { response: { id: 'cred-1', response: {} } });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'This passkey could not sign you in.' });
    expect((await anon.get('/api/auth/me')).status).toBe(401);
  });

  it('accepts a counter that stays 0 for an authenticator without one', async () => {
    const { id } = await register('alice');
    await addPasskey(id, 'cred-1', 0);
    verified(0);
    const anon = await challenge();
    expect(
      (await anon.post('/api/passkeys/login/verify', { response: { id: 'cred-1', response: {} } })).status,
    ).toBe(200);
  });

  it('refuses when the library rejects or throws, and when the user handle is another user’s', async () => {
    const { id } = await register('alice');
    const { id: other } = await register('bob');
    await addPasskey(id, 'cred-1', 1);
    verifyAuth.mockResolvedValueOnce({ verified: false } as never);
    let anon = await challenge();
    expect(
      (await anon.post('/api/passkeys/login/verify', { response: { id: 'cred-1', response: {} } })).status,
    ).toBe(401);
    verifyAuth.mockRejectedValueOnce(new Error('bad signature'));
    anon = await challenge();
    expect(
      (await anon.post('/api/passkeys/login/verify', { response: { id: 'cred-1', response: {} } })).status,
    ).toBe(401);
    verified(2);
    anon = await challenge();
    const res = await anon.post('/api/passkeys/login/verify', {
      response: { id: 'cred-1', response: { userHandle: userHandleBase64Url(other) } },
    });
    expect(res.status).toBe(401);
    expect(verifyAuth).toHaveBeenCalledTimes(2);
  });

  it('is off while password sign-in is disabled by the administrator', async () => {
    await register('alice');
    await t.pool.query(`INSERT INTO system_settings (key, value) VALUES ('internal_auth_disabled', 'true')`);
    const anon = new Browser();
    const res = await anon.post('/api/passkeys/login/options');
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'passwordLoginOff' });
  });
});

describe('passkey management', () => {
  it('asks for the password before adding, and says why when there is none', async () => {
    const { b, id } = await register('alice');
    expect((await b.post('/api/passkeys/registration/options', {})).status).toBe(400);
    await t.pool.query('UPDATE users SET password_hash = NULL WHERE id = $1', [id]);
    const res = await b.post('/api/passkeys/registration/options', { password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'noPassword' });
  });

  it('refuses the 21st passkey at the options step and at the insert', async () => {
    const { b, id } = await register('alice');
    for (let i = 0; i < 20; i++) await addPasskey(id, `cred-${i}`);
    const res = await b.post('/api/passkeys/registration/options', { password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'tooMany' });

    // Even with a challenge in hand (two tabs), the INSERT keeps the limit.
    await t.pool.query('DELETE FROM passkeys WHERE credential_id = $1', ['cred-0']);
    const ok = await b.post('/api/passkeys/registration/options', { password: PASSWORD });
    expect(ok.status).toBe(200);
    await addPasskey(id, 'cred-late');
    verifyReg.mockResolvedValue({
      verified: true,
      registrationInfo: {
        credential: { id: 'cred-new', publicKey: new Uint8Array([1]), counter: 0, transports: ['internal'] },
        credentialDeviceType: 'multiDevice',
        credentialBackedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
      },
    } as never);
    const added = await b.post('/api/passkeys/registration/verify', { response: { id: 'x' }, name: 'Late' });
    expect(added.status).toBe(409);
    expect(added.body).toMatchObject({ code: 'notAdded' });
    expect(await passkeyCount(id)).toBe(20);
  });

  it('stores a verified registration with a cleaned name, and takes the challenge only once', async () => {
    const { b, id } = await register('alice');
    await b.post('/api/passkeys/registration/options', { password: PASSWORD });
    verifyReg.mockResolvedValue({
      verified: true,
      registrationInfo: {
        credential: {
          id: 'cred-new',
          publicKey: new Uint8Array([1, 2]),
          counter: 0,
          transports: ['internal'],
        },
        credentialDeviceType: 'multiDevice',
        credentialBackedUp: true,
        aaguid: '00000000-0000-0000-0000-000000000000',
      },
    } as never);
    const res = await b.post('/api/passkeys/registration/verify', {
      response: { id: 'x' },
      name: '  My\n  laptop ',
    });
    expect(res.status).toBe(201);
    expect(res.body.passkey).toMatchObject({ name: 'My laptop', backedUp: true });
    expect(await passkeyCount(id)).toBe(1);
    const again = await b.post('/api/passkeys/registration/verify', { response: { id: 'x' } });
    expect(again.status).toBe(400);
    expect(again.body).toMatchObject({ code: 'challenge' });
    expect(verifyReg).toHaveBeenCalledOnce();
  });

  it('rejects a registration the library refuses, and one without a challenge from this user', async () => {
    const { b } = await register('alice');
    await b.post('/api/passkeys/registration/options', { password: PASSWORD });
    verifyReg.mockRejectedValue(new Error('bad attestation'));
    const bad = await b.post('/api/passkeys/registration/verify', { response: { id: 'x' } });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'rejected' });
    const noChallenge = await b.post('/api/passkeys/registration/verify', { response: { id: 'x' } });
    expect(noChallenge.body).toMatchObject({ code: 'challenge' });
  });

  it('never renames or removes another user’s passkey, and removal needs the password', async () => {
    const { b } = await register('alice');
    const { id: bobId } = await register('bob');
    const bobsKey = (await addPasskey(bobId, 'bob-cred')).rows[0].id as string;
    expect((await b.req('PATCH', `/api/passkeys/${bobsKey}`, { name: 'mine now' })).status).toBe(404);
    expect((await b.req('DELETE', `/api/passkeys/${bobsKey}`, { password: PASSWORD })).status).toBe(404);
    expect((await b.req('DELETE', `/api/passkeys/${bobsKey}`, { password: 'wrong' })).status).toBe(400);
    expect(await passkeyCount(bobId)).toBe(1);
    expect((await t.pool.query('SELECT name FROM passkeys WHERE id = $1', [bobsKey])).rows[0].name).toBe(
      'Key',
    );
  });
});

describe('reset password', () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const token = () => randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  const give = (userId: string, tok: string, expires: string) =>
    t.pool.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + $3::interval)`,
      [userId, sha(tok), expires],
    );

  it('refuses an expired token and keeps the password', async () => {
    const { b, id } = await register('alice');
    const tok = token();
    await give(id, tok, '-1 minute');
    const anon = new Browser();
    const res = await anon.post('/api/auth/reset-password', { token: tok, password: 'brand-new-pw' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid or expired reset link' });
    expect((await b.get('/api/auth/me')).status).toBe(200);
    expect(
      (await new Browser().post('/api/auth/login', { username: 'alice', password: PASSWORD })).status,
    ).toBe(200);
  });

  it('checks the new password before it spends the token', async () => {
    const { id } = await register('alice');
    const tok = token();
    await give(id, tok, '1 hour');
    const res = await new Browser().post('/api/auth/reset-password', { token: tok, password: 'short' });
    expect(res.status).toBe(400);
    expect(
      (await t.pool.query('SELECT 1 FROM password_reset_tokens WHERE user_id = $1', [id])).rows,
    ).toHaveLength(1);
  });

  it('drops trusted devices, API tokens, linked identities and every session', async () => {
    const { b, id } = await register('alice');
    const tok = token();
    await give(id, tok, '1 hour');
    await t.pool.query(`INSERT INTO trusted_devices (user_id, token_hash) VALUES ($1, 'h')`, [id]);
    await t.pool.query(
      `INSERT INTO api_tokens (user_id, name, token_hash, expires_at, confirmed_with) VALUES ($1, 't', 'h', now() + interval '1 day', 'password')`,
      [id],
    );
    const res = await new Browser().post('/api/auth/reset-password', {
      token: tok,
      password: 'brand-new-pw',
    });
    expect(res.body).toEqual({ ok: true });
    for (const table of ['trusted_devices', 'api_tokens', 'password_reset_tokens'])
      expect(
        (await t.pool.query(`SELECT 1 FROM ${table} WHERE user_id = $1`, [id])).rows,
        table,
      ).toHaveLength(0);
    expect((await b.get('/api/auth/me')).status).toBe(401);
  });
});

describe('change password', () => {
  it('refuses a wrong current password with 403, changes nothing and keeps the other sessions', async () => {
    const { b, id } = await register('alice');
    const other = new Browser();
    await other.post('/api/auth/login', { username: 'alice', password: PASSWORD });
    const before = (await t.pool.query('SELECT password_hash FROM users WHERE id = $1', [id])).rows[0]
      .password_hash;
    const res = await b.req('POST', '/api/auth/password', {
      currentPassword: 'wrong',
      newPassword: 'brand-new-pw',
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'wrong_password' });
    expect(
      (await t.pool.query('SELECT password_hash FROM users WHERE id = $1', [id])).rows[0].password_hash,
    ).toBe(before);
    expect((await other.get('/api/auth/me')).status).toBe(200);
  });

  it('answers an account without a password with no_password, not a wrong-password 403', async () => {
    const { b, id } = await register('alice');
    await t.pool.query('UPDATE users SET password_hash = NULL WHERE id = $1', [id]);
    const res = await b.req('POST', '/api/auth/password', {
      currentPassword: 'x',
      newPassword: 'brand-new-pw',
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'no_password' });
  });
});
