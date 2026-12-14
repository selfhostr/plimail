import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { describe, expect, it, vi } from 'vitest';
import { buildMessage, type HtmlTools } from './compose.ts';
import { type Delivery, deliverAndRecord, sentRowMeta, serverAutoSavesSent } from './deliver.ts';
import { DeliveryError } from './errors.ts';
import { validateSendInput } from './input.ts';
import type { Later, OutgoingMailbox, SendBookkeeping } from './ports.ts';

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h.replace(/<[^>]+>/g, '') };
const identity = {
  fromName: 'Ann',
  fromEmail: 'ann@example.test',
  replyTo: null,
  signature: null,
  plaintextEmail: false,
};

function setup(over: Partial<Delivery> = {}, mailbox: Partial<OutgoingMailbox> = {}) {
  const built = buildMessage(
    validateSendInput({ accountId: 'a', to: ['Bob <B@example.test>'], bcc: ['h@example.test'] }),
    identity,
    html,
  );
  const calls: string[] = [];
  const deferred: Array<[number, () => unknown]> = [];
  const later: Later = (ms, fn) => void deferred.push([ms, fn]);
  const box: OutgoingMailbox = {
    append: vi.fn(async (_a, _f, raw: Uint8Array) => {
      calls.push(`append:${Buffer.from(raw).includes('Bcc: h@example.test') ? 'bcc' : 'nobcc'}`);
      return 42;
    }),
    findUidByMessageId: vi.fn(async () => 7),
    removeIfMessageId: vi.fn(async () => 'removed' as const),
    syncFolder: vi.fn(async () => {}),
    ...mailbox,
  };
  const books: SendBookkeeping = {
    sentFolder: vi.fn(async () => 'Sent'),
    writeSentRow: vi.fn(async (_a, _f, uid) => void calls.push(`row:${uid}`)),
    deleteSentDraft: vi.fn(async () => void calls.push('draft')),
    learnRecipients: vi.fn(async (_u, addrs: string[]) => void calls.push(`learn:${addrs.join(',')}`)),
  };
  const send = vi.fn(async () => {
    calls.push('smtp');
    return { accepted: ['b@example.test'], rejected: [] } as unknown as SMTPTransport.SentMessageInfo;
  });
  const d: Delivery = {
    userId: 'u',
    accountId: 'a',
    built,
    send,
    serverAutoSaves: false,
    sentMeta: sentRowMeta(built, 'hello', false),
    draft: { uid: 3, folder: 'Drafts', accountId: 'a' },
    ...over,
  };
  return { d, deps: { mailbox: box, bookkeeping: books, later }, calls, deferred, box, books };
}

