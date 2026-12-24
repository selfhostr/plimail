import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { decrypt } from '@plimail/core';
import { describe, expect, it } from 'vitest';
import type { DiscoveryDns } from '../accounts/autodiscover.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../testing.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const JSON_H = { ...XRW, 'Content-Type': 'application/json' };

async function setup() {
  const deps = createTestDeps();
  const { app } = createTestApp(deps);
  deps.users.add('u1');
  deps.users.add('u2');
  const cookie = await loginCookie(deps, { userId: 'u1' });
  const other = await loginCookie(deps, { userId: 'u2' });
  const call = async (method: string, path: string, body?: unknown, as = cookie) => {
    const res = await app.request(path, {
      method,
      headers: { ...JSON_H, cookie: as },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { res, status: res.status, json: text ? JSON.parse(text) : null };
  };
  const add = async (extra: Record<string, unknown> = {}) => {
    const r = await call('POST', '/api/accounts', {
      name: 'Work',
      email_address: 'me@example.org',
      imap_host: 'imap.example.org',
      smtp_host: 'smtp.example.org',
      auth_user: 'me',
      auth_pass: 'secret',
      ...extra,
    });
    expect(r.status).toBe(200);
    return r.json as Record<string, any>;
  };
  const tick = () => new Promise((r) => setTimeout(r, 20));
  return { deps, app, cookie, other, call, add, tick };
}

describe('accounts', () => {
  it('needs a session', async () => {
    const { app } = await setup();
    const res = await app.request('/api/accounts');
    expect(res.status).toBe(401);
  });

  it('refuses a protocol other than imap and jmap: nothing is saved or started', async () => {
    const { deps, call, add, tick } = await setup();
    const body = {
      name: 'J',
      email_address: 'me@example.org',
      imap_host: 'imap.example.org',
      auth_pass: 'x',
    };
    for (const protocol of ['IMAP', 'pop3', '']) {
      const r = await call('POST', '/api/accounts', { ...body, protocol });
      expect(r.status, protocol).toBe(400);
      expect(r.json.error).toMatch(/^Invalid body/);
    }
    expect(deps.mailAccounts.store.accounts.size).toBe(0);
    await tick();
    expect(deps.engine.calls).toEqual([]);
    expect((await add({ protocol: 'imap' })).protocol).toBe('imap');
  });

  describe('JMAP accounts', () => {
    type JmapSeen = { url: string | null; email: string; auth: Record<string, unknown> };
    async function jmapSetup(probe: Partial<{ ok: boolean; error: string }> = {}) {
      const s = await setup();
      const seen: JmapSeen[] = [];
      s.deps.mailAccounts.prober = {
        imap: async () => {
          throw new Error('no IMAP probe for a JMAP account');
        },
        smtp: async () => {
          throw new Error('no SMTP probe for a JMAP account');
        },
        jmap: async (target) => {
          seen.push(target as never);
          return probe.ok === false
            ? {
                probe: {
                  ok: false,
                  code: 'auth_failed',
                  error: probe.error ?? 'JMAP: authentication failed',
                },
                sessionUrl: 'https://jmap.example.org/jmap/session',
                jmapAccountId: null,
              }
            : {
                probe: { ok: true },
                sessionUrl: 'https://jmap.example.org/jmap/session',
                jmapAccountId: 'A1',
              };
        },
      };
      return { ...s, seen };
    }
    const JMAP = { name: 'J', email_address: 'me@example.org', protocol: 'jmap' };

    it('finds the session, saves it with the account and starts it; no IMAP or SMTP server is kept', async () => {
      const { deps, call, seen, tick } = await jmapSetup();
      const r = await call('POST', '/api/accounts', {
        ...JMAP,
        jmap_session_url: ' jmap.example.org ',
        imap_host: 'imap.example.org',
        smtp_host: 'smtp.example.org',
        auth_pass: 'secret',
      });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({
        protocol: 'jmap',
        imap_host: null,
        smtp_host: null,
        auth_user: 'me@example.org',
      });
      expect(seen).toEqual([
        {
          url: 'jmap.example.org',
          email: 'me@example.org',
          auth: { type: 'basic', username: 'me@example.org', password: 'secret' },
        },
      ]);
      const store = deps.mailAccounts.store;
      expect(decrypt(store.accounts.get(r.json.id)?.auth_pass, TEST_ENCRYPTION_KEY)).toBe('secret');
      expect(await store.jmapSettings(r.json.id)).toEqual({
        sessionUrl: 'https://jmap.example.org/jmap/session',
        jmapAccountId: 'A1',
      });
      await tick();
      expect(deps.engine.calls.filter((c) => c.method === 'start').map((c) => c.args[0])).toEqual([
        r.json.id,
      ]);
    });

    it('keeps an API token as the secret of a Bearer account (no user name)', async () => {
      const { deps, call, seen } = await jmapSetup();
      const r = await call('POST', '/api/accounts', { ...JMAP, jmap_token: 'tok-123' });
      expect(r.status).toBe(200);
      expect(r.json.auth_user).toBeNull();
      expect(seen[0]?.auth).toEqual({ type: 'bearer', token: 'tok-123' });
      expect(seen[0]?.url).toBeNull();
      expect(decrypt(deps.mailAccounts.store.accounts.get(r.json.id)?.auth_pass, TEST_ENCRYPTION_KEY)).toBe(
        'tok-123',
      );
    });

    it('saves nothing when the session cannot be signed in to, or no secret is given', async () => {
      const { deps, call, seen } = await jmapSetup({ ok: false });
      const r = await call('POST', '/api/accounts', { ...JMAP, auth_pass: 'wrong' });
      expect(r.status).toBe(400);
      expect(r.json).toEqual({ error: 'JMAP: authentication failed' });
      const none = await call('POST', '/api/accounts', JMAP);
      expect(none.json).toEqual({ error: 'Password or API token required' });
      const both = await call('POST', '/api/accounts', { ...JMAP, auth_pass: 'a', jmap_token: 'b' });
      expect(both.json).toEqual({ error: 'Give a password or an API token, not both' });
      expect(seen).toHaveLength(1);
      expect(deps.mailAccounts.store.accounts.size).toBe(0);
      expect(deps.mailAccounts.store.jmap.size).toBe(0);
    });

    it('tests a new JMAP account and a saved one, never sending the saved secret to a new host', async () => {
      const { call, seen } = await jmapSetup();
      const fresh = await call('POST', '/api/accounts/test', { ...JMAP, auth_pass: 'secret' });
      expect(fresh.json).toEqual({
        ok: true,
        protocol: 'jmap',
        jmap: { ok: true },
        session_url: 'https://jmap.example.org/jmap/session',
      });
      const saved = await call('POST', '/api/accounts', { ...JMAP, auth_pass: 'secret' });
      const again = await call('POST', '/api/accounts/test', { accountId: saved.json.id });
      expect(again.json.protocol).toBe('jmap');
      expect(seen.at(-1)).toEqual({
        url: 'https://jmap.example.org/jmap/session',
        email: 'me@example.org',
        auth: { type: 'basic', username: 'me@example.org', password: 'secret' },
        onlyHost: 'jmap.example.org',
      });
      const elsewhere = await call('POST', '/api/accounts/test', {
        accountId: saved.json.id,
        jmap_session_url: 'https://evil.example.net/',
      });
      expect(elsewhere.status).toBe(400);
      expect(elsewhere.json.code).toBe('password_required_for_host');
      expect(seen).toHaveLength(3);
    });
  });

  it('creates an account: encrypted password, derived TLS, last in the sidebar, engine started', async () => {
    const { deps, call, add, tick } = await setup();
    const first = await add();
    const second = await add({
      name: 'Second',
      imap_port: 143,
      smtp_tls: 'SSL',
      smtp_auth_pass: 'smtp-secret',
    });
    expect(first).toMatchObject({
      sort_order: 0,
      imap_port: 993,
      imap_tls: true,
      smtp_port: 587,
      smtp_tls: 'STARTTLS',
      enabled: true,
    });
    expect(second).toMatchObject({ sort_order: 1, imap_port: 143, imap_tls: false, smtp_tls: 'SSL' });
    expect(first).not.toHaveProperty('auth_pass');
    expect(first).not.toHaveProperty('smtp_auth_pass');

    const stored = deps.mailAccounts.store.accounts.get(second.id);
    expect(stored?.auth_pass).toMatch(/^enc:v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
    expect(decrypt(stored?.auth_pass, TEST_ENCRYPTION_KEY)).toBe('secret');
    expect(decrypt(stored?.smtp_auth_pass, TEST_ENCRYPTION_KEY)).toBe('smtp-secret');

    await tick();
    expect(deps.engine.calls.filter((c) => c.method === 'start').map((c) => c.args[0])).toEqual([
      first.id,
      second.id,
    ]);
    const list = await call('GET', '/api/accounts');
    expect(list.json.map((a: any) => a.id)).toEqual([first.id, second.id]);
    expect(list.json[0].aliases).toEqual([]);
  });

  it('records a failed first connection on the account without failing the request', async () => {
    const { deps, call, add, tick } = await setup();
    deps.engine.start = async () => {
      throw new Error('AUTHENTICATIONFAILED invalid credentials');
    };
    const a = await add();
    await tick();
    const list = await call('GET', '/api/accounts');
    expect(list.json[0]).toMatchObject({
      id: a.id,
      sync_error: 'AUTHENTICATIONFAILED invalid credentials',
      sync_error_code: 'auth_failed',
    });
  });

  it('refuses an account when the encryption key is invalid: no clear text fallback', async () => {
    const { deps, call } = await setup();
    deps.mailAccounts.encryptionKey = 'nope';
    const r = await call('POST', '/api/accounts', { name: 'A', email_address: 'a@b.co', auth_pass: 'x' });
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: 'Failed to add account' });
    expect(deps.mailAccounts.store.accounts.size).toBe(0);
  });

  it('validates the create body with the old messages', async () => {
    const { call } = await setup();
    const err = async (body: object) => (await call('POST', '/api/accounts', body)).json.error;
    expect(await err({ name: '', email_address: 'a@b.co' })).toBe('Name and email required');
    expect(await err({ name: 'A' })).toBe('Name and email required');
    expect(await err({ name: 'A', email_address: 'a@b.co', icon: 5 })).toBe('icon must be a string');
    expect(await err({ name: 'A', email_address: 'a@b.co', icon: 'ab' })).toBe('icon must be a single emoji');
    expect(await err({ name: 'A', email_address: 'a@b.co', signature_enabled: 'yes' })).toBe(
      'signature_enabled must be a boolean',
    );
    expect(await err({ name: 'A\nB', email_address: 'a@b.co' })).toBe(
      'Name and email address cannot contain control characters',
    );
    expect(await err({ name: 'A', email_address: 'a@b.co', sender_name: 'x\r\nBcc: y' })).toBe(
      'Sender name cannot contain control characters',
    );
  });

  it('applies the host and port policy, and the admin settings relax it', async () => {
    const { deps, call } = await setup();
    const err = async (body: object) =>
      (await call('POST', '/api/accounts', { name: 'A', email_address: 'a@b.co', ...body })).json.error;
    expect(await err({ imap_host: 'localhost' })).toBe('IMAP: Host cannot be a local address');
    expect(await err({ imap_host: '10.0.0.5' })).toBe(
      'IMAP: Host cannot be a private or reserved IP address',
    );
    expect(await err({ smtp_host: '0x7f.1' })).toBe('SMTP: Host cannot be a private or reserved IP address');
    expect(await err({ imap_host: 'imap.example.org', imap_port: 1143 })).toBe(
      'IMAP: Port 1143 is not allowed. Allowed: 143, 993',
    );
    expect(await err({ smtp_host: 'smtp.example.org', smtp_port: 25 })).toBe(
      'SMTP: Port 25 is not allowed. Allowed: 465, 587',
    );
    // A port that is not a number: the old port check's words, with the value as sent.
    expect(await err({ imap_host: 'imap.example.org', imap_port: 'abc' })).toBe(
      'IMAP: Port abc is not a valid port number',
    );
    expect(await err({ smtp_host: 'smtp.example.org', smtp_port: 587.5 })).toBe(
      'SMTP: Port 587.5 is not a valid port number',
    );
    deps.mailAccounts.resolveHost = async () => ['192.168.1.2'];
    expect(await err({ imap_host: 'sneaky.example.org' })).toBe(
      'IMAP: Host resolves to a private or reserved IP address',
    );

    deps.mailAccounts.store.settings = {
      allowPrivateHosts: true,
      allowInsecureTls: false,
      allowNonstandardPorts: true,
    };
    deps.mailAccounts.policy.invalidate();
    const ok = await call('POST', '/api/accounts', {
      name: 'Lab',
      email_address: 'u5@lab.test',
      imap_host: 'localhost',
      imap_port: 1143,
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ imap_port: 1143, imap_tls: false });
  });

  it('refuses imap_skip_tls_verify unless the admin allows insecure TLS', async () => {
    const { deps, call, add } = await setup();
    const msg = 'Skipping TLS verification is not allowed: admin must enable "Allow insecure TLS"';
    const refused = await call('POST', '/api/accounts', {
      name: 'A',
      email_address: 'a@b.co',
      imap_host: 'imap.example.org',
      imap_skip_tls_verify: true,
    });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toBe(msg);
    expect(deps.mailAccounts.store.accounts.size).toBe(0);

    const acct = await add({ imap_skip_tls_verify: false });
    const upd = await call('PUT', `/api/accounts/${acct.id}`, {
      imap_skip_tls_verify: true,
      auth_pass: 'secret',
    });
    expect(upd.status).toBe(400);
    expect(upd.json.error).toBe(msg);
    expect(deps.mailAccounts.store.accounts.get(acct.id)?.imap_skip_tls_verify).toBe(false);

    deps.mailAccounts.store.settings = { ...deps.mailAccounts.store.settings, allowInsecureTls: true };
    deps.mailAccounts.policy.invalidate();
    const allowed = await call('PUT', `/api/accounts/${acct.id}`, {
      imap_skip_tls_verify: true,
      auth_pass: 'secret',
    });
    expect(allowed.status).toBe(200);
    expect(allowed.json.imap_skip_tls_verify).toBe(true);

    // The admin turns it off again: an unchanged `true` still saves, switching it on elsewhere does not.
    deps.mailAccounts.store.settings = { ...deps.mailAccounts.store.settings, allowInsecureTls: false };
    deps.mailAccounts.policy.invalidate();
    const same = await call('PUT', `/api/accounts/${acct.id}`, {
      imap_skip_tls_verify: true,
      name: 'Renamed',
    });
    expect(same.status).toBe(200);
    const off = await call('PUT', `/api/accounts/${acct.id}`, { imap_skip_tls_verify: false });
    expect(off.status).toBe(200);
  });

  it('derives imap_tls from the port on write, ignoring a sent imap_tls (old backend rule: port % 1000 === 993)', async () => {
    const { deps, call, add } = await setup();
    expect((await add({ imap_port: 993 })).imap_tls).toBe(true);
    expect((await add({ imap_port: 143 })).imap_tls).toBe(false);
    const acct = await add();
    const tlsAfter = async (imap_port: number) => {
      const r = await call('PUT', `/api/accounts/${acct.id}`, {
        imap_port,
        imap_tls: imap_port === 143,
        auth_pass: 'secret',
      });
      expect(r.status).toBe(200);
      return deps.mailAccounts.store.accounts.get(acct.id)?.imap_tls;
    };
    // An id of the right shape but no version nibble is unknown (404), not malformed (400).
    const odd = '11111111-1111-1111-1111-111111111111';
    expect((await call('PUT', `/api/accounts/${odd}`, { name: 'x' })).status).toBe(404);
    expect((await call('DELETE', `/api/accounts/${odd}`)).status).toBe(404);
    const bad = await call('PUT', `/api/accounts/${acct.id}`, { smtp_port: 'abc' });
    expect([bad.status, bad.json.error]).toEqual([400, 'SMTP: Port abc is not a valid port number']);
    expect(await tlsAfter(143)).toBe(false);
    expect(await tlsAfter(993)).toBe(true);
  });

  it('adopts a sent signature into the library, sanitized', async () => {
    const { deps, add } = await setup();
    const a = await add({ signature: '<p>Hi <script>alert(1)</script><b>there</b></p>' });
    expect(a.signature_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.signature).not.toContain('script');
    expect(deps.mailAccounts.store.library[0]).toMatchObject({
      name: 'Work (me@example.org)',
      id: a.signature_id,
    });
  });

  it('runs the signature through the signature sanitizer: only uploaded relative images, // made https', async () => {
    const { call, add } = await setup();
    const a = await add({
      signature: '<p>x</p><img src="/x.png"><img src="//cdn.example/a.png">',
    });
    for (const sig of [a.signature, (await call('GET', '/api/accounts')).json[0].signature]) {
      expect(sig).not.toContain('/x.png');
      expect(sig).toContain('src="https://cdn.example/a.png"');
    }
  });

  it('keeps the labelled automatic Cc/Bcc type errors', async () => {
    const { call, add } = await setup();
    const a = await add();
    const put = async (body: unknown) => (await call('PUT', `/api/accounts/${a.id}`, body)).json;
    expect(await put({ auto_cc_addresses: 'a@b.co' })).toEqual({
      error: 'Automatic Cc must be a list of email addresses',
    });
    expect(await put({ auto_bcc_addresses: ['a@b.co', 3] })).toEqual({
      error: 'Automatic Bcc: entry 2 is not a string',
    });
  });

  it('does not adopt a signature whose library name would pass 200 characters', async () => {
    const { add } = await setup();
    const a = await add({ name: 'x'.repeat(200), signature: '<p>s</p>' });
    expect(a.signature_id).toBeNull();
    expect(a.signature).toBe('<p>s</p>');
  });

  it('keeps the account when the library refuses the signature', async () => {
    const { deps, add } = await setup();
    deps.mailAccounts.store.adoptSignature = async () => {
      throw new Error('full');
    };
    const a = await add({ signature: '<p>Hi</p>' });
    expect(a.signature).toContain('Hi');
    expect(a.signature_id).toBeNull();
  });

  it('lists the live sync status: last success, and the last error as a fixed reason and message', async () => {
    const { deps, call, add } = await setup();
    const a = await add();
    const fine = (await call('GET', '/api/accounts')).json[0];
    expect(fine.sync_status).toEqual({
      last_success_at: null,
      last_error_at: null,
      last_error_reason: null,
      last_error_message: null,
    });
    const health = {
      connected: false,
      idling: false,
      mode: null,
      lastSyncAt: '2026-12-16T09:00:00.000Z',
      lastError: '[AUTHENTICATIONFAILED] Invalid credentials for me@example.org' as string | null,
      lastErrorCode: 'auth_failed' as string | null,
      lastErrorAt: '2026-12-16T10:00:00.000Z' as string | null,
      state: 'failed' as const,
      problem: 'error',
      lastSyncAgeMs: 0,
    };
    deps.engine.health = () => health;
    const failed = (await call('GET', '/api/accounts')).json[0];
    expect(failed.sync_status).toEqual({
      last_success_at: '2026-12-16T09:00:00.000Z',
      last_error_at: '2026-12-16T10:00:00.000Z',
      last_error_reason: 'auth_refused',
      last_error_message: 'The server refused the login: check the user name and password.',
    });
    // the server's text, with the login in it, never reaches the status
    expect(JSON.stringify(failed.sync_status)).not.toContain('example.org');
    // the single-account answers carry it too
    expect((await call('PUT', `/api/accounts/${a.id}`, { name: 'Renamed' })).json.sync_status).toEqual(
      failed.sync_status,
    );
    // an engine without the code nor the time: the reason comes from the text alone
    deps.engine.health = () => ({
      ...health,
      lastError: 'connect ECONNREFUSED 10.0.0.1:993',
      lastErrorCode: null,
      lastErrorAt: null,
    });
    expect((await call('GET', '/api/accounts')).json[0].sync_status).toMatchObject({
      last_error_at: null,
      last_error_reason: 'unreachable',
    });
    // the next good sync clears the error and moves the success
    deps.engine.health = () => ({
      ...health,
      connected: true,
      lastSyncAt: '2026-12-16T10:05:00.000Z',
      lastError: null,
      lastErrorCode: null,
      lastErrorAt: null,
    });
    expect((await call('GET', '/api/accounts')).json[0].sync_status).toEqual({
      last_success_at: '2026-12-16T10:05:00.000Z',
      last_error_at: null,
      last_error_reason: null,
      last_error_message: null,
    });
  });

  it('shows only your accounts and answers 404 for another user, never 403', async () => {
    const { call, add, other } = await setup();
    const a = await add();
    expect((await call('GET', '/api/accounts', undefined, other)).json).toEqual([]);
    for (const [m, p, b] of [
      ['PUT', `/api/accounts/${a.id}`, { name: 'x' }],
      ['DELETE', `/api/accounts/${a.id}`, undefined],
      ['POST', `/api/accounts/${a.id}/reconnect`, undefined],
      ['GET', `/api/accounts/${a.id}/aliases`, undefined],
      ['POST', `/api/accounts/${a.id}/aliases`, { name: 'n', email: 'e@x.co' }],
      ['POST', `/api/accounts/${a.id}/reindex`, undefined],
    ] as const) {
      const r = await call(m, p, b, other);
      expect([m, p, r.status, r.json]).toEqual([m, p, 404, { error: 'Account not found' }]);
    }
  });

  it('answers 400 Invalid id for a malformed id', async () => {
    const { call } = await setup();
    expect((await call('DELETE', '/api/accounts/nope')).json).toEqual({ error: 'Invalid id' });
    expect((await call('DELETE', `/api/accounts/${randomUUID()}/aliases/nope`)).json).toEqual({
      error: 'Invalid aliasId',
    });
    expect((await call('PUT', '/api/accounts/nope', { name: 'x' })).status).toBe(400);
  });

  describe('update', () => {
    it('writes only the keys present, ignores others, recomputes imap_tls and encrypts passwords', async () => {
      const { deps, call, add } = await setup();
      const a = await add();
      const r = await call('PUT', `/api/accounts/${a.id}`, {
        name: 'Renamed',
        imap_port: 143,
        auth_pass: 'new-secret',
        smtp_auth_user: '',
        bogus: 1,
        notifications_muted: true,
        icon: ' 🦊 ',
        auto_cc_addresses: ['A@b.co', 'a@B.co', ' c@d.fr '],
      });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({
        name: 'Renamed',
        imap_port: 143,
        imap_tls: false,
        smtp_auth_user: null,
        notifications_muted: true,
        icon: '🦊',
        auto_cc_addresses: ['A@b.co', 'c@d.fr'],
        sort_order: 0,
      });
      expect(r.json).not.toHaveProperty('bogus');
      expect(decrypt(deps.mailAccounts.store.accounts.get(a.id)?.auth_pass, TEST_ENCRYPTION_KEY)).toBe(
        'new-secret',
      );
    });

    it('says where an account notifies, in step with the switch the older apps know', async () => {
      const { call, add } = await setup();
      const a = await add();
      const put = async (b: object) => {
        const { json } = await call('PUT', `/api/accounts/${a.id}`, b);
        return [json.notifications, json.notifications_muted];
      };
      expect(await put({ notifications: 'computer' })).toEqual(['computer', false]);
      // Saved again as it was by an app that sends the whole account: nothing moves.
      expect(await put({ notifications_muted: false })).toEqual(['computer', false]);
      expect(await put({ notifications_muted: true })).toEqual(['none', true]);
      // Turned on again from an app that knows on and off: everywhere, that app included.
      expect(await put({ notifications_muted: false })).toEqual(['all', false]);
      expect(await put({ notifications: 'none' })).toEqual(['none', true]);
      expect(await put({ notifications: 'phone', notifications_muted: true })).toEqual(['phone', false]);
      // The column is not a field of the API.
      expect(await put({ name: 'x', notification_places: 'computer' })).toEqual(['phone', false]);
      expect((await call('PUT', `/api/accounts/${a.id}`, { notifications: 'fax' })).status).toBe(400);
    });

    it('refuses an empty update, a bad icon, control characters and bad address lists', async () => {
      const { call, add } = await setup();
      const a = await add();
      const put = async (b: object) => (await call('PUT', `/api/accounts/${a.id}`, b)).json.error;
      expect(await put({ bogus: 1 })).toBe('No valid fields to update');
      expect(await put({ icon: 'x' })).toBe('icon must be a single emoji');
      expect(await put({ name: 'a\nb' })).toBe('Name cannot contain control characters');
      expect(await put({ sender_name: 'a\rb' })).toBe('Sender name cannot contain control characters');
      // A NUL is refused for every route before the handler (route.ts): Postgres cannot store it.
      expect(await put({ sender_name: 'a\0b' })).toBe('Invalid body: NUL character not allowed');
      expect(await put({ signature_enabled: 'x' })).toBe('signature_enabled must be a boolean');
      expect(await put({ auto_cc_addresses: ['Bob <b@x.co>'] })).toBe(
        'Automatic Cc: "Bob <b@x.co>" is not a single email address (use name@example.com)',
      );
      expect(await put({ auto_cc_addresses: ['a@x.co'], auto_bcc_addresses: ['A@X.co'] })).toBe(
        '"a@x.co" cannot be in both Automatic Cc and Automatic Bcc',
      );
      expect(await put({ auto_bcc_addresses: Array.from({ length: 11 }, (_, i) => `a${i}@x.co`) })).toBe(
        'Automatic Bcc: at most 10 addresses are allowed',
      );
    });

    it('needs the password again to move the server', async () => {
      const { call, add } = await setup();
      const a = await add({ smtp_auth_pass: 'own-smtp' });
      const url = `/api/accounts/${a.id}`;
      const imap = await call('PUT', url, { imap_host: 'imap.evil.example' });
      expect(imap.status).toBe(400);
      expect(imap.json).toEqual({
        error:
          'Type the password again to change the connection: the stored one is only sent where it already goes',
        code: 'password_required_for_host',
        password: 'imap',
      });
      // Same host, other spelling: not a change.
      expect((await call('PUT', url, { imap_host: ' IMAP.Example.org. ' })).status).toBe(200);
      // The account has its own SMTP password: that is the one that must be typed.
      const smtp = await call('PUT', url, { smtp_host: 'smtp.other.example', auth_pass: 'secret' });
      expect(smtp.json.code).toBe('password_required_for_host');
      expect(smtp.json.error).toMatch(/^Type the SMTP password again/);
      expect(smtp.json.password).toBe('smtp');
      expect(
        (
          await call('PUT', url, {
            smtp_host: 'smtp.other.example',
            auth_pass: 'secret',
            smtp_auth_pass: 'x',
          })
        ).status,
      ).toBe(200);
      expect((await call('PUT', url, { imap_host: 'imap.other.example', auth_pass: 'secret' })).status).toBe(
        200,
      );
    });

    it.each([
      ['port', { imap_port: 143 }],
      ['IMAP encryption', { imap_tls: false }],
      ['SMTP port', { smtp_port: 465 }],
      ['SMTP encryption', { smtp_tls: 'none' }],
      ['certificate check', { imap_skip_tls_verify: true }],
      ['username', { auth_user: 'someone' }],
      ['SMTP username', { smtp_auth_user: 'someone' }],
    ])(
      'needs the password again for another %s, and keeps everything as it was without it',
      async (_n, change) => {
        const { deps, call, add } = await setup();
        const store = deps.mailAccounts.store;
        store.settings = { ...store.settings, allowInsecureTls: true };
        deps.mailAccounts.policy.invalidate();
        const a = await add();
        const before = { ...store.accounts.get(a.id) };
        const refused = await call('PUT', `/api/accounts/${a.id}`, change);
        expect([refused.status, refused.json.code]).toEqual([400, 'password_required_for_host']);
        expect(store.accounts.get(a.id)).toEqual(before);
        const typed = await call('PUT', `/api/accounts/${a.id}`, { ...change, auth_pass: 'secret' });
        expect(typed.status).toBe(200);
      },
    );

    it('does not let the IMAP password reach an SMTP server set a moment before with a password of its own', async () => {
      const { deps, call, add } = await setup();
      const a = await add({ smtp_auth_pass: 'own-smtp' });
      const url = `/api/accounts/${a.id}`;
      const evil = { smtp_host: 'smtp.evil.example', smtp_auth_pass: 'anything' };
      expect((await call('PUT', url, evil)).json.code).toBe('password_required_for_host');
      for (const smtp_auth_pass of ['', null])
        expect((await call('PUT', url, { smtp_auth_pass })).json).toMatchObject({
          code: 'password_required_for_host',
          password: 'imap',
        });
      expect(deps.mailAccounts.store.accounts.get(a.id)?.smtp_host).toBe('smtp.example.org');
      expect(deps.mailAccounts.store.accounts.get(a.id)?.smtp_auth_pass).toBeTruthy();
    });

    it('ignores an unchanged signature and refuses a changed one with signature_moved', async () => {
      const { call, add } = await setup();
      const a = await add({ signature: '<p>Hi</p>' });
      const same = await call('PUT', `/api/accounts/${a.id}`, { name: 'N', signature: a.signature });
      expect(same.status).toBe(200);
      const changed = await call('PUT', `/api/accounts/${a.id}`, { name: 'N2', signature: '<p>Other</p>' });
      expect(changed.status).toBe(409);
      expect(changed.json.code).toBe('signature_moved');
      expect((await call('GET', '/api/accounts')).json[0].name).toBe('N');
    });

    it('drops the server and password fields of an OAuth account', async () => {
      const { deps, call, add } = await setup();
      const a = await add();
      const row = deps.mailAccounts.store.accounts.get(a.id)!;
      row.oauth_provider = 'google';
      const r = await call('PUT', `/api/accounts/${a.id}`, {
        imap_host: 'evil.example',
        auth_pass: 'x',
        auth_user: '  ',
        name: 'G',
      });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ imap_host: 'imap.example.org', auth_user: 'me', name: 'G' });
      expect((await call('PUT', `/api/accounts/${a.id}`, { imap_host: 'evil.example' })).json.error).toBe(
        'No valid fields to update',
      );
    });

    it('reconnects on a credential change, stops on disable, leaves cosmetic edits alone', async () => {
      const { deps, call, add, tick } = await setup();
      const a = await add();
      await tick();
      deps.engine.calls.length = 0;
      await call('PUT', `/api/accounts/${a.id}`, {
        color: '#ff0000',
        smtp_tls: 'STARTTLS',
      });
      await tick();
      expect(deps.engine.calls).toEqual([]);
      await call('PUT', `/api/accounts/${a.id}`, { auth_pass: 'fixed' });
      await tick();
      expect(deps.engine.calls.map((c) => c.method)).toEqual(['stop', 'reconnect']);
      deps.engine.calls.length = 0;
      await call('PUT', `/api/accounts/${a.id}`, { enabled: false });
      await tick();
      expect(deps.engine.calls.map((c) => c.method)).toEqual(['stop']);
      // Disabled: a credential edit neither stops nor starts it.
      deps.engine.calls.length = 0;
      await call('PUT', `/api/accounts/${a.id}`, { auth_pass: 'again' });
      await tick();
      expect(deps.engine.calls).toEqual([]);
    });
  });

  it('deletes the row first, then stops the engine, and removes its aliases', async () => {
    const { deps, call, add, tick } = await setup();
    const a = await add();
    await call('POST', `/api/accounts/${a.id}/aliases`, { name: 'A', email: 'a@x.co' });
    await tick();
    deps.engine.calls.length = 0;
    const r = await call('DELETE', `/api/accounts/${a.id}`);
    expect(r.json).toEqual({ ok: true });
    await tick();
    expect(deps.engine.calls).toEqual([{ method: 'stop', args: [a.id] }]);
    expect(deps.mailAccounts.store.accounts.size).toBe(0);
    expect(deps.mailAccounts.store.aliases.size).toBe(0);
    expect((await call('DELETE', `/api/accounts/${a.id}`)).status).toBe(404);
  });

  it('tells the engine to read the categorization switch again when it changes, not otherwise', async () => {
    const { deps, call, add, tick } = await setup();
    const a = await add();
    await tick();
    deps.engine.calls.length = 0;
    await call('PUT', `/api/accounts/${a.id}`, { color: '#00ff00' });
    expect(deps.engine.calls.filter((c) => c.method === 'invalidateCategories')).toEqual([]);
    const r = await call('PUT', `/api/accounts/${a.id}`, { categorization_enabled: true });
    expect(r.json.categorization_enabled).toBe(true);
    expect(deps.engine.calls.filter((c) => c.method === 'invalidateCategories')).toEqual([
      { method: 'invalidateCategories', args: ['u1'] },
    ]);
  });

  describe('notification-folders', () => {
    it('defaults to INBOX, stores the list without repeats, and is the owner only', async () => {
      const { call, add, other } = await setup();
      const a = await add();
      expect(a.notificationFolders).toEqual(['INBOX']);
      const url = `/api/accounts/${a.id}/notification-folders`;
      const r = await call('PUT', url, { folders: ['INBOX', 'Work', 'Work', 'Lists/News'] });
      expect([r.status, r.json.notificationFolders]).toEqual([200, ['INBOX', 'Work', 'Lists/News']]);
      expect((await call('GET', '/api/accounts')).json[0].notificationFolders).toEqual([
        'INBOX',
        'Work',
        'Lists/News',
      ]);
      expect((await call('PUT', url, { folders: [] })).json.notificationFolders).toEqual([]);
      const theirs = await call('PUT', url, { folders: ['INBOX'] }, other);
      expect([theirs.status, theirs.json]).toEqual([404, { error: 'Account not found' }]);
      expect((await call('GET', '/api/accounts')).json[0].notificationFolders).toEqual([]);
    });

    it('400 for a malformed list, 404 for an unknown account', async () => {
      const { call, add } = await setup();
      const a = await add();
      const url = `/api/accounts/${a.id}/notification-folders`;
      for (const body of [{}, { folders: 'INBOX' }, { folders: [''] }, { folders: [1] }]) {
        const r = await call('PUT', url, body);
        expect([r.status, r.json]).toEqual([400, { error: 'Invalid folders' }]);
      }
      const r = await call('PUT', `/api/accounts/${randomUUID()}/notification-folders`, { folders: [] });
      expect([r.status, r.json]).toEqual([404, { error: 'Account not found' }]);
    });
  });

  describe('reorder', () => {
    it('rewrites sort_order, 409 when the list is not exactly the accounts, 400 when malformed', async () => {
      const { call, add } = await setup();
      const [a, b, c] = [await add(), await add({ name: 'B' }), await add({ name: 'C' })];
      expect((await call('PATCH', '/api/accounts/order', { ids: [c.id, a.id, b.id] })).json).toEqual({
        ok: true,
      });
      expect((await call('GET', '/api/accounts')).json.map((x: any) => [x.id, x.sort_order])).toEqual([
        [c.id, 0],
        [a.id, 1],
        [b.id, 2],
      ]);
      for (const ids of [
        [a.id, b.id],
        [a.id, a.id, b.id, c.id],
        [a.id, b.id, randomUUID()],
      ]) {
        const r = await call('PATCH', '/api/accounts/order', { ids });
        expect([r.status, r.json]).toEqual([409, { error: 'ids must list each of your accounts once' }]);
      }
      for (const body of [{}, { ids: [] }, { ids: ['x'] }, { ids: 'a' }]) {
        const r = await call('PATCH', '/api/accounts/order', body);
        expect([r.status, r.json]).toEqual([400, { error: 'ids must list your accounts' }]);
      }
      expect((await call('GET', '/api/accounts')).json[0].id).toBe(c.id);
    });
  });

  it('limits account creation to 10 a minute per user', async () => {
    const { call, add, other } = await setup();
    for (let i = 0; i < 10; i++) await add();
    const fast = await call('POST', '/api/accounts', { name: 'X', email_address: 'x@example.org' });
    expect([fast.status, fast.json]).toEqual([
      429,
      { error: 'Too many accounts added, try again in a minute' },
    ]);
    expect(Number(fast.res.headers.get('retry-after'))).toBeGreaterThan(0);
    const elsewhere = await call(
      'POST',
      '/api/accounts',
      { name: 'X', email_address: 'x@example.org' },
      other,
    );
    expect(elsewhere.status).toBe(200);
  });

  it('refuses a 51st account', async () => {
    const { deps, call, add } = await setup();
    const first = await add();
    const row = deps.mailAccounts.store.accounts.get(first.id);
    if (!row) throw new Error('no stored account');
    // 50 accounts in the store, as a cutover can leave them; only one create, so no rate limit.
    for (let i = 1; i < 50; i++)
      deps.mailAccounts.store.accounts.set(`extra-${i}`, { ...row, id: `extra-${i}` });
    const full = await call('POST', '/api/accounts', { name: 'X', email_address: 'x@example.org' });
    expect([full.status, full.json]).toEqual([400, { error: 'Too many accounts (max 50)' }]);
  });

  it('lets parallel creates take only the free slots under the cap', async () => {
    const { deps, call, add } = await setup();
    const first = await add();
    const row = deps.mailAccounts.store.accounts.get(first.id);
    if (!row) throw new Error('no stored account');
    for (let i = 1; i < 48; i++)
      deps.mailAccounts.store.accounts.set(`extra-${i}`, { ...row, id: `extra-${i}` });
    // 48 accounts, 6 creates at once: they all pass the early check, the store lets 2 through.
    const all = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        call('POST', '/api/accounts', { name: `P${i}`, email_address: `p${i}@example.org` }),
      ),
    );
    expect(all.filter((r) => r.status === 200)).toHaveLength(2);
    for (const r of all.filter((x) => x.status !== 200))
      expect([r.status, r.json]).toEqual([400, { error: 'Too many accounts (max 50)' }]);
    expect(deps.mailAccounts.store.accounts.size).toBe(50);
  });

  describe('logins asked for with a typed password', () => {
    const TOO_MANY = { error: 'Too many sign-in attempts for this mailbox, try again in a few minutes' };

    it('counts them for a mailbox over all the accounts of a user, whatever else the user does', async () => {
      const { deps, call, add, tick } = await setup();
      const a = await add();
      const b = await add();
      for (let i = 0; i < 13; i++) {
        const id = i % 2 ? a.id : b.id;
        const r = await call('PUT', `/api/accounts/${id}`, { auth_pass: `guess-${i}` });
        expect(r.status, `${i}`).toBe(200);
      }
      await tick();
      const before = deps.engine.calls.length;
      const over = await call('PUT', `/api/accounts/${a.id}`, { auth_pass: 'guess-13' });
      expect([over.status, over.json]).toEqual([429, TOO_MANY]);
      expect(Number(over.res.headers.get('retry-after'))).toBeGreaterThan(60);
      await tick();
      expect(deps.engine.calls).toHaveLength(before);
      // another mailbox, and what does not log in, go on
      const c = await add({ auth_user: 'someone-else' });
      expect((await call('PUT', `/api/accounts/${c.id}`, { auth_pass: 'x' })).status).toBe(200);
      expect((await call('PUT', `/api/accounts/${a.id}`, { name: 'Renamed' })).status).toBe(200);
      // the refused password again is one more attempt, a working account is not
      expect((await call('POST', `/api/accounts/${a.id}/reconnect`)).status).toBe(200);
      const health = deps.engine.health(a.id);
      deps.engine.health = () => ({ ...health, lastError: 'Authentication failed' });
      expect((await call('POST', `/api/accounts/${a.id}/reconnect`)).json).toEqual(TOO_MANY);
    });

    it('limits edits of the connection to 20 a minute, and no other edit', async () => {
      const { call, add } = await setup();
      const a = await add();
      const put = (body: unknown) => call('PUT', `/api/accounts/${a.id}`, body);
      for (let i = 0; i < 20; i++) expect((await put({ enabled: i % 2 === 0 })).status).toBe(200);
      expect((await put({ enabled: true })).status).toBe(429);
      expect((await put({ name: 'Renamed' })).status).toBe(200);
    });
  });

  describe('reconnect', () => {
    it('is limited to 20 a minute per user', async () => {
      const { call, add } = await setup();
      const a = await add();
      for (let i = 0; i < 20; i++)
        expect((await call('POST', `/api/accounts/${a.id}/reconnect`)).status).toBe(200);
      const over = await call('POST', `/api/accounts/${a.id}/reconnect`);
      expect([over.status, over.json]).toEqual([
        429,
        { error: 'Too many reconnect requests, try again in a minute' },
      ]);
      expect(over.res.headers.get('retry-after')).toBeTruthy();
    });

    it('without wait answers ok at once and restarts the engine in the background', async () => {
      const { deps, call, add, tick } = await setup();
      const a = await add();
      await tick();
      deps.engine.calls.length = 0;
      const r = await call('POST', `/api/accounts/${a.id}/reconnect`);
      expect(r.json).toEqual({ ok: true });
      await tick();
      expect(deps.engine.calls.map((c) => c.method)).toEqual(['reconnect']);
    });

    it('with wait reports connected', async () => {
      const { call, add } = await setup();
      const a = await add();
      const r = await call('POST', `/api/accounts/${a.id}/reconnect?wait=1`);
      expect(r.json).toEqual({ ok: true, connection: 'connected' });
    });

    it('with wait reports the recorded failure, forgetting the old error first', async () => {
      const { deps, call, add, tick } = await setup();
      const a = await add();
      await tick();
      await deps.mailAccounts.store.setSyncError(a.id, 'old failure', 'connection');
      deps.engine.reconnect = async (id) => {
        await deps.engine.stop(id); // a failed reconnect leaves the account disconnected
        throw new Error('Command failed: AUTHENTICATIONFAILED');
      };
      const r = await call('POST', `/api/accounts/${a.id}/reconnect?wait=1`);
      expect(r.json).toEqual({
        ok: true,
        connection: 'failed',
        code: 'auth_failed',
        error: 'Command failed: AUTHENTICATIONFAILED',
      });
    });

    it('with wait reports connecting when the attempt ends without an error or the wait runs out', async () => {
      const { deps, call, add, tick } = await setup();
      const a = await add();
      await tick();
      deps.mailAccounts.reconnect = { waitMs: 60, pollMs: 5 };
      deps.engine.reconnect = async () => {}; // returns, never connects, records nothing
      deps.engine.health = () => ({
        connected: false,
        idling: false,
        mode: null,
        lastSyncAt: null,
        lastError: null,
        state: 'reconnecting',
        problem: null,
        lastSyncAgeMs: 0,
      });
      expect((await call('POST', `/api/accounts/${a.id}/reconnect?wait=1`)).json).toEqual({
        ok: true,
        connection: 'connecting',
      });
      deps.engine.reconnect = () => new Promise(() => {}); // hangs: the wait runs out
      deps.mailAccounts.reconnect = { waitMs: 30, pollMs: 5 };
      expect((await call('POST', `/api/accounts/${a.id}/reconnect?wait=1`)).json).toEqual({
        ok: true,
        connection: 'connecting',
      });
    });

    // #132: the engine joins a connect under way and returns at once; the outcome comes later.
    const joining = (deps: Awaited<ReturnType<typeof setup>>['deps']) => {
      const state = { connected: false, lastError: null as string | null, calls: 0 };
      deps.engine.reconnect = async () => {
        state.calls++;
      };
      deps.engine.health = () => ({
        connected: state.connected,
        idling: state.connected,
        mode: state.connected ? 'idle' : null,
        lastSyncAt: null,
        lastError: state.lastError,
        state: state.connected ? 'idle' : 'reconnecting',
        problem: state.lastError ? `error: ${state.lastError}` : null,
        lastSyncAgeMs: 0,
      });
      return state;
    };

    it('with wait keeps looking at the health after the engine joined a connect under way', async () => {
      const { deps, call, add, tick } = await setup();
      const a = await add();
      await tick();
      deps.mailAccounts.reconnect = { waitMs: 2000, pollMs: 5 };
      const state = joining(deps);
      setTimeout(() => {
        state.connected = true;
      }, 40);
      expect((await call('POST', `/api/accounts/${a.id}/reconnect?wait=1`)).json).toEqual({
        ok: true,
        connection: 'connected',
      });
    });

    it('with wait reports an error the joined connect records later', async () => {
      const { deps, call, add, tick } = await setup();
      const a = await add();
      await tick();
      deps.mailAccounts.reconnect = { waitMs: 2000, pollMs: 5 };
      joining(deps);
      setTimeout(() => {
        void deps.mailAccounts.store.setSyncError(
          a.id,
          'Command failed: AUTHENTICATIONFAILED',
          'auth_failed',
        );
      }, 40);
      expect((await call('POST', `/api/accounts/${a.id}/reconnect?wait=1`)).json).toEqual({
        ok: true,
        connection: 'failed',
        code: 'auth_failed',
        error: 'Command failed: AUTHENTICATIONFAILED',
      });
    });

    it('queues a reconnect asked during a running attempt, and folds further ones into it', async () => {
      const { deps, call, add, tick } = await setup();
      const a = await add();
      await tick();
      deps.mailAccounts.reconnect = { waitMs: 2000, pollMs: 5 };
      const state = joining(deps);
      const path = `/api/accounts/${a.id}/reconnect`;
      expect((await call('POST', path)).json).toEqual({ ok: true });
      await tick();
      expect(state.calls).toBe(1);
      // The first attempt still waits for its connect: these two wait behind it, as one attempt.
      expect((await call('POST', path)).json).toEqual({ ok: true });
      expect((await call('POST', path)).json).toEqual({ ok: true });
      await tick();
      expect(state.calls).toBe(1);
      state.connected = true;
      await tick();
      await tick();
      expect(state.calls).toBe(2);
    });
  });

  describe('aliases', () => {
    it('creates, lists oldest first, updates, and deletes', async () => {
      const { call, add } = await setup();
      const a = await add();
      const base = `/api/accounts/${a.id}/aliases`;
      const one = await call('POST', base, { name: 'Alias', email: 'al@x.co', reply_to: '' });
      expect(one.json).toMatchObject({
        account_id: a.id,
        name: 'Alias',
        email: 'al@x.co',
        reply_to: null,
        signature: null,
      });
      const two = await call('POST', base, {
        name: 'Two',
        email: 'two@x.co',
        reply_to: 'r@x.co',
        signature: '<p>Sig</p>',
      });
      expect(two.json.signature_id).toMatch(/^[0-9a-f-]{36}$/);
      expect((await call('GET', base)).json.map((x: any) => x.id)).toEqual([one.json.id, two.json.id]);
      expect((await call('GET', '/api/accounts')).json[0].aliases).toHaveLength(2);

      const put = await call('PUT', `${base}/${one.json.id}`, { name: 'Renamed', email: 'new@x.co' });
      expect(put.json).toMatchObject({ name: 'Renamed', email: 'new@x.co', reply_to: null });
      const moved = await call('PUT', `${base}/${two.json.id}`, {
        name: 'Two',
        email: 'two@x.co',
        signature: '<p>Else</p>',
      });
      expect([moved.status, moved.json.code]).toEqual([409, 'signature_moved']);
      const same = await call('PUT', `${base}/${two.json.id}`, {
        name: 'Two!',
        email: 'two@x.co',
        signature: two.json.signature,
      });
      expect(same.status).toBe(200);

      expect((await call('DELETE', `${base}/${one.json.id}`)).json).toEqual({ ok: true });
      expect((await call('DELETE', `${base}/${one.json.id}`)).json).toEqual({ error: 'Alias not found' });
    });

    it('validates before checking ownership, and hides aliases of other accounts', async () => {
      const { call, add, other } = await setup();
      const a = await add();
      const base = `/api/accounts/${a.id}/aliases`;
      expect((await call('POST', base, { name: '', email: 'x' }, other)).json).toEqual({
        error: 'Name and email required',
      });
      expect((await call('POST', base, { name: 'a\nb', email: 'x@y.co' }, other)).json).toEqual({
        error: 'Fields cannot contain control characters',
      });
      const al = await call('POST', base, { name: 'A', email: 'a@x.co' });
      expect((await call('PUT', `${base}/${al.json.id}`, { name: 'x', email: 'y' }, other)).json).toEqual({
        error: 'Alias not found',
      });
      expect((await call('DELETE', `${base}/${al.json.id}`, undefined, other)).status).toBe(404);
      // Under another account of the same user: not found either.
      const b = await add({ name: 'B' });
      expect(
        (await call('PUT', `/api/accounts/${b.id}/aliases/${al.json.id}`, { name: 'x', email: 'y' })).status,
      ).toBe(404);
    });
  });

  describe('reindex', () => {
    it('starts one engine reindex and reports alreadyRunning while it runs', async () => {
      const { deps, call, add } = await setup();
      const a = await add();
      let release: () => void = () => {};
      let runs = 0;
      deps.engine.reindex = () => {
        runs++;
        return new Promise<void>((r) => (release = r));
      };
      expect((await call('POST', `/api/accounts/${a.id}/reindex`)).json).toEqual({
        ok: true,
        alreadyRunning: false,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect((await call('POST', `/api/accounts/${a.id}/reindex`)).json).toEqual({
        ok: true,
        alreadyRunning: true,
      });
      expect(runs).toBe(1);
      release();
    });

    it("reports alreadyRunning for the engine's own reindex of a new account (#122) and starts none", async () => {
      const { deps, call, add } = await setup();
      const a = await add();
      let runs = 0;
      deps.engine.reindex = async () => {
        runs++;
      };
      deps.engine.reindexRunning = (id) => id === a.id;
      expect((await call('POST', `/api/accounts/${a.id}/reindex`)).json).toEqual({
        ok: true,
        alreadyRunning: true,
      });
      expect(runs).toBe(0);
    });

    it('is 404 for a disabled account', async () => {
      const { call, add } = await setup();
      const a = await add();
      await call('PUT', `/api/accounts/${a.id}`, { enabled: false });
      expect((await call('POST', `/api/accounts/${a.id}/reindex`)).status).toBe(404);
    });
  });

  describe('autodiscover', () => {
    const dns = (over: Partial<DiscoveryDns> = {}): DiscoveryDns => ({
      resolveSrv: async () => [],
      resolveMx: async () => [],
      resolveTxt: async () => [],
      resolve4: async () => [],
      resolve6: async () => [],
      ...over,
    });

    it('answers from an injected autoconfig document, no network', async () => {
      const { deps, call } = await setup();
      const urls: string[] = [];
      deps.mailAccounts.discoveryDns = dns();
      deps.mailAccounts.fetchText = async (url) => {
        urls.push(url);
        return url.startsWith('https://autoconfig.example.org/')
          ? `<clientConfig><emailProvider id="x">
              <incomingServer type="imap"><hostname>imap.example.org</hostname><port>143</port><socketType>STARTTLS</socketType><authentication>password-cleartext</authentication><username>%EMAILLOCALPART%</username></incomingServer>
              <incomingServer type="imap"><hostname>imap.example.org</hostname><port>993</port><socketType>SSL</socketType><authentication>password-cleartext</authentication><username>%EMAILLOCALPART%</username></incomingServer>
              <outgoingServer type="smtp"><hostname>smtp.example.org</hostname><port>587</port><socketType>STARTTLS</socketType><authentication>password-cleartext</authentication><username>%EMAILADDRESS%</username></outgoingServer>
            </emailProvider></clientConfig>`
          : null;
      };
      const r = await call('POST', '/api/accounts/autodiscover', {
        email: 'Jo@Example.org',
        password: 'ignored',
      });
      expect(r.status).toBe(200);
      expect(r.json).toEqual({
        source: 'autoconfig',
        domain: 'example.org',
        imap: { host: 'imap.example.org', port: 993, tls: 'SSL' },
        smtp: { host: 'smtp.example.org', port: 587, tls: 'STARTTLS' },
        username: 'Jo',
        smtpUsername: 'Jo@example.org',
        oauth: null,
        provider: 'imap',
        oauthAvailable: false,
        signIn: 'password',
        microsoftAccount: null,
        caldavUrl: null,
      });
      expect(urls).toEqual(
        expect.arrayContaining([
          'https://autoconfig.thunderbird.net/v1.1/example.org',
          'https://autoconfig.example.org/mail/config-v1.1.xml',
          'https://example.org/.well-known/autoconfig/mail/config-v1.1.xml',
        ]),
      );
      expect(urls.every((u) => u.startsWith('https://'))).toBe(true);
    });

    it('falls back to a guess, and to Google by MX', async () => {
      const { deps, call } = await setup();
      deps.mailAccounts.fetchText = async () => null;
      deps.mailAccounts.discoveryDns = dns({
        resolve4: async (h) => (h === 'mail.example.net' ? ['203.0.113.9'] : []),
      });
      const guessed = await call('POST', '/api/accounts/autodiscover', { email: 'a@example.net' });
      expect(guessed.json).toMatchObject({
        source: 'guess',
        imap: { host: 'mail.example.net', port: 993, tls: 'SSL' },
        smtp: { host: 'mail.example.net', port: 587, tls: 'STARTTLS' },
        username: 'a@example.net',
        smtpUsername: null,
      });
      deps.mailAccounts.discoveryDns = dns({
        resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }],
      });
      const google = await call('POST', '/api/accounts/autodiscover', { email: 'a@corp.example' });
      expect(google.json).toMatchObject({
        source: 'mx',
        oauth: 'google',
        imap: { host: 'imap.gmail.com' },
        caldavUrl: null,
      });
    });

    it('drops servers the instance could not use', async () => {
      const { deps, call } = await setup();
      deps.mailAccounts.discoveryDns = dns();
      deps.mailAccounts.fetchText = async (url) =>
        url.includes('autoconfig.thunderbird.net')
          ? `<clientConfig><emailProvider id="x">
              <incomingServer type="imap"><hostname>127.0.0.1</hostname><port>993</port><socketType>SSL</socketType></incomingServer>
              <incomingServer type="imap"><hostname>imap.ok.example</hostname><port>143</port><socketType>SSL</socketType></incomingServer>
              <incomingServer type="imap"><hostname>imap.ok.example</hostname><port>993</port><socketType>SSL</socketType><authentication>OAuth2</authentication></incomingServer>
              <incomingServer type="imap"><hostname>imap.ok.example</hostname><port>143</port><socketType>STARTTLS</socketType><authentication>password-cleartext</authentication></incomingServer>
            </emailProvider></clientConfig>`
          : null;
      const r = await call('POST', '/api/accounts/autodiscover', { email: 'a@ok.example' });
      expect(r.json).toMatchObject({
        source: 'ispdb',
        imap: { host: 'imap.ok.example', port: 143, tls: 'STARTTLS' },
      });
    });

    it('rejects bad addresses with 400 and never reads the network', async () => {
      const { call } = await setup();
      for (const email of [
        '',
        '   ',
        'no-at',
        '@x.co',
        'a b@x.co',
        'a@localhost',
        '<a>@x.co',
        `${'a'.repeat(250)}@x.co`,
      ]) {
        const r = await call('POST', '/api/accounts/autodiscover', { email });
        expect([email, r.status, r.json]).toEqual([
          email,
          400,
          { error: 'A valid email address is required' },
        ]);
      }
      expect((await call('POST', '/api/accounts/autodiscover', { email: 5 })).json).toEqual({
        error: 'A valid email address is required',
      });
    });

    it('limits to 20 lookups a minute per user with Retry-After', async () => {
      const { deps, call, other } = await setup();
      deps.mailAccounts.discoveryDns = dns();
      deps.mailAccounts.fetchText = async () => null;
      for (let i = 0; i < 20; i++)
        expect((await call('POST', '/api/accounts/autodiscover', { email: 'a@example.net' })).status).toBe(
          200,
        );
      const r = await call('POST', '/api/accounts/autodiscover', { email: 'a@example.net' });
      expect(r.status).toBe(429);
      expect(r.json).toEqual({ error: 'Too many lookups, try again in a minute' });
      expect(Number(r.res.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(
        (await call('POST', '/api/accounts/autodiscover', { email: 'a@example.net' }, other)).status,
      ).toBe(200);
    });

    describe('the provider of an address (one sign-in screen)', () => {
      const offered = (deps: { oauth?: unknown }, ...which: string[]) => {
        deps.oauth = {
          config: Object.fromEntries(which.map((p) => [p, { clientId: 'id', tenantId: 'common' }])),
        };
      };
      const noNetwork = (deps: Awaited<ReturnType<typeof setup>>['deps']) => {
        deps.mailAccounts.discoveryDns = dns({
          resolveMx: async () => {
            throw new Error('DNS must not be asked');
          },
        });
        deps.mailAccounts.fetchText = async () => {
          throw new Error('the network must not be used');
        };
      };

      it.each([
        ['me@gmail.com', 'google', 'imap.gmail.com'],
        ['me@GoogleMail.com', 'google', 'imap.gmail.com'],
        ['me@outlook.com', 'microsoft', 'outlook.office365.com'],
        ['me@hotmail.fr', 'microsoft', 'outlook.office365.com'],
        ['me@live.com', 'microsoft', 'outlook.office365.com'],
      ])('knows %s without a lookup', async (email, provider, host) => {
        const { deps, call } = await setup();
        noNetwork(deps);
        offered(deps, 'google', 'microsoft');
        const r = await call('POST', '/api/accounts/autodiscover', { email });
        expect(r.status).toBe(200);
        expect(r.json).toMatchObject({
          provider,
          oauth: provider,
          oauthAvailable: true,
          imap: { host, port: 993, tls: 'SSL' },
          username: email.replace(/@googlemail/i, '@googlemail'),
          caldavUrl: null,
        });
      });

      it('finds a Google Workspace domain by its MX', async () => {
        const { deps, call } = await setup();
        deps.mailAccounts.fetchText = async () => null;
        deps.mailAccounts.discoveryDns = dns({
          resolveMx: async () => [{ exchange: 'aspmx.l.google.com.', priority: 1 }],
        });
        offered(deps, 'google');
        const r = await call('POST', '/api/accounts/autodiscover', { email: 'a@corp.example' });
        expect(r.json).toMatchObject({ provider: 'google', oauthAvailable: true, source: 'mx' });
      });

      it('finds a Microsoft 365 domain by its MX, and one behind a filter by its autodiscover CNAME', async () => {
        const { deps, call } = await setup();
        deps.mailAccounts.fetchText = async () => null;
        offered(deps, 'microsoft');
        deps.mailAccounts.discoveryDns = dns({
          resolveMx: async () => [{ exchange: 'corp-example.mail.protection.outlook.com', priority: 0 }],
        });
        const byMx = await call('POST', '/api/accounts/autodiscover', { email: 'a@corp.example' });
        expect(byMx.json).toMatchObject({ provider: 'microsoft', oauthAvailable: true, source: 'mx' });
        deps.mailAccounts.discoveryDns = dns({
          resolveMx: async () => [{ exchange: 'mx.eu.mimecast.example', priority: 0 }],
          resolveCname: async (name) =>
            name === 'autodiscover.filtered.example' ? ['autodiscover.outlook.com'] : [],
        });
        const byCname = await call('POST', '/api/accounts/autodiscover', { email: 'a@filtered.example' });
        expect(byCname.json).toMatchObject({
          provider: 'microsoft',
          oauth: 'microsoft',
          imap: { host: 'outlook.office365.com' },
        });
      });

      it('falls back to a password account with the guessed servers for any other domain', async () => {
        const { deps, call } = await setup();
        deps.mailAccounts.fetchText = async () => null;
        deps.mailAccounts.discoveryDns = dns({
          resolveMx: async () => [{ exchange: 'mx.plain.example', priority: 1 }],
          resolveCname: async () => ['autodiscover.somewhere-else.example'],
        });
        offered(deps, 'google', 'microsoft');
        const r = await call('POST', '/api/accounts/autodiscover', { email: 'a@plain.example' });
        expect(r.json).toMatchObject({
          provider: 'imap',
          oauth: null,
          oauthAvailable: false,
          source: 'guess',
        });
      });

      it('says the provider is detected but its sign-in is not offered on this server', async () => {
        const { deps, call } = await setup();
        noNetwork(deps);
        offered(deps, 'microsoft');
        const google = await call('POST', '/api/accounts/autodiscover', { email: 'me@gmail.com' });
        expect(google.json).toMatchObject({
          provider: 'google',
          oauthAvailable: false,
          imap: { host: 'imap.gmail.com', port: 993, tls: 'SSL' },
          smtp: { host: 'smtp.gmail.com', port: 587, tls: 'STARTTLS' },
        });
        deps.oauth = undefined;
        const none = await call('POST', '/api/accounts/autodiscover', { email: 'me@outlook.com' });
        expect(none.json).toMatchObject({
          provider: 'microsoft',
          oauthAvailable: false,
          signIn: 'unavailable',
        });
      });

      it('does not reach a private host named by a lookalike domain', async () => {
        const { deps, call } = await setup();
        const urls: string[] = [];
        deps.mailAccounts.fetchText = async (url) => {
          urls.push(url);
          return null;
        };
        deps.mailAccounts.discoveryDns = dns({
          resolveMx: async () => [{ exchange: 'aspmx.l.google.com.evil.example', priority: 1 }],
          resolveCname: async () => ['autodiscover.outlook.com.evil.example'],
        });
        const r = await call('POST', '/api/accounts/autodiscover', { email: 'a@gmail.com.evil.example' });
        expect(r.json).toMatchObject({ provider: 'imap' });
        expect(urls.every((u) => u.startsWith('https://'))).toBe(true);
      });
    });

    it('answers 502 when the lookup itself breaks', async () => {
      const { deps, call } = await setup();
      deps.mailAccounts.policy.get = async () => {
        throw new Error('db down');
      };
      const r = await call('POST', '/api/accounts/autodiscover', { email: 'a@example.net' });
      expect(r.status).toBe(502);
    });
  });
});

