import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:net';
import { newMessageId, renderRaw, sendWithRetry } from '@plimail/smtp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemorySendStore } from './memoryStore.ts';
import {
  createForwardLimiter,
  createRuleForwarder,
  isAutomated,
  loopToken,
  receivedLoopTokens,
} from './ruleForwarder.ts';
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

function setup(raw: Buffer | null, limiter?: ReturnType<typeof createForwardLimiter>) {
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
    ...(limiter ? { limiter } : {}),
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
    expect(mail.headers['X-Plimail-Loop']).toBe(loopToken(KEY, 'ana@example.test'));
  });

  it('does not add a second Fwd: and keeps the tokens it received, newest nine', async () => {
    const others = Array.from({ length: 12 }, (_, i) => i.toString(16).padStart(16, 'a'));
    const t = setup(
      await rawMessage({ subject: 'Fwd: x', headers: { 'X-Plimail-Loop': others.join(', ') } }),
    );
    await t.forward(t.req);
    const mail = t.sent[0] as Record<string, unknown> & {
      headers: Record<string, string>;
      attachments: Array<{ filename: string }>;
    };
    expect(mail.subject).toBe('Fwd: x');
    const tokens = (mail.headers['X-Plimail-Loop'] as string).split(', ');
    expect(tokens).toHaveLength(10);
    expect(tokens.slice(0, 9)).toEqual(others.slice(-9));
    expect(tokens[9]).toBe(loopToken(KEY, 'ana@example.test'));
  });

  it('answers loop, without sending, when the mailbox token is already in the message', async () => {
    const token = loopToken(KEY, 'ANA@example.test');
    const t = setup(await rawMessage({ headers: { 'X-Plimail-Loop': `${'b'.repeat(16)}, ${token}` } }));
    await expect(t.forward(t.req)).resolves.toBe('loop');
    expect(t.smtp).not.toHaveBeenCalled();
  });

  it('marks its forward Auto-Submitted: auto-forwarded', async () => {
    const t = setup(await rawMessage());
    await t.forward(t.req);
    expect((t.sent[0] as { headers: Record<string, string> }).headers['Auto-Submitted']).toBe(
      'auto-forwarded',
    );
  });

  it.each([
    { 'Auto-Submitted': 'auto-replied' },
    { 'Auto-Submitted': 'auto-generated' },
    { Precedence: 'bulk' },
    { Precedence: 'list' },
    { Precedence: 'junk' },
  ])('answers automated, without sending, for %j', async (headers) => {
    const t = setup(await rawMessage({ headers }));
    await expect(t.forward(t.req)).resolves.toBe('automated');
    expect(t.smtp).not.toHaveBeenCalled();
  });

  it('forwards a message with Auto-Submitted: no', async () => {
    const t = setup(await rawMessage({ headers: { 'Auto-Submitted': 'no' } }));
    await expect(t.forward(t.req)).resolves.toBe('sent');
  });

  it('stops forwarding for a rule past its hourly cap, and counts rules apart', async () => {
    const t = setup(await rawMessage(), createForwardLimiter(2));
    await expect(t.forward(t.req)).resolves.toBe('sent');
    await expect(t.forward(t.req)).resolves.toBe('sent');
    await expect(t.forward(t.req)).resolves.toBe('capped');
    expect(t.sent).toHaveLength(2);
    await expect(t.forward({ ...t.req, ruleId: 'rule-2' })).resolves.toBe('sent');
  });

  it('says « perhaps sent » when the server has the message and answers too late, and throws when it refuses', async () => {
    let last = '250 taken';
    let taken = 0;
    const server = createServer((s) => {
      let body = false;
      s.on('error', () => {});
      s.write('220 slow\r\n');
      s.on('data', (chunk) => {
        for (const line of chunk.toString('latin1').split('\r\n')) {
          if (body) {
            if (line !== '.') continue;
            body = false;
            taken++;
            setTimeout(() => s.destroyed || s.write(`${last}\r\n`), last.startsWith('250') ? 1_500 : 0);
          } else if (line === 'DATA') {
            body = true;
            s.write('354 go\r\n');
          } else if (line) s.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address() as AddressInfo;
      const t = setup(await rawMessage());
      t.smtp.mockImplementation(
        async () => (mail) =>
          sendWithRetry(mail, {
            addresses: ['127.0.0.1'],
            host: '127.0.0.1',
            options: { port, secure: false, ignoreTLS: true },
            answerTimeoutMs: 300,
          }) as never,
      );
      await expect(t.forward(t.req)).resolves.toBe('maybe_sent');
      expect(taken).toBe(1);
      last = '554 no';
      await expect(t.forward(t.req)).rejects.toMatchObject({ responseCode: 554 });
    } finally {
      server.close();
    }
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
      `X-Plimail-Loop: ${'a'.repeat(16)},\r\n ${'b'.repeat(16)}, nothex\r\nX-Plimail-Loop: ${'c'.repeat(16)}\r\n\r\nX-Plimail-Loop: ${'d'.repeat(16)}`,
    );
    expect(receivedLoopTokens(raw)).toEqual(['a'.repeat(16), 'b'.repeat(16), 'c'.repeat(16)]);
  });
});

describe('isAutomated', () => {
  it('reads folded headers and ignores the body', () => {
    expect(isAutomated(Buffer.from('Auto-Submitted: auto-generated;\r\n x=y\r\n\r\nbody'))).toBe(true);
    expect(isAutomated(Buffer.from('Auto-Submitted: no\r\nPrecedence: first-class\r\n\r\n'))).toBe(false);
    expect(isAutomated(Buffer.from('Subject: x\r\n\r\nPrecedence: bulk'))).toBe(false);
  });
});

describe('createForwardLimiter', () => {
  it('lets a rule send again an hour later', () => {
    let t = 0;
    const l = createForwardLimiter(1, () => t);
    expect(l.take('r')).toBe(true);
    expect(l.take('r')).toBe(false);
    t = 3_600_001;
    expect(l.take('r')).toBe(true);
  });
});
