import { generateKey, readKey } from 'openpgp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import { registerPgpRoutes } from './pgp.ts';

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'Plimail' };

async function build() {
  const deps = createTestDeps();
  deps.users.add('u1');
  deps.users.add('u2');
  const { app } = createTestApp(deps, { routes: [registerPgpRoutes] });
  return { app, deps, cookie: await loginCookie(deps, { userId: 'u1' }) };
}

describe('pgp.kdf', () => {
  it('needs a session', async () => {
    const { app } = await build();
    expect((await app.request('/api/pgp/kdf')).status).toBe(401);
  });

  it('gives a stable base64 salt per user, never cached', async () => {
    const { app, deps, cookie } = await build();
    const a = await app.request('/api/pgp/kdf', { headers: { cookie } });
    expect(a.headers.get('cache-control')).toBe('no-store');
    const { salt } = await jsonOf(a);
    expect(Buffer.from(salt, 'base64')).toHaveLength(16);
    expect((await jsonOf(await app.request('/api/pgp/kdf', { headers: { cookie } }))).salt).toBe(salt);
    const other = await loginCookie(deps, { userId: 'u2' });
    expect((await jsonOf(await app.request('/api/pgp/kdf', { headers: { cookie: other } }))).salt).not.toBe(
      salt,
    );
  });
});

describe('pgp.verifyPassword', () => {
  const post = (app: Awaited<ReturnType<typeof build>>['app'], cookie: string, body: unknown) =>
    app.request('/api/pgp/verify-password', {
      method: 'POST',
      headers: { ...H, cookie },
      body: JSON.stringify(body),
    });

  it('says whether the password is the current one', async () => {
    const { app, deps, cookie } = await build();
    deps.passwords.passwords.set('u1', 'correct horse');
    expect(await jsonOf(await post(app, cookie, { password: 'correct horse' }))).toEqual({
      ok: true,
      hasPassword: true,
    });
    expect(await jsonOf(await post(app, cookie, { password: 'wrong' }))).toEqual({
      ok: false,
      hasPassword: true,
    });
  });

  it('answers hasPassword false for a user without a local password', async () => {
    const { app, cookie } = await build();
    expect(await jsonOf(await post(app, cookie, { password: 'x' }))).toEqual({
      ok: false,
      hasPassword: false,
    });
  });

  it('refuses a missing or oversized password with 400', async () => {
    const { app, cookie } = await build();
    for (const body of [{}, { password: '' }, { password: 'x'.repeat(1025) }]) {
      const res = await post(app, cookie, body);
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toEqual({ error: 'password is required' });
    }
  });

  it('answers 429 with Retry-After when the login limiter refuses', async () => {
    const { app, deps, cookie } = await build();
    deps.passwords.limit = 42;
    const res = await post(app, cookie, { password: 'x' });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('42');
    expect(await jsonOf(res)).toEqual({ error: 'Too many attempts. Try again later.', code: 'rate_limited' });
  });
});

// ── Keys and keyring ──

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

async function userOf(name: string): Promise<string> {
  const { rows } = await t.pool.query(
    'INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id',
    [`${name}-${Math.random().toString(36).slice(2)}`, 'x'],
  );
  return rows[0].id as string;
}

