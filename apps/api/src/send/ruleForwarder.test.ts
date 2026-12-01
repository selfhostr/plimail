import { randomUUID } from 'node:crypto';
import { newMessageId, renderRaw } from '@plimail/smtp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemorySendStore } from './memoryStore.ts';
import { createRuleForwarder, loopToken, receivedLoopTokens } from './ruleForwarder.ts';
import type { AccountRow } from './store.ts';

const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const USER = 'user-1';
const ACCOUNT = randomUUID();

const account = {
  id: ACCOUNT,
  user_id: USER,
  name: 'Work',
  sender_name: 'Ana Test',
  email_address: 'ana@example.test',
} as AccountRow;

async function rawMessage(extra: Record<string, unknown> = {}) {
  return renderRaw({
    messageId: newMessageId('bob@example.org'),
    from: { name: 'Bob', address: 'bob@example.org' },
    to: 'ana@example.test',
    subject: 'Invoice <3>',
    text: 'Hello Ana',
    html: '<p onclick="x()">Hello <b>Ana</b></p><script>alert(1)</script>',
    attachments: [{ filename: 'a.txt', content: Buffer.from('file body'), contentType: 'text/plain' }],
    ...extra,
  });
}

function setup(raw: Buffer | null) {
  const store = new MemorySendStore(() => USER);
  const message = store.addMessage(ACCOUNT);
  const sent: Array<Record<string, unknown>> = [];
  const smtp = vi.fn(async (_a: AccountRow) => async (mail: Record<string, unknown>) => {
    sent.push(mail);
    return { rejected: [] } as never;
  });
  const fetchRaw = vi.fn(async () => {
    if (!raw) throw new Error('gone');
    return raw;
  });
  const fetchPart = vi.fn(async (_ref: unknown, partId: string) => ({
    data: Buffer.from(`part ${partId}`),
    contentType: 'text/plain',
  }));
  const forward = createRuleForwarder({
    store: {
      account: async (u, id) => (u === USER && id === ACCOUNT ? account : null),
      message: (u, id) => store.message(u, id),
    },
    ownerOf: async (id) => (id === ACCOUNT ? USER : null),
    mailbox: { fetchRaw, fetchPart } as never,
    smtp: smtp as never,
    key: KEY,
  });
  const req = {
    accountId: ACCOUNT,
    ruleId: 'rule-1',
    messageRowId: message.id,
    recipient: 'dest@example.net',
  };
  return { forward, req, sent, smtp, fetchRaw, fetchPart };
}

describe('createRuleForwarder', () => {
  beforeEach(() => vi.stubEnv('SMTP_DISABLED', ''));
  afterEach(() => vi.unstubAllEnvs());

  it('sends the message as a new Fwd: mail from the account, with attachments and the loop token', async () => {
    const t = setup(await rawMessage());
    await expect(t.forward(t.req)).resolves.toBe('sent');
    expect(t.sent).toHaveLength(1);
    const mail = t.sent[0] as Record<string, unknown> & {
      headers: Record<string, string>;
      attachments: Array<{ filename: string }>;
    };
    expect(mail.to).toBe('dest@example.net');
    expect(mail.from).toEqual({ name: 'Ana Test', address: 'ana@example.test' });
    expect(mail.replyTo).toBeUndefined();
    expect(mail.subject).toBe('Fwd: Invoice <3>');
    expect(mail.text).toContain('---------- Forwarded message ----------');
    expect(mail.text).toContain('From: Bob <bob@example.org>');
    expect(mail.text).toContain('Hello Ana');
    expect(mail.html).toContain('<strong>From:</strong> Bob &lt;bob@example.org&gt;');
    expect(mail.html).toContain('Hello');
    expect(mail.html).not.toContain('script');
    expect(mail.html).not.toContain('onclick');
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments[0]?.filename).toBe('a.txt');
    expect(mail.headers['X-MailFlow-Loop']).toBe(loopToken(KEY, 'ana@example.test'));
  });

  it('does not add a second Fwd: and keeps the tokens it received, newest nine', async () => {
    const others = Array.from({ length: 12 }, (_, i) => i.toString(16).padStart(16, 'a'));
    const t = setup(
      await rawMessage({ subject: 'Fwd: x', headers: { 'X-MailFlow-Loop': others.join(', ') } }),
    );
    await t.forward(t.req);
    const mail = t.sent[0] as Record<string, unknown> & {
      headers: Record<string, string>;
      attachments: Array<{ filename: string }>;
    };
    expect(mail.subject).toBe('Fwd: x');
    const tokens = (mail.headers['X-MailFlow-Loop'] as string).split(', ');
    expect(tokens).toHaveLength(10);
    expect(tokens.slice(0, 9)).toEqual(others.slice(-9));
    expect(tokens[9]).toBe(loopToken(KEY, 'ana@example.test'));
  });

  it('answers loop, without sending, when the mailbox token is already in the message', async () => {
    const token = loopToken(KEY, 'ANA@example.test');
    const t = setup(await rawMessage({ headers: { 'X-MailFlow-Loop': `${'b'.repeat(16)}, ${token}` } }));
    await expect(t.forward(t.req)).resolves.toBe('loop');
    expect(t.smtp).not.toHaveBeenCalled();
  });

  it('throws on SMTP_DISABLED before loading the message or touching the transport', async () => {
    vi.stubEnv('SMTP_DISABLED', '1');
    const t = setup(await rawMessage());
    await expect(t.forward(t.req)).rejects.toMatchObject({ code: 'smtp_disabled' });
    expect(t.fetchRaw).not.toHaveBeenCalled();
    expect(t.smtp).not.toHaveBeenCalled();
  });

  it('throws when the account is not found', async () => {
    const t = setup(await rawMessage());
    await expect(t.forward({ ...t.req, accountId: randomUUID() })).rejects.toThrow('account not found');
    expect(t.smtp).not.toHaveBeenCalled();
  });

  it('throws when the message is gone, from the table or from the server', async () => {
    const t = setup(await rawMessage());
    await expect(t.forward({ ...t.req, messageRowId: randomUUID() })).rejects.toThrow('message not found');
    const gone = setup(null);
    await expect(gone.forward(gone.req)).rejects.toThrow('gone');
    expect(gone.smtp).not.toHaveBeenCalled();
  });

  it('throws for a recipient that is not a plain address', async () => {
    const t = setup(await rawMessage());
    await expect(t.forward({ ...t.req, recipient: 'a@b.c\r\nBcc: x@y.z' })).rejects.toThrow('plain address');
    expect(t.smtp).not.toHaveBeenCalled();
  });
});

describe('receivedLoopTokens', () => {
  it('reads folded and repeated headers, and ignores malformed tokens', () => {
    const raw = Buffer.from(
      `X-MailFlow-Loop: ${'a'.repeat(16)},\r\n ${'b'.repeat(16)}, nothex\r\nX-MailFlow-Loop: ${'c'.repeat(16)}\r\n\r\nX-MailFlow-Loop: ${'d'.repeat(16)}`,
    );
    expect(receivedLoopTokens(raw)).toEqual(['a'.repeat(16), 'b'.repeat(16), 'c'.repeat(16)]);
  });
});
