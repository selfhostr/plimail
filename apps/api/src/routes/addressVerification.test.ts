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
  const lastCode = () => /code: (\d{8})/.exec(mailer.sent.at(-1)?.text ?? '')?.[1] as string;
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
    // To the address that will be proven, in the form addresses are compared in.
    expect(mailer.sent[0]).toMatchObject({ to: 'bob@example.org' });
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

  it('limits sends per user and address, per user and per address, across removed and re-added accounts', async () => {
    const { add, call, other, mailer } = await setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    const send = (id: string, as?: string) => call('POST', `/api/accounts/${id}/verification`, undefined, as);
    const first = await add();
    expect((await send(first.id)).status).toBe(200);
    const soon = await send(first.id);
    expect([soon.status, soon.json.code]).toEqual([429, 'verification_rate_limited']);
    expect(Number(soon.res.headers.get('retry-after'))).toBeGreaterThan(0);
    // Removing the account and adding it again starts no new budget.
    expect((await call('DELETE', `/api/accounts/${first.id}`)).status).toBe(200);
    const again = await add();
    expect((await send(again.id)).status).toBe(429);
    // Five an hour to one address, whoever asks.
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(Date.now() + 61_000);
      expect((await send(again.id)).status).toBe(200);
    }
    vi.setSystemTime(Date.now() + 61_000);
    const theirs = await add('bob@example.org', other);
    expect((await send(theirs.id, other)).status).toBe(429);
    expect(mailer.sent).toHaveLength(5);
    // Ten an hour per user, whatever the addresses.
    for (let i = 0; i < 5; i++) {
      const acc = await add(`n${i}@example.org`);
      expect((await send(acc.id)).status).toBe(200);
    }
    const eleventh = await add('n9@example.org');
    expect((await send(eleventh.id)).status).toBe(429);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect((await send(eleventh.id)).status).toBe(200);
  });

  it('caps sends for the whole instance and per client address', async () => {
    const { add, call, store, deps } = await setup();
    const send = (id: string, as?: string) => call('POST', `/api/accounts/${id}/verification`, undefined, as);
    // 200 codes an hour by anyone: the next one waits, whoever asks and to whatever address
    for (let i = 0; i < 200; i++)
      await store.reserveVerificationSend(`x${i}`, `x${i}@example.org`, new Date());
    const acc = await add('fresh@example.org');
    const over = await send(acc.id);
    expect([over.status, over.json.code]).toEqual([429, 'verification_rate_limited']);
    store.verificationSends.clear();
    // 30 an hour from one client address, across users
    const users = Array.from({ length: 4 }, (_, i) => `ip${i}`);
    let sent = 0;
    for (const u of users) {
      deps.users.add(u);
      const cookie = await loginCookie(deps, { userId: u });
      for (let i = 0; i < 8; i++) {
        const a = await add(`${u}-${i}@example.org`, cookie);
        const r = await send(a.id, cookie);
        if (r.status === 200) sent++;
        else expect([r.status, r.json.code]).toEqual([429, 'verification_rate_limited']);
      }
    }
    expect(sent).toBe(30);
  });

  it('a refused send is not counted, a 503 neither', async () => {
    const { add, call, mailer } = await setup();
    const acc = await add();
    mailer.fail = true;
    expect((await call('POST', `/api/accounts/${acc.id}/verification`)).status).toBe(503);
    mailer.fail = false;
    expect((await call('POST', `/api/accounts/${acc.id}/verification`)).status).toBe(200);
  });

  it('holds the try limit under parallel requests: 40 wrong codes and the right one', async () => {
    const { add, call, lastCode, store } = await setup();
    for (let round = 0; round < 3; round++) {
      const acc = await add(`p${round}@example.org`);
      await call('POST', `/api/accounts/${acc.id}/verification`);
      const right = lastCode();
      const wrong = right === '00000000' ? '11111111' : '00000000';
      const bodies = [...Array.from({ length: 40 }, () => wrong), right];
      // The right code at a different place each round.
      bodies.splice(40, 1);
      bodies.splice(round * 15, 0, right);
      const answers = await Promise.all(
        bodies.map((code) => call('POST', `/api/accounts/${acc.id}/verification/confirm`, { code })),
      );
      const statuses = answers.map((r) => r.status);
      // At most MAX_ATTEMPTS codes were compared: at most MAX_ATTEMPTS - 1 wrong ones answered 400, the
      // others 429 or 409 (no try left), or 200 once the right one had verified the address.
      expect(statuses.filter((x) => x === 400).length).toBeLessThanOrEqual(MAX_ATTEMPTS - 1);
      const rightAnswer = answers[bodies.indexOf(right)];
      if (rightAnswer?.status !== 200) expect(statuses).not.toContain(200);
      const verified = (await call('GET', '/api/accounts')).json.find(
        (a: { id: string }) => a.id === acc.id,
      ).verified;
      // What the API said is what is stored.
      expect(verified).toBe(rightAnswer?.status === 200);
      const row = store.verifications.get(acc.id);
      expect(row?.attempts ?? 0).toBeLessThanOrEqual(MAX_ATTEMPTS);
    }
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