async function world() {
  const deps = createTestDeps({}, t.db);
  const ann = await userOf('ann');
  const bob = await userOf('bob');
  deps.users.add(ann);
  deps.users.add(bob);
  const { app } = createTestApp(deps, { routes: [registerPgpRoutes] });
  const as = (cookie: string) => (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...H, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return {
    deps,
    ann,
    bob,
    asAnn: as(await loginCookie(deps, { userId: ann })),
    asBob: as(await loginCookie(deps, { userId: bob })),
  };
}

const pair = (email: string, passphrase?: string) =>
  generateKey({
    type: 'ecc',
    curve: 'curve25519Legacy',
    userIDs: [{ name: 'Ann', email }],
    ...(passphrase ? { passphrase } : {}),
    format: 'armored',
  });

describe('own keys', () => {
  it('needs a session', async () => {
    const { deps } = await world();
    const { app } = createTestApp(deps, { routes: [registerPgpRoutes] });
    expect((await app.request('/api/pgp/keys')).status).toBe(401);
  });

  it('stores a passphrase-protected key, derives the public half and lists it', async () => {
    const { asAnn } = await world();
    const k = await pair('ann@example.org', 'secret');
    const res = await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey });
    expect(res.status).toBe(201);
    const { key } = await jsonOf(res);
    expect(key).toMatchObject({
      emails: ['ann@example.org'],
      protection: 'passphrase',
      accountId: null,
      stale: false,
    });
    expect(key.armoredPublic).toContain('BEGIN PGP PUBLIC KEY BLOCK');
    expect(key.armoredPublic).not.toContain('PRIVATE');
    const list = await asAnn('GET', '/api/pgp/keys');
    expect(list.headers.get('cache-control')).toBe('no-store');
    expect((await jsonOf(list)).keys).toHaveLength(1);
  });

  it('marks a key the web app generated (`auto: true`) apart from an imported one, and lists it so', async () => {
    const { ann, asAnn } = await world();
    const generated = await pair('ann@example.org', 'secret');
    const imported = await pair('ann@example.net', 'secret');
    const a = await jsonOf(
      await asAnn('POST', '/api/pgp/keys', {
        armoredPrivate: generated.privateKey,
        protection: 'login',
        auto: true,
      }),
    );
    const b = await jsonOf(await asAnn('POST', '/api/pgp/keys', { armoredPrivate: imported.privateKey }));
    expect(a.key.auto).toBe(true);
    expect(b.key.auto).toBe(false);
    const { keys } = await jsonOf(await asAnn('GET', '/api/pgp/keys'));
    expect(keys.map((k: { emails: string[]; auto: boolean }) => [k.emails[0], k.auto])).toEqual([
      ['ann@example.org', true],
      ['ann@example.net', false],
    ]);
    // Stored where the old backend keeps it, so a rollback still knows the key for generated.
    const { rows } = await t.pool.query(
      'SELECT auto_email FROM pgp_keys WHERE user_id = $1 ORDER BY created_at',
      [ann],
    );
    expect(rows).toEqual([{ auto_email: 'ann@example.org' }, { auto_email: null }]);
  });

  it('refuses a generated key that is not for one address under the Plimail password', async () => {
    const { asAnn } = await world();
    const k = await pair('ann@example.org', 'secret');
    const res = await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey, auto: true });
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toMatchObject({ code: 'invalid_auto_key' });
    const two = await generateKey({
      type: 'ecc',
      curve: 'curve25519Legacy',
      userIDs: [{ email: 'ann@example.org' }, { email: 'ann@example.net' }],
      passphrase: 'p',
      format: 'armored',
    });
    const both = { armoredPrivate: two.privateKey, protection: 'login', auto: true };
    expect((await asAnn('POST', '/api/pgp/keys', both)).status).toBe(400);
  });

  it('never generates a key over a usable one for the address, but replaces a stale generated one', async () => {
    const { asAnn } = await world();
    const mine = await pair('ann@example.org', 'secret');
    const auto = (k: { privateKey: string }) =>
      asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey, protection: 'login', auto: true });
    const first = await jsonOf(await auto(mine));
    expect(first.key.auto).toBe(true);
    const second = await auto(await pair('ann@example.org', 'secret'));
    expect(second.status).toBe(409);
    expect(await jsonOf(second)).toMatchObject({ code: 'exists' });
    expect((await asAnn('PATCH', `/api/pgp/keys/${first.key.id}`, { stale: true })).status).toBe(200);
    const third = await auto(await pair('ann@example.org', 'secret'));
    expect(third.status).toBe(201);
    const { keys } = await jsonOf(await asAnn('GET', '/api/pgp/keys'));
    expect(keys.map((k: { auto: boolean; stale: boolean }) => [k.auto, k.stale])).toEqual([
      [false, true],
      [true, false],
    ]);
  });

  it('refuses a private key with no passphrase, and says why', async () => {
    const { asAnn } = await world();
    const k = await pair('ann@example.org');
    const res = await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey });
    expect(res.status).toBe(400);
    expect(await jsonOf(res)).toMatchObject({ code: 'unprotected_key' });
    expect((await jsonOf(await asAnn('GET', '/api/pgp/keys'))).keys).toEqual([]);
  });

  it('refuses a public key, garbage, a key without an address and a duplicate', async () => {
    const { asAnn } = await world();
    const k = await pair('ann@example.org', 'secret');
    for (const armoredPrivate of [k.publicKey, 'not a key']) {
      const res = await asAnn('POST', '/api/pgp/keys', { armoredPrivate });
      expect(res.status).toBe(400);
    }
    const noMail = await generateKey({
      type: 'ecc',
      curve: 'curve25519Legacy',
      userIDs: [{ name: 'Nobody' }],
      passphrase: 'p',
      format: 'armored',
    });
    const none = await asAnn('POST', '/api/pgp/keys', { armoredPrivate: noMail.privateKey });
    expect(await jsonOf(none)).toMatchObject({ code: 'no_email' });
    expect((await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey })).status).toBe(201);
    const again = await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey });
    expect(again.status).toBe(409);
    expect(await jsonOf(again)).toMatchObject({ code: 'duplicate' });
  });

  it('keeps one user from seeing, changing or removing another user’s key', async () => {
    const { asAnn, asBob } = await world();
    const k = await pair('ann@example.org', 'secret');
    const { key } = await jsonOf(await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey }));
    expect((await jsonOf(await asBob('GET', '/api/pgp/keys'))).keys).toEqual([]);
    expect((await asBob('DELETE', `/api/pgp/keys/${key.id}`)).status).toBe(404);
    expect((await asBob('PATCH', `/api/pgp/keys/${key.id}`, { accountId: null })).status).toBe(404);
    expect((await asAnn('DELETE', `/api/pgp/keys/${key.id}`)).status).toBe(200);
    expect((await asAnn('DELETE', `/api/pgp/keys/${key.id}`)).status).toBe(404);
    expect((await asAnn('DELETE', '/api/pgp/keys/not-a-uuid')).status).toBe(404);
  });

  it('links a key to one of the user’s accounts, and only theirs', async () => {
    const { asAnn, ann, bob } = await world();
    const account = async (user: string) =>
      (
        await t.pool.query(
          `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, smtp_host, smtp_port, auth_user, auth_pass)
           VALUES ($1, 'a', 'a@example.org', 'i', 993, 's', 465, 'a', 'x') RETURNING id`,
          [user],
        )
      ).rows[0].id as string;
    const mine = await account(ann);
    const theirs = await account(bob);
    const k = await pair('ann@example.org', 'secret');
    const refused = await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey, accountId: theirs });
    expect(refused.status).toBe(404);
    const { key } = await jsonOf(
      await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey, accountId: mine }),
    );
    expect(key.accountId).toBe(mine);
    expect((await asAnn('PATCH', `/api/pgp/keys/${key.id}`, { accountId: theirs })).status).toBe(404);
    expect((await asAnn('PATCH', `/api/pgp/keys/${key.id}`, { accountId: null })).status).toBe(200);
    expect((await jsonOf(await asAnn('GET', '/api/pgp/keys'))).keys[0].accountId).toBeNull();
    expect((await asAnn('PATCH', `/api/pgp/keys/${key.id}`, {})).status).toBe(400);
  });

  it('re-encrypts a key for another passphrase only if it is the same key', async () => {
    const { asAnn } = await world();
    const k = await pair('ann@example.org', 'secret');
    const other = await pair('ann@example.org', 'secret');
    const { key } = await jsonOf(await asAnn('POST', '/api/pgp/keys', { armoredPrivate: k.privateKey }));
    const wrong = await asAnn('PUT', '/api/pgp/keys/protection', {
      keys: [{ id: key.id, armoredPrivate: other.privateKey, protection: 'passphrase' }],
    });
    expect(wrong.status).toBe(400);
    const ok = await asAnn('PUT', '/api/pgp/keys/protection', {
      keys: [{ id: key.id, armoredPrivate: k.privateKey, protection: 'login' }],
    });
    expect(await jsonOf(ok)).toEqual({ updated: 1 });
    expect((await jsonOf(await asAnn('GET', '/api/pgp/keys'))).keys[0].protection).toBe('login');
  });
});

