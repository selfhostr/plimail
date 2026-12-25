import { netMeter } from '@plimail/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMessage, type HtmlTools, renderRaw } from './compose.ts';
import { type Delivery, deliverAndRecord, sentRowMeta } from './deliver.ts';
import { DeliveryError } from './errors.ts';
import {
  createSmtpTransport,
  SMTP_DISABLED_CODE,
  SMTP_DISABLED_TEXT,
  SmtpDisabledError,
  smtpDisabled,
} from './guard.ts';
import { validateSendInput } from './input.ts';
import { Outbox } from './outbox.ts';
import type { OutgoingMailbox, SendBookkeeping } from './ports.ts';
import { sendWithRetry } from './transport.ts';

// SMTP_DISABLED (specs/api/mail-send.md, "Sending switched off"): each way out of packages/smtp is
// refused before the transport, a test double included, is called.

afterEach(() => vi.unstubAllEnvs());
const off = () => vi.stubEnv('SMTP_DISABLED', '1');

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h };
const identity = { fromName: 'Ana', fromEmail: 'ana@example.test', replyTo: null, signature: null };

function delivery(send: Delivery['send']): Delivery {
  const input = validateSendInput({ accountId: 'a1', to: ['bob@example.org'], subject: 'Hi', body: 'Hello' });
  const built = buildMessage(input, { ...identity, plaintextEmail: false }, html, []);
  return {
    userId: 'u1',
    accountId: 'a1',
    built,
    send,
    serverAutoSaves: false,
    sentMeta: sentRowMeta(built, 'Hello', false),
  };
}

const mailbox: OutgoingMailbox = {
  append: async () => 1,
  findUidByMessageId: async () => null,
  removeIfMessageId: async () => 'removed',
  syncFolder: async () => {},
};
const bookkeeping: SendBookkeeping = {
  sentFolder: async () => 'Sent',
  writeSentRow: async () => {},
  deleteSentDraft: async () => {},
  learnRecipients: async () => {},
};
const deps = { mailbox, bookkeeping, later: () => {} };

/** A transport that records every use: the guard must keep it untouched. */
function spyTransport() {
  const calls: string[] = [];
  const send = vi.fn(async () => {
    calls.push('send');
    return { accepted: ['bob@example.org'], rejected: [] } as never;
  });
  const createTransport = vi.fn(() => {
    calls.push('create');
    return { sendMail: send, close: () => {} };
  });
  return { calls, send, createTransport };
}

describe('smtpDisabled', () => {
  it('fails closed: any value but empty, 0 or false turns sending off', () => {
    for (const v of ['1', 'true', 'yes', 'TRUE', ' 1 '])
      expect(smtpDisabled({ SMTP_DISABLED: v })).toBe(true);
    for (const v of [undefined, '', '0', 'false', 'False'])
      expect(smtpDisabled(v === undefined ? {} : { SMTP_DISABLED: v })).toBe(false);
  });

  it('is read at each call', () => {
    expect(smtpDisabled()).toBe(false);
    off();
    expect(smtpDisabled()).toBe(true);
  });
});

describe('the point of control', () => {
  it('refuses a network transport before nodemailer is called', () => {
    off();
    expect(() => createSmtpTransport({ host: '127.0.0.1', port: 1 })).toThrow(SmtpDisabledError);
  });

  it('still renders raw copies in memory (Sent and Drafts APPENDs)', async () => {
    off();
    const raw = await renderRaw(delivery(async () => ({}) as never).built.mail);
    expect(raw.toString()).toMatch(/^Subject: Hi/m);
  });

  it('sendWithRetry never builds a transport, even an injected one', async () => {
    off();
    const t = spyTransport();
    await expect(
      sendWithRetry(
        {},
        { addresses: ['10.0.0.1'], host: 'smtp', options: {}, createTransport: t.createTransport },
      ),
    ).rejects.toBeInstanceOf(SmtpDisabledError);
    expect(t.calls).toEqual([]);
  });
});

describe('sending paths', () => {
  it('deliverAndRecord: the send function is never called; the error says why', async () => {
    off();
    const t = spyTransport();
    const err = await deliverAndRecord(delivery(t.send), deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeliveryError);
    expect(err).toMatchObject({ publicMessage: SMTP_DISABLED_TEXT, publicCode: SMTP_DISABLED_CODE });
    expect(t.calls).toEqual([]);
  });

  it('a direct send answers 503 smtp_disabled', async () => {
    off();
    const t = spyTransport();
    const outbox = new Outbox(deps);
    const answer = await outbox.send(
      'u1',
      { accountId: 'a1', to: ['bob@example.org'] },
      undefined,
      async () => delivery(t.send),
    );
    expect(answer).toEqual({
      status: 503,
      body: { error: SMTP_DISABLED_TEXT, code: SMTP_DISABLED_CODE },
      saysWhy: true,
    });
    expect(t.calls).toEqual([]);
  });

  it('a held send fails with smtp_disabled at the end of its window or on "send now"', async () => {
    const t = spyTransport();
    const outbox = new Outbox(deps);
    const hold = () =>
      outbox.send('u1', { accountId: 'a1', to: ['bob@example.org'], undoSeconds: 10 }, undefined, async () =>
        delivery(t.send),
      );
    // Held while sending was on, then sending goes off.
    const a = (await hold()).body as { pendingId: string };
    const b = (await hold()).body as { pendingId: string };
    off();
    expect(outbox.held.sendNow('u1', a.pendingId)).toEqual({ started: true, status: 'sending' });
    await outbox.held.flush(1000);
    for (const id of [a.pendingId, b.pendingId]) {
      expect(outbox.held.status('u1', id)).toEqual({
        status: 'failed',
        error: SMTP_DISABLED_TEXT,
        code: SMTP_DISABLED_CODE,
      });
    }
    expect(t.calls).toEqual([]);
  });
});

describe('net meter', () => {
  it('counts one SMTP session per send or verify, even a refused one', async () => {
    netMeter.summary(true);
    const t = createSmtpTransport({ host: '127.0.0.1', port: 1, connectionTimeout: 500 });
    await expect(t.verify()).rejects.toThrow();
    await expect(t.sendMail({ from: 'a@example.test', to: 'b@example.test', text: 'x' })).rejects.toThrow();
    t.close();
    expect(netMeter.summary(true).scopes.smtp).toEqual({ '127.0.0.1': { verify: 1, session: 1 } });
  });
});