describe('deliverAndRecord', () => {
  it('sends, then deletes the draft, learns recipients and appends the Sent copy with its Bcc', async () => {
    const { d, deps, calls, deferred } = setup();
    const accepted = vi.fn(async () => void calls.push('accepted'));
    const result = await deliverAndRecord(d, deps, { onAccepted: accepted });
    expect(calls).toEqual([
      'smtp',
      'accepted',
      'draft',
      // The names as the user wrote them, for the contacts learned (old outgoingMail.js l. 842-844).
      'learn:Bob <B@example.test>,h@example.test',
      'append:bcc',
      'row:42',
    ]);
    expect(result).toEqual({ ok: true, sentFolder: 'Sent', messageId: d.built.messageId });
    expect(deferred.map(([ms]) => ms)).toEqual([1000]);
  });

  it('rejects with the user wording when SMTP refuses, and records nothing', async () => {
    const { d, deps, calls } = setup({
      send: async () =>
        Promise.reject(Object.assign(new Error('550 5.1.1 user unknown'), { responseCode: 550 })),
    });
    const err = await deliverAndRecord(d, deps).catch((e) => e);
    expect(err).toBeInstanceOf(DeliveryError);
    expect(err.publicMessage).toBe('Message was rejected by the mail server.');
    expect(calls).toEqual([]);
  });

  it('appends exactly once; a failed APPEND answers sentCopySaved false and syncs later', async () => {
    const append = vi.fn(async () => Promise.reject(new Error('NO quota')));
    const { d, deps, deferred } = setup({}, { append });
    const result = await deliverAndRecord(d, deps);
    expect(append).toHaveBeenCalledOnce();
    expect(result).toEqual({
      ok: true,
      sentFolder: 'Sent',
      messageId: d.built.messageId,
      sentCopySaved: false,
    });
    expect(deferred.map(([ms]) => ms)).toEqual([8000, 60000]);
  });

  it('marks the original once SMTP accepted, and a failure to mark does not fail the send', async () => {
    const handled = { messageId: 'orig', kind: 'replyAll' as const };
    const { d, deps, books } = setup({ handled });
    books.markHandled = vi.fn(async () => {
      throw new Error('imap down');
    });
    const result = await deliverAndRecord(d, deps);
    expect(books.markHandled).toHaveBeenCalledWith('u', handled);
    expect(result.ok).toBe(true);
    expect(result.sentFolder).toBe('Sent');
  });

  it('marks nothing for a send that answers nobody, or that SMTP refused', async () => {
    const plain = setup();
    plain.books.markHandled = vi.fn(async () => {});
    await deliverAndRecord(plain.d, plain.deps);
    expect(plain.books.markHandled).not.toHaveBeenCalled();
    const failed = setup({
      handled: { messageId: 'orig', kind: 'reply' },
      send: async () => {
        throw new Error('refused');
      },
    });
    failed.books.markHandled = vi.fn(async () => {});
    await expect(deliverAndRecord(failed.d, failed.deps)).rejects.toThrow();
    expect(failed.books.markHandled).not.toHaveBeenCalled();
  });

  it('bounds the APPEND at its timeout', async () => {
    const { d, deps } = setup({}, { append: () => new Promise(() => {}) });
    const result = await deliverAndRecord(d, { ...deps, appendTimeoutMs: 5 });
    expect(result.sentCopySaved).toBe(false);
  });

  it('never appends for a server that saves Sent itself, and writes the row once found', async () => {
    const { d, deps, box, books, deferred } = setup({ serverAutoSaves: true });
    const result = await deliverAndRecord(d, deps);
    expect(box.append).not.toHaveBeenCalled();
    expect(result.sentCopySaved).toBeUndefined();
    expect(deferred.map(([ms]) => ms).sort((a, b) => a - b)).toEqual([3000, 3000, 15000]);
    for (const [, fn] of deferred.splice(0)) await fn();
    expect(books.writeSentRow).toHaveBeenCalledWith(
      'a',
      'Sent',
      7,
      expect.objectContaining({ bcc: ['h@example.test'] }),
    );
  });

  it('reports recipients refused at RCPT and still counts the message as sent', async () => {
    const { d, deps } = setup({
      send: async () =>
        ({
          accepted: ['b@example.test'],
          rejected: ['h@example.test'],
          rejectedErrors: [{ recipient: 'h@example.test', responseCode: 450 }],
        }) as unknown as SMTPTransport.SentMessageInfo,
    });
    const refusals = vi.fn();
    const result = await deliverAndRecord(d, deps, { onAccepted: refusals });
    expect(result.rejected).toEqual(['h@example.test']);
    expect(refusals).toHaveBeenCalledWith([{ recipient: 'h@example.test', responseCode: 450 }]);
  });

  it('never turns a delivered message into a failure', async () => {
    const { d, deps } = setup();
    deps.bookkeeping.sentFolder = async () => Promise.reject(new Error('db down'));
    deps.bookkeeping.learnRecipients = async () => Promise.reject(new Error('db down'));
    expect(await deliverAndRecord(d, deps)).toEqual({ ok: true, sentCopySaved: false });
  });
});

describe('serverAutoSavesSent', () => {
  const acc = {
    oauth_provider: null,
    smtp_host: 'smtp.gmail.com',
    smtp_auth_user: '',
    auth_user: 'me@gmail.com',
  };
  it('is true for OAuth, and for Gmail over its own SMTP with the same login', () => {
    expect(serverAutoSavesSent({ ...acc, oauth_provider: 'microsoft' }, false)).toBe(true);
    expect(serverAutoSavesSent(acc, true)).toBe(true);
    expect(serverAutoSavesSent({ ...acc, smtp_auth_user: 'ME@gmail.com' }, true)).toBe(true);
  });
  it('appends whenever it is ambiguous', () => {
    expect(serverAutoSavesSent(acc, false)).toBe(false);
    expect(serverAutoSavesSent({ ...acc, smtp_host: 'smtp-relay.gmail.com' }, true)).toBe(false);
    expect(serverAutoSavesSent({ ...acc, smtp_auth_user: 'other@gmail.com' }, true)).toBe(false);
  });
});