describe('keyring', () => {
  it('adds a public key once per address, lists, verifies and removes it', async () => {
    const { asAnn, asBob } = await world();
    const k = await pair('carl@example.org', 'p');
    const add = await asAnn('POST', '/api/pgp/keyring', { armored: k.publicKey });
    expect(add.status).toBe(201);
    const { added } = await jsonOf(add);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ email: 'carl@example.org', source: 'manual', verified: false });
    const fingerprint = (await readKey({ armoredKey: k.publicKey })).getFingerprint().toLowerCase();
    expect(added[0].fingerprint).toBe(fingerprint);
    expect((await asBob('PATCH', `/api/pgp/keyring/${fingerprint}`, { verified: true })).status).toBe(404);
    expect((await asAnn('PATCH', `/api/pgp/keyring/${fingerprint}`, { verified: true })).status).toBe(200);
    expect((await jsonOf(await asAnn('GET', '/api/pgp/keyring'))).keys[0].verified).toBe(true);
    expect((await asBob('DELETE', `/api/pgp/keyring/${fingerprint}`)).status).toBe(404);
    expect((await asAnn('DELETE', `/api/pgp/keyring/${fingerprint}`)).status).toBe(200);
    expect((await jsonOf(await asAnn('GET', '/api/pgp/keyring'))).keys).toEqual([]);
  });

  it('never takes a private key or a key found by a directory from the client', async () => {
    const { asAnn } = await world();
    const k = await pair('carl@example.org', 'p');
    const priv = await asAnn('POST', '/api/pgp/keyring', { armored: k.privateKey });
    expect(priv.status).toBe(400);
    const wkd = await asAnn('POST', '/api/pgp/keyring', { armored: k.publicKey, source: 'wkd' });
    expect(wkd.status).toBe(400);
    expect((await jsonOf(await asAnn('GET', '/api/pgp/keyring'))).keys).toEqual([]);
  });
});