describe('password storage compatibility', () => {
  // Produced by the old backend's services/encryption.js with ENCRYPTION_KEY = TEST_ENCRYPTION_KEY.
  const OLD = 'enc:v1:46813ecee39db728ede9e611:33d5ae1fc0280eff6ac9ef46f459fb48:55493fc37c953715f9d0a36963';

  it('reads a value written by the old backend', () => {
    expect(decrypt(OLD, TEST_ENCRYPTION_KEY)).toBe('Pässw0rd!old');
  });

  it('writes a value the old algorithm reads: same layout, AES-256-GCM, 12-byte IV, 16-byte tag', async () => {
    const { deps, call, add } = await setup();
    const a = await add({ auth_pass: 'Pässw0rd!old' });
    void call;
    const [, , iv, tag, ct] = (deps.mailAccounts.store.accounts.get(a.id)?.auth_pass ?? '').split(
      ':',
    ) as string[];
    expect([iv?.length, tag?.length]).toEqual([24, 32]);
    // The decryption written independently of @plimail/core, as the old service did it.
    const { createDecipheriv } = await import('node:crypto');
    const d = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(TEST_ENCRYPTION_KEY, 'hex'),
      Buffer.from(iv as string, 'hex'),
    );
    d.setAuthTag(Buffer.from(tag as string, 'hex'));
    expect(Buffer.concat([d.update(Buffer.from(ct as string, 'hex')), d.final()]).toString('utf8')).toBe(
      'Pässw0rd!old',
    );
    // And the reverse: a value made with the old layout by hand reads through core.
    const key = Buffer.from(TEST_ENCRYPTION_KEY, 'hex');
    const nonce = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, nonce);
    const enc = Buffer.concat([c.update('x y z', 'utf8'), c.final()]);
    const manual = `enc:v1:${nonce.toString('hex')}:${c.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
    expect(decrypt(manual, TEST_ENCRYPTION_KEY)).toBe('x y z');
  });
});

describe('accounts.test', () => {
  type Seen = { kind: 'imap' | 'smtp'; target: Record<string, unknown> };
  async function withProber(
    answer: (kind: 'imap' | 'smtp') => Promise<unknown> = async () => ({ ok: true }),
  ) {
    const s = await setup();
    const seen: Seen[] = [];
    s.deps.mailAccounts.prober = {
      imap: async (target) => {
        seen.push({ kind: 'imap', target });
        return answer('imap') as never;
      },
      smtp: async (target) => {
        seen.push({ kind: 'smtp', target });
        return answer('smtp') as never;
      },
      jmap: async () => {
        throw new Error('no JMAP probe for an IMAP account');
      },
    };
    return { ...s, seen };
  }
  const NEW = {
    email_address: 'me@example.org',
    imap_host: 'imap.example.org',
    imap_port: 993,
    smtp_host: 'smtp.example.org',
    smtp_port: 587,
    smtp_tls: 'STARTTLS',
    auth_user: 'me',
    auth_pass: 'typed-secret',
  };

  it('tests IMAP and SMTP without saving anything', async () => {
    const { deps, call, seen } = await withProber();
    const r = await call('POST', '/api/accounts/test', NEW);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, imap: { ok: true }, smtp: { ok: true } });
    expect(deps.mailAccounts.store.accounts.size).toBe(0);
    expect(deps.engine.calls).toEqual([]);
    expect(seen.find((x) => x.kind === 'imap')?.target).toMatchObject({
      host: 'imap.example.org',
      port: 993,
      secure: true,
      user: 'me',
      pass: 'typed-secret',
    });
    expect(seen.find((x) => x.kind === 'smtp')?.target).toMatchObject({
      host: 'smtp.example.org',
      port: 587,
      tls: 'STARTTLS',
      user: 'me',
      pass: 'typed-secret',
    });
  });

  it('reports each failure with its code, smtp null without an SMTP server, never the password', async () => {
    const { call } = await withProber(async (kind) =>
      kind === 'imap'
        ? { ok: false, code: 'auth_failed', error: 'IMAP: [AUTHENTICATIONFAILED] Authentication failed.' }
        : { ok: true },
    );
    const r = await call('POST', '/api/accounts/test', { ...NEW, smtp_host: '' });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      ok: true,
      imap: { ok: false, code: 'auth_failed', error: 'IMAP: [AUTHENTICATIONFAILED] Authentication failed.' },
      smtp: null,
    });
    expect(JSON.stringify(r.json)).not.toContain('typed-secret');
  });

  it('answers a crashed or hung probe as a connection failure', async () => {
    const { deps, call } = await withProber(async (kind) => {
      if (kind === 'imap') throw new Error('boom typed-secret');
      return new Promise(() => {});
    });
    deps.mailAccounts.testTimeoutMs = 10;
    const r = await call('POST', '/api/accounts/test', NEW);
    expect(r.status).toBe(200);
    expect(r.json.imap).toEqual({ ok: false, code: 'connection', error: 'IMAP: the connection test failed' });
    expect(r.json.smtp).toMatchObject({ ok: false, code: 'connection' });
    expect(r.json.smtp.error).toMatch(/^SMTP connection timed out/);
  });

  it('applies the host, port and TLS policy of accounts.create before any connection', async () => {
    const { call, seen } = await withProber();
    const err = async (extra: Record<string, unknown>) => {
      const r = await call('POST', '/api/accounts/test', { ...NEW, ...extra });
      expect(r.status).toBe(400);
      return r.json.error;
    };
    expect(await err({ imap_host: '127.0.0.1' })).toBe(
      'IMAP: Host cannot be a private or reserved IP address',
    );
    expect(await err({ smtp_host: 'localhost' })).toBe('SMTP: Host cannot be a local address');
    expect(await err({ imap_port: 1143 })).toBe('IMAP: Port 1143 is not allowed. Allowed: 143, 993');
    expect(await err({ imap_skip_tls_verify: true })).toBe(
      'Skipping TLS verification is not allowed: admin must enable "Allow insecure TLS"',
    );
    expect(await err({ imap_host: '' })).toBe('IMAP host required');
    expect(await err({ auth_pass: '' })).toBe('Password required');
    expect(await err({ auth_pass: 5 })).toMatch(/^Invalid body/);
    expect(seen).toEqual([]);
  });

  it('never tests a saved account of an unknown protocol as IMAP', async () => {
    const { deps, call, add, seen } = await withProber();
    const acct = await add();
    // a row the old backend stored without checking its protocol
    (deps.mailAccounts.store.accounts.get(acct.id) as { protocol: string }).protocol = 'pop3';
    const r = await call('POST', '/api/accounts/test', { accountId: acct.id });
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: 'Unknown protocol: only imap and jmap accounts can be added' });
    expect(seen).toEqual([]);
  });

  it('reuses the saved passwords of the session user account, only for its own hosts', async () => {
    const { call, add, seen } = await withProber();
    const acct = await add({ smtp_auth_pass: 'smtp-secret' });
    const same = await call('POST', '/api/accounts/test', { accountId: acct.id, smtp_port: 587 });
    expect(same.status).toBe(200);
    expect(seen.map((x) => [x.kind, x.target.host, x.target.pass])).toEqual([
      ['imap', 'imap.example.org', 'secret'],
      ['smtp', 'smtp.example.org', 'smtp-secret'],
    ]);
    for (const change of [
      { smtp_port: 465 },
      { imap_port: 143 },
      { auth_user: 'x' },
      { email_address: 'x@y.co', auth_user: '' },
    ])
      expect((await call('POST', '/api/accounts/test', { accountId: acct.id, ...change })).json.code).toBe(
        'password_required_for_host',
      );
    expect(seen).toHaveLength(2);

    seen.length = 0;
    const moved = await call('POST', '/api/accounts/test', {
      accountId: acct.id,
      imap_host: 'evil.example.net',
    });
    expect(moved.status).toBe(400);
    expect(moved.json.code).toBe('password_required_for_host');
    const smtpMoved = await call('POST', '/api/accounts/test', {
      accountId: acct.id,
      smtp_host: 'evil.example.net',
      auth_pass: 'typed',
    });
    expect(smtpMoved.status).toBe(400);
    expect(smtpMoved.json).toMatchObject({ code: 'password_required_for_host' });
    expect(smtpMoved.json.error).toContain('SMTP password');
    expect(seen).toEqual([]);

    const typed = await call('POST', '/api/accounts/test', {
      accountId: acct.id,
      imap_host: 'other.example.net',
      auth_pass: 'typed',
    });
    expect(typed.status).toBe(200);
    expect(seen.map((x) => [x.kind, x.target.host, x.target.pass])).toEqual([
      ['imap', 'other.example.net', 'typed'],
      ['smtp', 'smtp.example.org', 'smtp-secret'],
    ]);
  });

  it('INV-24: an account of another user is not found and its password never used', async () => {
    const { call, add, other, seen } = await withProber();
    const acct = await add();
    const r = await call('POST', '/api/accounts/test', { accountId: acct.id }, other);
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ error: 'Account not found' });
    const unknown = await call('POST', '/api/accounts/test', { accountId: randomUUID() });
    expect(unknown.status).toBe(404);
    expect(seen).toEqual([]);
  });

  it('is rate limited per user', async () => {
    const { call, other } = await withProber();
    for (let i = 0; i < 10; i++) expect((await call('POST', '/api/accounts/test', NEW)).status).toBe(200);
    const r = await call('POST', '/api/accounts/test', NEW);
    expect(r.status).toBe(429);
    expect(r.res.headers.get('Retry-After')).toMatch(/^\d+$/);
    expect((await call('POST', '/api/accounts/test', NEW, other)).status).toBe(200);
  });

  it('needs a session', async () => {
    const { app } = await setup();
    const res = await app.request('/api/accounts/test', {
      method: 'POST',
      headers: JSON_H,
      body: JSON.stringify(NEW),
    });
    expect(res.status).toBe(401);
  });
});
