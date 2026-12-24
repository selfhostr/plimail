// The server sends a verification code when an account is added, reads it back from the account's mailbox,
// verifies, and deletes that one mail.

import { EventBus } from '@plimail/core';
import { renderTransport } from '@plimail/smtp';
import { describe, expect, it } from 'vitest';
import { VerificationMails } from '../accounts/verificationMails.ts';
import type { SystemMail } from '../auth/mailer.ts';
import type { FakeMailEngine } from '../fakeEngine.ts';
import { startBusPush } from '../push/notifier.ts';
import { createTestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';
import { muteAwareMapper } from '../ws/mapEvent.ts';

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

type Options = {
  /** Looks of the first phase; then those of the second. */
  looks?: number;
  lateLooks?: number;
  /** Where to put the account: the address code is sent when it is added. */
  before?: (deps: ReturnType<typeof createTestDeps>) => void;
  /** What the browser asks for. */
  accept?: string;
};

async function setup({ looks: first = 3, lateLooks = 0, before, accept }: Options = {}) {
  const deps = createTestDeps();
  const runs: Promise<unknown>[] = [];
  const engine = deps.engine as FakeMailEngine;
  const looks = { n: 0, onLook: async (_n: number) => {} };
  deps.mailAccounts.autoVerify = {
    // 1 ms and 2 ms only tell the phases apart; the wait for the connection sleeps 500.
    delaysMs: Array.from({ length: first }, () => 1),
    lateDelaysMs: Array.from({ length: lateLooks }, () => 2),
    sleep: async (ms) => {
      if (ms > 2) return;
      looks.n++;
      await looks.onLook(looks.n);
    },
    track: (p) => runs.push(p),
  };
  before?.(deps);
  const { app } = createTestApp(deps);
  deps.users.add('u1');
  const cookie = await loginCookie(deps, { userId: 'u1' });
  const frames: Array<{ type: string; accountId?: string }> = [];
  deps.hub.send = (_u, event) => void frames.push(event as never);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { ...JSON_H, cookie, ...(accept ? { 'accept-language': accept } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const add = (over: Record<string, unknown> = {}) =>
    call('POST', '/api/accounts', {
      name: 'Work',
      email_address: 'bob@example.org',
      imap_host: 'imap.example.org',
      smtp_host: 'smtp.example.org',
      auth_user: 'me',
      auth_pass: 'secret',
      ...over,
    });
  const sent = deps.auth.mailer.sent as SystemMail[];
  const codeOf = (i: number) => /code: (\d{8})/.exec(sent.at(i)?.text ?? '')?.[1] as string;
  const arrive = (id: string, folder = 'INBOX', i = -1) =>
    engine.seed(id, folder, {
      messageId: sent.at(i)?.messageId as string,
      raw: rawMail(sent.at(i)?.messageId as string, codeOf(i)),
    });
  /** Every background run, those a run starts included. */
  const settle = async () => {
    for (let n = -1; n !== runs.length; ) {
      n = runs.length;
      await Promise.all(runs);
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const account = async (id: string) =>
    (await call('GET', '/api/accounts')).json.find((x: { id: string }) => x.id === id);
  const removed = () => engine.calls.filter((c) => c.method === 'remove');
  return { deps, call, add, engine, sent, codeOf, arrive, settle, looks, account, removed, frames };
}

describe('address verification on its own', () => {
  it.each([
    ['fr', 'Votre code de vérification Plimail'],
    ['en', 'Your Plimail verification code'],
    ['de', 'Ihr Bestätigungscode für Plimail'],
    ['it', 'Il tuo codice di verifica Plimail'],
  ])('writes in the language of the browser (%s) and reads its own mail back', async (accept, subject) => {
    const t = await setup({ accept });
    t.looks.onLook = async (n) => {
      if (n !== 1) return;
      const id = [...t.deps.mailAccounts.store.accounts.keys()][0] as string;
      const mail = t.sent[0] as SystemMail;
      const { message } = await renderTransport().sendMail({
        from: 'system@example.org',
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        messageId: `<${mail.messageId}>`,
      });
      t.engine.seed(id, 'INBOX', { messageId: mail.messageId as string, raw: message });
    };
    const { json } = await t.add();
    await t.settle();
    expect(t.sent[0]?.subject.replace(/\u00a0/g, ' ')).toMatch(new RegExp(`^${subject} ?: \\d{8}$`));
    expect((await t.account(json.id)).verified).toBe(true);
    expect(t.engine.messages(json.id, 'INBOX')).toHaveLength(0);
  });

  it('starts when an account is added: the answer does not wait, and only that mail is deleted', async () => {
    const t = await setup();
    let others: number[] = [];
    t.looks.onLook = async (n) => {
      const id = [...t.deps.mailAccounts.store.accounts.keys()][0] as string;
      if (n === 1) {
        expect((await t.account(id)).verification).toBe('checking');
        others = [
          t.engine.seed(id, 'INBOX', { messageId: 'someone@example.net', raw: rawMail('x', '00000000') }),
          // Another Message-ID is not ours, whatever its code.
          t.engine.seed(id, 'INBOX', {
            messageId: 'plimail-verify-fake@verify.invalid',
            raw: rawMail('f', t.codeOf(-1)),
          }),
        ];
      }
      if (n === 2) t.arrive(id);
    };
    const made = await t.add();
    expect(made.status).toBe(200);
    expect(made.json.verified).toBe(false);
    await t.settle();
    const id = made.json.id as string;
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.messageId).toMatch(/^plimail-verify-[0-9a-f]{32}@/);
    expect(await t.account(id)).toMatchObject({ verified: true, verification: null });
    expect(t.engine.messages(id, 'INBOX').map((m) => m.uid)).toEqual(others);
    expect(t.removed()).toHaveLength(1);
    // The open pages hear of it at once.
    expect(t.frames.at(-1)).toEqual({ type: 'accounts_changed', kind: 'mail' });
    // Never the event that says an error is over: a real one would leave the screen.
    expect(t.frames.filter((f) => f.type === 'account_connected')).toEqual([]);
  });

  it('sends nothing without a system email, and the account is added all the same', async () => {
    const t = await setup({
      before: (deps) => {
        deps.auth.mailer.fail = true;
      },
    });
    const { status, json } = await t.add();
    expect(status).toBe(200);
    await t.settle();
    expect(await t.account(json.id)).toMatchObject({ verified: false, verification: null });
    expect(t.deps.mailAccounts.store.verificationSends.size).toBe(0);
  });

  it('sends nothing for an account the server refuses, then once its password is corrected', async () => {
    const t = await setup();
    const start = t.engine.start.bind(t.engine);
    t.engine.start = async (id) => t.engine.fail(id, 'authentication failed');
    const { json } = await t.add();
    await t.settle();
    expect(t.sent).toHaveLength(0);
    t.engine.start = start;
    t.looks.onLook = async (n) => {
      if (n === 1) t.arrive(json.id);
    };
    expect((await t.call('PUT', `/api/accounts/${json.id}`, { auth_pass: 'right' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    await t.settle();
    expect(t.sent).toHaveLength(1);
    expect((await t.account(json.id)).verified).toBe(true);
  });

  it('respects the send limits: the same address added twice gets one mail', async () => {
    const t = await setup();
    await t.add();
    await t.settle();
    expect((await t.add()).status).toBe(200);
    await t.settle();
    expect(t.sent).toHaveLength(1);
  });

  it('offers the code only once it was not found, and a late mail still verifies', async () => {
    const t = await setup({ looks: 3, lateLooks: 2 });
    const seen: unknown[] = [];
    t.looks.onLook = async (n) => {
      const id = [...t.deps.mailAccounts.store.accounts.keys()][0] as string;
      seen.push((await t.account(id)).verification);
      if (n === 5) t.arrive(id);
    };
    const { json } = await t.add();
    await t.settle();
    expect(seen).toEqual(['checking', 'checking', 'checking', 'code', 'code']);
    expect((await t.account(json.id)).verified).toBe(true);
    expect(t.engine.messages(json.id, 'INBOX')).toHaveLength(0);
  });

  it('sending again does not lose the first mail: it verifies, and both are deleted', async () => {
    const t = await setup({ looks: 2, lateLooks: 3 });
    t.looks.onLook = async (n) => {
      const id = [...t.deps.mailAccounts.store.accounts.keys()][0] as string;
      if (n === 3) {
        // Past the limit of one a minute.
        for (const s of t.deps.mailAccounts.store.verificationSends.values()) s.at -= 61_000;
        expect((await t.call('POST', `/api/accounts/${id}/verification`)).status).toBe(200);
      }
      if (n === 4) t.arrive(id, 'INBOX', 0);
      if (n === 6) t.arrive(id, 'INBOX', 1);
    };
    const { json } = await t.add();
    await t.settle();
    expect(t.sent).toHaveLength(2);
    expect((await t.account(json.id)).verified).toBe(true);
    expect(t.engine.messages(json.id, 'INBOX')).toHaveLength(0);
    expect(t.removed()).toHaveLength(2);
  });

  it('deletes the mail that comes after the user typed the code', async () => {
    const t = await setup({ looks: 1, lateLooks: 2 });
    t.looks.onLook = async (n) => {
      if (n !== 2) return;
      const id = [...t.deps.mailAccounts.store.accounts.keys()][0] as string;
      const ok = await t.call('POST', `/api/accounts/${id}/verification/confirm`, { code: t.codeOf(-1) });
      expect(ok.json).toEqual({ verified: true });
      t.arrive(id);
    };
    const { json } = await t.add();
    await t.settle();
    expect((await t.account(json.id)).verified).toBe(true);
    expect(t.engine.messages(json.id, 'INBOX')).toHaveLength(0);
  });

  it('leaves the code to type when the mail never shows up, and does not delete anything', async () => {
    const t = await setup();
    const { json } = await t.add();
    const keep = t.engine.seed(json.id, 'INBOX', {
      messageId: 'someone-else@example.net',
      raw: rawMail('x', '00000000'),
    });
    await t.settle();
    expect(await t.account(json.id)).toMatchObject({ verified: false, verification: 'code' });
    expect(t.engine.messages(json.id, 'INBOX').map((m) => m.uid)).toEqual([keep]);
    expect(t.removed()).toHaveLength(0);
    const ok = await t.call('POST', `/api/accounts/${json.id}/verification/confirm`, { code: t.codeOf(-1) });
    expect(ok.json).toEqual({ verified: true });
  });

  it('does not verify, nor delete, a mail carrying another code', async () => {
    const t = await setup();
    t.looks.onLook = async (n) => {
      const id = [...t.deps.mailAccounts.store.accounts.keys()][0] as string;
      if (n === 1)
        t.engine.seed(id, 'INBOX', {
          messageId: t.sent[0]?.messageId as string,
          raw: rawMail('m', '99999999'),
        });
    };
    const { json } = await t.add();
    await t.settle();
    expect((await t.account(json.id)).verified).toBe(false);
    expect(t.engine.messages(json.id, 'INBOX')).toHaveLength(1);
    expect(t.removed()).toHaveLength(0);
  });

  it('is off without looks: nothing is sent on adding, a code sent on request is typed', async () => {
    const t = await setup({ looks: 0 });
    const { json } = await t.add();
    await t.settle();
    expect(t.sent).toHaveLength(0);
    await t.call('POST', `/api/accounts/${json.id}/verification`);
    await t.settle();
    expect((await t.account(json.id)).verification).toBe('code');
    expect(t.engine.calls.some((c) => c.method === 'findUidByMessageId')).toBe(false);
  });
});

describe('the verification mail alerts nobody', () => {
  const preview = (id: string, subject: string) => ({
    id,
    accountId: 'a1',
    folder: 'INBOX',
    subject,
    fromName: null,
    fromEmail: 'system@example.org',
  });
  const event = (messages: ReturnType<typeof preview>[], accountId = 'a1') => ({
    type: 'new_messages' as const,
    accountId,
    folder: 'INBOX',
    messages,
    count: messages.length,
    alertMessages: messages,
    alertCount: messages.length,
  });
  const ours = preview('m1', 'Your Plimail verification code: 12345678');
  const other = preview('m2', 'Your Plimail verification code: 87654321');

  it('takes out that mail only, for that account only, and forgets it', () => {
    const mails = new VerificationMails();
    mails.expect('a1', ours.subject);
    expect(mails.quiet(event([ours]))).toMatchObject({ alertMessages: [], alertCount: 0, count: 1 });
    expect(mails.quiet(event([ours, other]))).toMatchObject({ alertMessages: [other], alertCount: 1 });
    expect(mails.quiet(event([ours, other]), { pushes: true })).toMatchObject({
      messages: [other],
      count: 1,
    });
    expect(mails.quiet(event([ours], 'a2')).alertCount).toBe(1);
    expect(mails.quiet(event([ours]), {}, Date.now() + 3 * 3_600_000).alertCount).toBe(1);
  });

  it('is held back from the web alerts and from the pushes', async () => {
    const mails = new VerificationMails();
    mails.expect('a1', ours.subject);
    const map = muteAwareMapper(
      { find: async () => ({ notifications_muted: false }) as never },
      undefined,
      mails,
    );
    expect(await map('u1', event([ours, other]))).toMatchObject({ alertMessages: [other], alertCount: 1 });
    const pushed: unknown[] = [];
    const bus = new EventBus();
    startBusPush({
      bus,
      log: { warn() {}, error() {} },
      env: {},
      verificationMails: () => mails,
      notifier: {
        select: async (_u: string, _a: string, messages: unknown[]) => {
          pushed.push(messages);
          return null;
        },
        deliver: async () => {},
      } as never,
    });
    bus.publish('u1', event([ours]));
    bus.publish('u1', event([ours, other]));
    expect(pushed).toEqual([[other]]);
  });
});

describe('admin.verifyAllAddresses', () => {
  it('mails a code to each account not verified yet, one run at a time, and only for an admin', async () => {
    const t = await setup({ looks: 1 });
    const { json } = await t.add();
    await t.settle();
    const path = '/api/admin/accounts/verify-addresses';
    expect((await t.call('POST', path)).status).toBe(403);
    t.deps.users.add('u1', true);
    const pg = await createTestDb();
    try {
      // The list of the accounts is read from the database, each account from the store.
      const [user] = (
        await pg.pool.query("INSERT INTO users (username, password_hash) VALUES ('bob', 'x') RETURNING id")
      ).rows;
      await pg.pool.query(
        "INSERT INTO email_accounts (id, user_id, name, email_address, protocol) VALUES ($1, $2, 'Work', 'bob@example.org', 'imap')",
        [json.id, user.id],
      );
      const account = await t.deps.mailAccounts.store.find('u1', json.id);
      const { find } = t.deps.mailAccounts.store;
      t.deps.mailAccounts.store.find = async (userId, id) =>
        userId === user.id && id === json.id ? account : find.call(t.deps.mailAccounts.store, userId, id);
      t.deps.db = pg.db;
      const before = t.sent.length;
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      t.looks.onLook = () => held;
      expect(await t.call('POST', path)).toEqual({ status: 200, json: { started: true, accounts: 1 } });
      expect(await t.call('POST', path)).toMatchObject({
        status: 409,
        json: { code: 'verification_run_active' },
      });
      release();
      await t.settle();
      expect(t.sent).toHaveLength(before + 1);
      expect((await t.call('POST', path)).status).toBe(200);
      await t.settle();
    } finally {
      await pg.close();
    }
  });
});