describe('pgp.lookup', () => {
  const post = (w: Awaited<ReturnType<typeof world>>, body: unknown) =>
    w.asAnn('POST', '/api/pgp/lookup', body);

  it('answers the user’s own key, then the keyring’s, keyed as sent and lowercased', async () => {
    const w = await world();
    const mine = await pair('ann@example.org', 'p');
    const theirs = await pair('carl@example.org', 'p');
    await w.asAnn('POST', '/api/pgp/keys', { armoredPrivate: mine.privateKey });
    await w.asAnn('POST', '/api/pgp/keyring', { armored: theirs.publicKey });
    const res = await jsonOf(await post(w, { emails: ['Ann@Example.org', 'carl@example.org'], local: true }));
    expect(res.results['Ann@Example.org'].source).toBe('own');
    expect(res.results['ann@example.org'].keys[0].armored).toContain('PUBLIC');
    expect(res.results['ann@example.org'].keys[0].armored).not.toContain('PRIVATE');
    expect(res.results['carl@example.org']).toMatchObject({ source: 'keyring' });
  });

  it('does not ask a directory for a local lookup, and answers no key as an empty entry', async () => {
    const w = await world();
    const res = await jsonOf(await post(w, { emails: ['nobody@example.org'], local: true }));
    expect(res.results['nobody@example.org']).toEqual({ source: null, keys: [] });
    expect(w.deps.calendar.publicFetch.seen).toEqual([]);
  });

  it('asks the Web Key Directory, keeps what it finds in the keyring and reports a failure as error', async () => {
    const w = await world();
    const k = await pair('dora@example.org', 'p');
    const binary = Buffer.from((await readKey({ armoredKey: k.publicKey })).write());
    w.deps.calendar.publicFetch.handler = (url) => {
      if (url.includes('openpgpkey.example.org')) return new Response('', { status: 404 });
      if (url.startsWith('https://example.org/.well-known/openpgpkey/hu/')) return new Response(binary);
      throw new Error('unexpected');
    };
    const res = await jsonOf(await post(w, { emails: ['dora@example.org'] }));
    expect(res.results['dora@example.org']).toMatchObject({ source: 'wkd' });
    expect(w.deps.calendar.publicFetch.seen.every((u) => u.startsWith('https://'))).toBe(true);
    const ring = (await jsonOf(await w.asAnn('GET', '/api/pgp/keyring'))).keys;
    expect(ring).toMatchObject([{ email: 'dora@example.org', source: 'wkd' }]);
    w.deps.calendar.publicFetch.handler = () => {
      throw new Error('down');
    };
    const failed = await jsonOf(await post(w, { emails: ['erin@down.example'] }));
    expect(failed.results['erin@down.example']).toEqual({ source: null, keys: [], error: true });
  });

  it('refuses a bad body with the old text and ignores `local` unless it is true', async () => {
    const w = await world();
    for (const body of [
      {},
      { emails: 'a@b.c' },
      { emails: [5] },
      { emails: ['a'.repeat(321)] },
      { emails: Array.from({ length: 51 }, (_, i) => `u${i}@b.c`) },
    ]) {
      const res = await post(w, body);
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toEqual({ error: 'emails must be an array of at most 50 addresses' });
    }
    w.deps.calendar.publicFetch.handler = () => new Response('', { status: 404 });
    for (const local of [false, 'yes', 1, null]) {
      expect((await post(w, { emails: ['a@b.example'], local })).status, String(local)).toBe(200);
    }
  });

  it('limits directory lookups per user and says when to come back', async () => {
    const w = await world();
    w.deps.calendar.publicFetch.handler = () => new Response('', { status: 404 });
    for (let i = 0; i < 6; i++) {
      const emails = Array.from({ length: 20 }, (_, j) => `u${i}-${j}@wkd.example`);
      expect((await post(w, { emails })).status).toBe(200);
    }
    const res = await post(w, { emails: ['one-more@wkd.example'] });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await jsonOf(res)).toMatchObject({ code: 'rate_limited' });
    // the user's own and keyring keys never count
    expect((await post(w, { emails: ['one-more@wkd.example'], local: true })).status).toBe(200);
  });
});
