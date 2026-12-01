import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMessage, type HtmlTools } from './compose.ts';
import { type Delivery, sentRowMeta } from './deliver.ts';
import { SendError } from './errors.ts';
import type { SendInput } from './input.ts';
import { Outbox } from './outbox.ts';
import type { OutgoingMailbox, SendBookkeeping } from './ports.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h };
const identity = {
  fromName: 'A',
  fromEmail: 'a@example.test',
  replyTo: null,
  signature: null,
  plaintextEmail: true,
};

function setup(smtp: () => Promise<unknown> = async () => ({ accepted: ['b@x'], rejected: [] })) {
  const send = vi.fn(smtp) as unknown as Delivery['send'];
  const mailbox: OutgoingMailbox = {
    append: async () => 1,
    findUidByMessageId: async () => null,
    removeIfMessageId: async () => 'removed',
    syncFolder: async () => {},
  };
  const bookkeeping: SendBookkeeping = {
    sentFolder: async () => null,
    writeSentRow: async () => {},
    deleteSentDraft: vi.fn(async () => {}),
    learnRecipients: async () => {},
  };
  const outbox = new Outbox({ mailbox, bookkeeping, later: () => {} });
  const prepare = vi.fn(async (input: SendInput): Promise<Delivery> => {
    const built = buildMessage(input, identity, html);
    return {
      userId: 'u',
      accountId: input.accountId,
      built,
      send,
      serverAutoSaves: false,
      sentMeta: sentRowMeta(built, '', false),
    };
  });
  return { outbox, prepare, send, bookkeeping };
}

const body = { accountId: 'acc', to: ['b@example.test'] };

describe('Outbox.send', () => {
  it('sends at once without undo, and replays the answer for the same key without sending again', async () => {
    const { outbox, prepare, send } = setup();
    expect(await outbox.send('u', body, 'k1', prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(await outbox.send('u', body, 'k1', prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(send).toHaveBeenCalledOnce();
  });

  it('answers 409 while the same key is in flight', async () => {
    let release: () => void = () => {};
    const { outbox, prepare } = setup(
      () => new Promise((r) => (release = () => r({ accepted: [], rejected: [] }))),
    );
    const first = outbox.send('u', body, 'k', prepare);
    await vi.advanceTimersByTimeAsync(0);
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({
      status: 409,
      body: { error: 'This message is already being sent.' },
    });
    release();
    expect((await first).status).toBe(200);
  });

  it('holds with undoSeconds, replays 200 with the time left, and delivers when the window ends', async () => {
    const { outbox, prepare, send, bookkeeping } = setup();
    const held = await outbox.send(
      'u',
      { ...body, undoSeconds: 10, draft: { uid: 4, folder: 'Drafts', accountId: 'acc' } },
      'k',
      prepare,
    );
    expect(held.status).toBe(202);
    expect(held.body).toMatchObject({ ok: true, pending: true, remainingMs: 10_000 });
    vi.advanceTimersByTime(4_000);
    const replay = await outbox.send('u', body, 'k', prepare);
    expect(replay).toMatchObject({ status: 200, body: { pending: true, remainingMs: 6_000 } });
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(send).toHaveBeenCalledOnce();
    // The draft is deleted by the server only once delivered.
    expect(bookkeeping.deleteSentDraft).toHaveBeenCalledWith('u', {
      uid: 4,
      folder: 'Drafts',
      accountId: 'acc',
    });
    const id = (held.body as { pendingId: string }).pendingId;
    expect(outbox.held.status('u', id)).toEqual({ status: 'sent', result: { ok: true } });
  });

  it('frees the key on Undo so the reopened message can be sent again', async () => {
    const { outbox, prepare, send } = setup();
    const held = await outbox.send('u', { ...body, undoSeconds: 10 }, 'k', prepare);
    const id = (held.body as { pendingId: string }).pendingId;
    expect(await outbox.held.cancel('u', id)).toEqual({ cancelled: true });
    expect((await outbox.send('u', body, 'k', prepare)).status).toBe(200);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(send).toHaveBeenCalledOnce();
  });

  it('answers SMTP failures with the user wording and frees the key', async () => {
    const { outbox, prepare, send } = setup(async () =>
      Promise.reject(
        Object.assign(new Error('535 5.7.139 SmtpClientAuthentication is disabled for the Mailbox'), {
          responseCode: 535,
        }),
      ),
    );
    const answer = await outbox.send('u', body, 'k', prepare);
    expect(answer.status).toBe(500);
    expect(answer.body).toMatchObject({ code: 'smtp_auth_disabled' });
    await outbox.send('u', body, 'k', prepare);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('checks the input before the idempotency lookup, and answers prepare errors as they are', async () => {
    const { outbox, prepare } = setup();
    expect(await outbox.send('u', { to: [] }, 'k', prepare)).toEqual({
      status: 400,
      body: { error: 'accountId and to required' },
    });
    prepare.mockRejectedValueOnce(new SendError(404, 'Account not found'));
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({
      status: 404,
      body: { error: 'Account not found' },
    });
    // Nothing was reserved: the next try goes through.
    expect((await outbox.send('u', body, 'k', prepare)).status).toBe(200);
  });

  it('sends a held message at once during a shutdown', async () => {
    const { outbox, prepare, send } = setup();
    outbox.held.beginShutdown();
    await outbox.send('u', { ...body, undoSeconds: 10 }, null, prepare);
    await outbox.held.flush(1_000);
    expect(send).toHaveBeenCalledOnce();
  });
});
