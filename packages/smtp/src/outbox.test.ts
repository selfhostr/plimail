import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMessage, type HtmlTools } from './compose.ts';
import { type Delivery, sentRowMeta } from './deliver.ts';
import { SendError } from './errors.ts';
import { HELD_LOST_AFTER_MS, IdempotencyCache } from './held.ts';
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

function setup(
  smtp: () => Promise<unknown> = async () => ({ accepted: ['b@x'], rejected: [] }),
  options: ConstructorParameters<typeof Outbox>[1] = {},
) {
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
  const outbox = new Outbox({ mailbox, bookkeeping, later: () => {} }, options);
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

describe('a held send after its process stopped (keys shared, held jobs not)', () => {
  const held = { ...body, undoSeconds: 10 };

  it('replays pending until well past sendAt, then frees the key and sends it once', async () => {
    const keys = new IdempotencyCache(Date.now);
    const crashed = setup(undefined, { idempotency: keys });
    expect((await crashed.outbox.send('u', held, 'k', crashed.prepare)).status).toBe(202);
    // The process dies: its timer never fires (fake timers are not advanced for it).
    let offset = 0;
    const next = setup(undefined, { idempotency: keys, now: () => Date.now() + offset });
    offset = 5_000;
    const early = await next.outbox.send('u', held, 'k', next.prepare);
    expect(early).toMatchObject({ status: 200, body: { pending: true, remainingMs: 5_000 } });
    expect(early.body).not.toHaveProperty('started');
    offset = 10_000 + HELD_LOST_AFTER_MS + 1;
    expect(await next.outbox.send('u', body, 'k', next.prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(await next.outbox.send('u', body, 'k', next.prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(crashed.send).not.toHaveBeenCalled();
    expect(next.send).toHaveBeenCalledOnce();
  });

  it('never sends again once the job had started delivering: 409 check_sent', async () => {
    const keys = new IdempotencyCache(Date.now);
    const crashed = setup(() => new Promise(() => {}), { idempotency: keys });
    const first = await crashed.outbox.send('u', held, 'k', crashed.prepare);
    expect(first.status).toBe(202);
    crashed.outbox.held.sendNow('u', (first.body as { pendingId: string }).pendingId);
    await vi.advanceTimersByTimeAsync(0);
    expect(crashed.send).toHaveBeenCalledOnce();
    const next = setup(undefined, { idempotency: keys, now: () => Date.now() + 3_600_000 });
    expect(await next.outbox.send('u', held, 'k', next.prepare)).toEqual({
      status: 409,
      body: {
        error: 'This message may already have been sent. Check the Sent folder before sending it again.',
        code: 'check_sent',
      },
    });
    expect(next.send).not.toHaveBeenCalled();
  });

  it('frees the key of a held send that fails at once during a shutdown, after its answer was stored', async () => {
    const keys = new IdempotencyCache(Date.now);
    const stopping = setup(
      async () => {
        throw Object.assign(new Error('refused'), { responseCode: 550 });
      },
      { idempotency: keys },
    );
    stopping.outbox.held.beginShutdown();
    expect((await stopping.outbox.send('u', held, 'k', stopping.prepare)).status).toBe(202);
    await vi.advanceTimersByTimeAsync(0);
    await stopping.outbox.held.flush(1000);
    expect(keys.get('u', 'k')).toBeNull();
  });

  it('says check_sent to a retry without its files, when the answer was never stored and the process stopped', async () => {
    const keys = new IdempotencyCache(Date.now);
    const store = keys.store.bind(keys);
    vi.spyOn(keys, 'store').mockImplementation((u, k, v) => {
      if (!('pending' in v)) throw new Error('db down');
      store(u, k, v);
    });
    const { outbox, prepare, send } = setup(undefined, { idempotency: keys });
    await outbox.send('u', held, 'k', prepare);
    const none = async () => false;
    // held, not started: another process may still start it
    expect(
      await setup(undefined, { idempotency: keys }).outbox.replay('u', held, 'k', [], none),
    ).toMatchObject({
      status: 200,
      body: { pending: true },
    });
    await vi.advanceTimersByTimeAsync(10_000 + 1_000);
    expect(send).toHaveBeenCalledOnce();
    const restarted = setup(undefined, { idempotency: keys });
    const answer = { status: 409, body: { error: expect.any(String), code: 'check_sent' } };
    expect(await restarted.outbox.replay('u', held, 'k', [], none)).toEqual(answer);
    expect(await restarted.outbox.send('u', held, 'k', restarted.prepare)).toEqual(answer);
    expect(await restarted.outbox.replay('u', held, 'other', [], none)).toBeNull();
  });

  it('does not start SMTP when the started mark cannot be stored: fails the send and frees the key', async () => {
    const keys = new IdempotencyCache(Date.now);
    const store = keys.store.bind(keys);
    const failing = vi.spyOn(keys, 'store').mockImplementation((u, k, v) => {
      if ('started' in v) throw new Error('db down');
      store(u, k, v);
    });
    const { outbox, prepare, send } = setup(undefined, { idempotency: keys });
    const first = await outbox.send('u', held, 'k', prepare);
    const { pendingId } = first.body as { pendingId: string };
    await vi.advanceTimersByTimeAsync(10_000 + 1_000);
    expect(send).not.toHaveBeenCalled();
    // Three attempts in all, then the send fails as a retryable failure (the client reopens it).
    expect(failing.mock.calls.filter(([, , v]) => 'started' in v)).toHaveLength(3);
    expect(outbox.held.status('u', pendingId)).toEqual({
      status: 'failed',
      error: 'Failed to send message. Please try again.',
    });
    expect(keys.get('u', 'k')).toBeNull();
    // The retry of the reopened message sends it.
    failing.mockRestore();
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(['undone', 'refused'])(
    'sends anew a held send that was %s when its key could not be freed',
    async (how) => {
      const keys = new IdempotencyCache(Date.now);
      const down = vi.spyOn(keys, 'release').mockImplementation(() => {
        throw new Error('db down');
      });
      let refuse = how === 'refused';
      const { outbox, prepare, send } = setup(
        async () => {
          if (refuse) throw Object.assign(new Error('554 no'), { responseCode: 554 });
          return { accepted: ['b@x'], rejected: [] };
        },
        { idempotency: keys },
      );
      const { pendingId } = (await outbox.send('u', held, 'k', prepare)).body as { pendingId: string };
      if (how === 'undone') await outbox.held.cancel('u', pendingId);
      else await vi.advanceTimersByTimeAsync(10_000 + 1_000);
      expect(outbox.held.status('u', pendingId).status).toBe(how === 'undone' ? 'cancelled' : 'failed');
      expect(keys.get('u', 'k')).not.toBeNull();
      down.mockRestore();
      refuse = false;
      const calls = vi.mocked(send).mock.calls.length;
      expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 200, body: { ok: true } });
      expect(vi.mocked(send).mock.calls.length).toBe(calls + 1);
    },
  );

  it('says check_sent of a held send that may have gone, when its mark could not be stored', async () => {
    const keys = new IdempotencyCache(Date.now);
    const store = keys.store.bind(keys);
    vi.spyOn(keys, 'store').mockImplementation((u, k, v) => {
      if ('maybeSent' in v) throw new Error('db down');
      store(u, k, v);
    });
    const { outbox, prepare, send } = setup(
      async () => {
        throw Object.assign(new Error('closed'), { smtpStage: { mailFromSent: true, bodyStarted: true } });
      },
      { idempotency: keys },
    );
    await outbox.send('u', held, 'k', prepare);
    await vi.advanceTimersByTimeAsync(10_000 + 1_000);
    expect(await outbox.send('u', held, 'k', prepare)).toMatchObject({
      status: 409,
      body: { code: 'check_sent' },
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it('retries the started mark briefly and sends once it is stored', async () => {
    const keys = new IdempotencyCache(Date.now);
    const store = keys.store.bind(keys);
    let fails = 1;
    vi.spyOn(keys, 'store').mockImplementation((u, k, v) => {
      if ('started' in v && fails-- > 0) throw new Error('blip');
      store(u, k, v);
    });
    const { outbox, prepare, send } = setup(undefined, { idempotency: keys });
    expect((await outbox.send('u', held, 'k', prepare)).status).toBe(202);
    await vi.advanceTimersByTimeAsync(10_000 + 1_000);
    expect(send).toHaveBeenCalledOnce();
    expect(keys.get('u', 'k')).toEqual({ ok: true });
  });

  it('frees a lost held send for one retry only: the other gets 409', async () => {
    const keys = new IdempotencyCache(Date.now);
    const crashed = setup(undefined, { idempotency: keys });
    const first = await crashed.outbox.send('u', held, 'k', crashed.prepare);
    const { pendingId } = first.body as { pendingId: string };
    const late = () => Date.now() + 10_000 + HELD_LOST_AFTER_MS + 1;
    const a = setup(undefined, { idempotency: keys, now: late });
    const b = setup(undefined, { idempotency: keys, now: late });
    const answers = await Promise.all([
      a.outbox.send('u', body, 'k', a.prepare),
      b.outbox.send('u', body, 'k', b.prepare),
    ]);
    expect(answers).toEqual([
      { status: 200, body: { ok: true } },
      { status: 409, body: { error: 'This message is already being sent.' } },
    ]);
    expect(a.send).toHaveBeenCalledOnce();
    expect(b.send).not.toHaveBeenCalled();
    // Compare and delete: only that exact, never-started answer is freed.
    keys.store('u', 'x', {
      ok: true,
      pending: true,
      pendingId,
      sendAt: new Date().toISOString(),
      remainingMs: 0,
    });
    expect(keys.releaseLost('u', 'x', 'other')).toBe(false);
    keys.store('u', 'x', {
      ok: true,
      pending: true,
      pendingId,
      sendAt: new Date().toISOString(),
      remainingMs: 0,
      started: true,
    });
    expect(keys.releaseLost('u', 'x', pendingId)).toBe(false);
    expect(keys.get('u', 'x')).not.toBeNull();
    await crashed.outbox.held.cancel('u', pendingId);
  });
});
