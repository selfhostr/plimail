// accounts.sendVerification and accounts.confirmVerification (specs/api/accounts.md#address-verification).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_ATTEMPTS } from '../accounts/addressVerification.ts';
import type { MemoryAccountStore } from '../accounts/memoryStore.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';

const JSON_H = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };

afterEach(() => vi.useRealTimers());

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
  const add = async (email = 'Bob@Example.org', as = cookie) => {
    const r = await call(
      'POST',
      '/api/accounts',
      {
        name: 'Work',
        email_address: email,
        imap_host: 'imap.example.org',
        smtp_host: 'smtp.attacker.example',
        auth_user: 'me',
        auth_pass: 'secret',
      },
      as,
    );
    expect(r.status).toBe(200);
    return r.json as { id: string; verified: boolean };
  };
  const mailer = deps.auth.mailer;
  const store = deps.mailAccounts.store as MemoryAccountStore;
  /** The code of the last mail the system email sent. */
  const lastCode = () => /Code: (\d{8})/.exec(mailer.sent.at(-1)?.text ?? '')?.[1] as string;
  return { deps, call, add, mailer, store, cookie, other, lastCode };
}

describe('address verification', () => {
  it('starts unverified, whatever the account claims, and lists it so', async () => {
    const { add, call } = await setup();
    const acc = await add();
    expect(acc.verified).toBe(false);
    expect((await call('GET', '/api/accounts')).json[0].verified).toBe(false);
  });

  it('sends a code through the system email only, and a right code verifies the address', async () => {
    const { add, call, mailer, lastCode } = await setup();
    const acc = await add();
    const sent = await call('POST', `/api/accounts/${acc.id}/verification`);
    expect(sent.status).toBe(200);
    expect(sent.json).toMatchObject({ sent: true });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: 'Bob@Example.org' });
    // Never the fallback through the user's own account (its SMTP server would see the code).
    expect(mailer.sent[0]?.opts).toBeUndefined();
    const code = lastCode();
    expect(code).toMatch(/^\d{8}$/);
    const ok = await call('POST', `/api/accounts/${acc.id}/verification/confirm`, {
      code: `${code.slice(0, 4)} ${code.slice(4)}`,
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ verified: true });
    expect((await call('GET', '/api/accounts')).json[0].verified).toBe(true);
    expect((await call('PUT', `/api/accounts/${acc.id}`, { name: 'Renamed' })).json.verified).toBe(true);
    // Again: still fine, and a new send is refused.
    expect((await call('POST', `/api/accounts/${acc.id}/verification/confirm`, { code: '0' })).status).toBe(
      200,
    );
    const again = await call('POST', `/api/accounts/${acc.id}/verification`);
    expect([again.status, again.json.code]).toEqual([409, 'already_verified']);
  });

  it('never stores the code itself', async () => {
    const { add, call, store, lastCode } = await setup();
    const acc = await add();
    await call('POST', `/api/accounts/${acc.id}/verification`);
    const row = store.verifications.get(acc.id);
    expect(row?.address).toBe('bob@example.org');
    expect(JSON.stringify(row)).not.toContain(lastCode());
  });

  it('counts wrong codes and drops the pending code after the last try', async () => {
    const { add, call, lastCode } = await setup();
    const acc = await add();
    await call('POST', `/api/accounts/${acc.id}/verification`);
    const right = lastCode();
    const wrong = right === '00000000' ? '11111111' : '00000000';
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      const r = await call('POST', `/api/accounts/${acc.id}/verification/confirm`, { code: wrong });
      expect([r.status, r.json.code, r.json.attempts_left]).toEqual([
        400,
        'verification_code_invalid',
        MAX_ATTEMPTS - i,
      ]);
    }
    const last = await call('POST', `/api/accounts/${acc.id}/verification/confirm`, { code: wrong });
    expect([last.status, last.json.code]).toEqual([429, 'verification_attempts']);
    const late = await call('POST', `/api/accounts/${acc.id}/verification/confirm`, { code: right });
    expect([late.status, late.json.code]).toEqual([409, 'verification_not_pending']);
    expect((await call('GET', '/api/accounts')).json[0].verified).toBe(false);
  });

  it('refuses an expired code and a confirm with nothing sent', async () => {
    const { add, call, lastCode } = await setup();
    const acc = await add();
    const none = await call('POST', `/api/accounts/${acc.id}/verification/confirm`, { code: '12345678' });
    expect([none.status, none.json.code]).toEqual([409, 'verification_not_pending']);
    vi.useFakeTimers({ toFake: ['Date'] });
    await call('POST', `/api/accounts/${acc.id}/verification`);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    const r = await call('POST', `/api/accounts/${acc.id}/verification/confirm`, { code: lastCode() });
    expect([r.status, r.json.code]).toEqual([409, 'verification_not_pending']);
  });

  it('limits sends to one a minute and five an hour', async () => {
    const { add, call } = await setup();
    const acc = await add();
    vi.useFakeTimers({ toFake: ['Date'] });
    expect((await call('POST', `/api/accounts/${acc.id}/verification`)).status).toBe(200);
    const soon = await call('POST', `/api/accounts/${acc.id}/verification`);
    expect([soon.status, soon.json.code]).toEqual([429, 'verification_rate_limited']);
    expect(Number(soon.res.headers.get('retry-after'))).toBeGreaterThan(0);
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(Date.now() + 61_000);
      expect((await call('POST', `/api/accounts/${acc.id}/verification`)).status).toBe(200);
    }
    vi.setSystemTime(Date.now() + 61_000);
    expect((await call('POST', `/api/accounts/${acc.id}/verification`)).status).toBe(429);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect((await call('POST', `/api/accounts/${acc.id}/verification`)).status).toBe(200);
  });

  it('answers 503 without the system email and 502 when its server refuses', async () => {
    const { add, call, mailer } = await setup();
    const acc = await add();
    mailer.fail = true;
    const off = await call('POST', `/api/accounts/${acc.id}/verification`);
    expect([off.status, off.json.code]).toEqual([503, 'system_email_unavailable']);
    mailer.fail = '550 relay denied';
    const refused = await call('POST', `/api/accounts/${acc.id}/verification`);
    expect([refused.status, refused.json.code]).toEqual([502, 'verification_send_failed']);
  });

  it("is per user: another user's account is not found, and a code of one account does not verify another", async () => {
    const { add, call, other, lastCode } = await setup();
    const mine = await add();
    expect((await call('POST', `/api/accounts/${mine.id}/verification`, undefined, other)).status).toBe(404);
    expect(
      (await call('POST', `/api/accounts/${mine.id}/verification/confirm`, { code: '12345678' }, other))
        .status,
    ).toBe(404);
    const theirs = await add('bob@example.org', other);
    await call('POST', `/api/accounts/${theirs.id}/verification`, undefined, other);
    const theirCode = lastCode();
    await call('POST', `/api/accounts/${mine.id}/verification`);
    const r = await call('POST', `/api/accounts/${mine.id}/verification/confirm`, { code: theirCode });
    if (theirCode !== lastCode()) expect(r.status).toBe(400);
  });

  it('refuses an account whose address is not a single address', async () => {
    const { add, call } = await setup();
    const acc = await add('not an address');
    const r = await call('POST', `/api/accounts/${acc.id}/verification`);
    expect([r.status, r.json.code]).toEqual([400, 'invalid_address']);
  });
});
