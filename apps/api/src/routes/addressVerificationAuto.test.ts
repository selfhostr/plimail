// The server reads the verification code back from the account's INBOX, verifies, and deletes that one mail.
import { describe, expect, it } from 'vitest';
import type { FakeMailEngine } from '../fakeEngine.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';

const JSON_H = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };

const rawMail = (messageId: string, code: string) =>
  new TextEncoder().encode(
    [
      `Message-ID: <${messageId}>`,
      'From: system@example.org',
      'To: bob@example.org',
      'Subject: Your Plimail verification code',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Someone asked to use bob@example.org in Plimail.',
      '',
      `Code: ${code}`,
      '',
    ].join('\r\n'),
  );

async function setup(attempts = 3) {
  const deps = createTestDeps();
  const runs: Promise<unknown>[] = [];
  const looks = { n: 0, onLook: (_n: number) => {} };
  deps.mailAccounts.autoVerify = {
    attempts,
    pollMs: 1,
    sleep: async () => {
      looks.n++;
      looks.onLook(looks.n);
    },
    track: (p) => runs.push(p),
  };
  const { app } = createTestApp(deps);
  deps.users.add('u1');
  const cookie = await loginCookie(deps, { userId: 'u1' });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { ...JSON_H, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const created = await call('POST', '/api/accounts', {
    name: 'Work',
    email_address: 'bob@example.org',
    imap_host: 'imap.example.org',
    smtp_host: 'smtp.example.org',
    auth_user: 'me',
    auth_pass: 'secret',
  });
  const id = created.json.id as string;
  const engine = deps.engine as FakeMailEngine;
  const sentMail = () => deps.auth.mailer.sent.at(-1) as { messageId?: string; text: string };
  const code = () => /Code: (\d{8})/.exec(sentMail().text)?.[1] as string;
  const settle = () => Promise.all(runs);
  return { deps, call, id, engine, sentMail, code, settle, looks };
}

describe('address verification read back from the INBOX', () => {
  it('sends the mail under a Message-ID, verifies from the INBOX copy and deletes only that mail', async () => {
    const { call, id, engine, sentMail, code, settle, looks } = await setup();
    const other = engine.seed(id, 'INBOX', {
      messageId: 'someone-else@example.net',
      raw: rawMail('x', '00000000'),
    });
    // Mail with the same code but another Message-ID is not ours either.
    const lookalike = engine.seed(id, 'INBOX', {
      messageId: 'plimail-verify-fake@verify.invalid',
      raw: rawMail('f', '11111111'),
    });
    looks.onLook = (n) => {
      if (n === 1) {
        engine.seed(id, 'INBOX', {
          messageId: sentMail().messageId as string,
          raw: rawMail(sentMail().messageId as string, code()),
        });
      }
    };
    expect((await call('POST', `/api/accounts/${id}/verification`)).status).toBe(200);
    expect(sentMail().messageId).toMatch(/^plimail-verify-[0-9a-f]{32}@/);
    await settle();
    expect((await call('GET', '/api/accounts')).json[0].verified).toBe(true);
    const left = engine.messages(id, 'INBOX').map((m) => m.uid);
    expect(left).toEqual([other, lookalike]);
    const removed = engine.calls.filter((c) => c.method === 'remove');
    expect(removed).toHaveLength(1);
  });

  it('leaves the manual code in place when the mail never shows up, and does not delete anything', async () => {
    const { call, id, engine, code, settle } = await setup();
    const keep = engine.seed(id, 'INBOX', {
      messageId: 'someone-else@example.net',
      raw: rawMail('x', '00000000'),
    });
    await call('POST', `/api/accounts/${id}/verification`);
    await settle();
    expect((await call('GET', '/api/accounts')).json[0].verified).toBe(false);
    expect(engine.messages(id, 'INBOX').map((m) => m.uid)).toEqual([keep]);
    expect(engine.calls.some((c) => c.method === 'remove')).toBe(false);
    const ok = await call('POST', `/api/accounts/${id}/verification/confirm`, { code: code() });
    expect(ok.json).toEqual({ verified: true });
  });

  it('does not verify, nor delete, a mail carrying another code', async () => {
    const { call, id, engine, sentMail, settle, looks } = await setup();
    looks.onLook = (n) => {
      if (n === 1)
        engine.seed(id, 'INBOX', {
          messageId: sentMail().messageId as string,
          raw: rawMail('m', '99999999'),
        });
    };
    await call('POST', `/api/accounts/${id}/verification`);
    await settle();
    expect((await call('GET', '/api/accounts')).json[0].verified).toBe(false);
    expect(engine.messages(id, 'INBOX')).toHaveLength(1);
    expect(engine.calls.some((c) => c.method === 'remove')).toBe(false);
  });

  it('is off with attempts 0: the engine is never asked', async () => {
    const { call, id, engine, settle } = await setup(0);
    await call('POST', `/api/accounts/${id}/verification`);
    await settle();
    expect(engine.calls.some((c) => c.method === 'findUidByMessageId')).toBe(false);
  });
});
