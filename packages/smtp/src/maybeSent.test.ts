import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMessage, type HtmlTools } from './compose.ts';
import { type Delivery, sentRowMeta } from './deliver.ts';
import { DeliveryError, mayHaveBeenDelivered } from './errors.ts';
import { IdempotencyCache } from './held.ts';
import type { SendInput } from './input.ts';
import { Outbox } from './outbox.ts';
import type { OutgoingMailbox, SendBookkeeping } from './ports.ts';
import { CLAIM_CAP_MS, classify } from './scheduled/rules.ts';
import { type AfterData, type SmtpMock, startSmtpMock } from './testing/smtpMock.ts';
import { SESSION_MAX_MS, sendWithRetry, sessionMs } from './transport.ts';

// A send whose connection ends after DATA without a reply may have been delivered: its idempotency key is
// kept and nothing sends it again on its own (specs/api/mail-send.md, "Idempotency of a send"). Real
// nodemailer against a scripted SMTP server, so the stage tracking is the one production uses.

const MAYBE_SENT = {
  error: 'This message may already have been sent. Check the Sent folder before sending it again.',
  code: 'check_sent',
};

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h };
const identity = {
  fromName: 'A',
  fromEmail: 'a@example.test',
  replyTo: null,
  signature: null,
  plaintextEmail: true,
};
const body = { accountId: 'acc', to: ['b@example.test'], subject: 'hello', body: 'hi' };

let mock: SmtpMock;
beforeAll(async () => {
  mock = await startSmtpMock();
});
afterAll(async () => {
  await mock.close();
});

const smtp = (mail: Parameters<Delivery['send']>[0]) =>
  sendWithRetry(mail, {
    addresses: ['127.0.0.1'],
    host: '127.0.0.1',
    options: { port: mock.port, secure: false, ignoreTLS: true },
    socketTimeoutMs: 400,
  });

function setup(steps: AfterData[], keys = new IdempotencyCache()) {
  mock.script(steps);
  const start = { bodies: mock.bodies, accepted: mock.accepted };
  const mailbox: OutgoingMailbox = {
    append: async () => 1,
    findUidByMessageId: async () => null,
    removeIfMessageId: async () => 'removed',
    syncFolder: async () => {},
  };
  const bookkeeping: SendBookkeeping = {
    sentFolder: async () => null,
    writeSentRow: async () => {},
    deleteSentDraft: async () => {},
    learnRecipients: async () => {},
  };
  const outbox = new Outbox({ mailbox, bookkeeping, later: () => {} }, { idempotency: keys });
  const prepare = async (input: SendInput): Promise<Delivery> => {
    const built = buildMessage(input, identity, html);
    return {
      userId: 'u',
      accountId: input.accountId,
      built,
      send: (mail) => smtp({ ...mail, envelope: built.envelope }),
      serverAutoSaves: false,
      sentMeta: sentRowMeta(built, '', false),
    };
  };
  const bodies = () => mock.bodies - start.bodies;
  const accepted = () => mock.accepted - start.accepted;
  return { outbox, prepare, keys, bodies, accepted };
}

describe('an immediate send against an SMTP server', () => {
  it('sends normally and replays the answer for the same key', async () => {
    const { outbox, prepare, accepted } = setup([{ reply: 250 }]);
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(accepted()).toBe(1);
  });

  it('keeps the key when the connection drops after DATA: the retry gets 409 check_sent', async () => {
    const { outbox, prepare, keys, bodies } = setup([{ drop: true }, { reply: 250 }]);
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 500, body: MAYBE_SENT });
    expect(keys.get('u', 'k')).toEqual({ ok: false, maybeSent: true });
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 409, body: MAYBE_SENT });
    expect(bodies()).toBe(1);
  });

  it('keeps the key when the final reply never comes (timeout)', async () => {
    const { outbox, prepare, bodies } = setup([{ hang: true }, { reply: 250 }]);
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 500, body: MAYBE_SENT });
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 409, body: MAYBE_SENT });
    expect(bodies()).toBe(1);
  });

  it('frees the key on a 421 after DATA: not delivered, the retry sends it', async () => {
    const { outbox, prepare, keys, accepted } = setup([{ reply: 421 }, { reply: 250 }]);
    const first = await outbox.send('u', body, 'k', prepare);
    expect(first.status).toBe(500);
    expect(first.body).not.toMatchObject({ code: 'check_sent' });
    expect(keys.get('u', 'k')).toBeNull();
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(accepted()).toBe(1);
  });

  it('frees the key on a 5xx after DATA, as a plain failure', async () => {
    const { outbox, prepare, keys } = setup([{ reply: 554 }]);
    expect(await outbox.send('u', body, 'k', prepare)).toEqual({
      status: 500,
      body: { error: 'Failed to send message. Please try again.' },
    });
    expect(keys.get('u', 'k')).toBeNull();
  });
});

describe('a held (undo) send against an SMTP server', () => {
  const held = { ...body, undoSeconds: 10 };
  const run = async (s: ReturnType<typeof setup>) => {
    const first = await s.outbox.send('u', held, 'k', s.prepare);
    expect(first.status).toBe(202);
    const { pendingId } = first.body as { pendingId: string };
    s.outbox.held.sendNow('u', pendingId);
    await s.outbox.held.flush(5_000);
    return pendingId;
  };

  it('fails with check_sent after a drop after DATA, and never sends it again', async () => {
    const s = setup([{ drop: true }, { reply: 250 }]);
    const pendingId = await run(s);
    expect(s.outbox.held.status('u', pendingId)).toEqual({ status: 'failed', ...MAYBE_SENT });
    expect(await s.outbox.send('u', held, 'k', s.prepare)).toEqual({ status: 409, body: MAYBE_SENT });
    // Another process sharing the keys (a replica, or after a restart) does not send it either.
    const other = setup([{ reply: 250 }], s.keys);
    expect(await other.outbox.send('u', held, 'k', other.prepare)).toEqual({ status: 409, body: MAYBE_SENT });
    expect(s.bodies()).toBe(1);
  });

  it('fails with check_sent after a timeout waiting for the final reply', async () => {
    const s = setup([{ hang: true }]);
    const pendingId = await run(s);
    expect(s.outbox.held.status('u', pendingId)).toEqual({ status: 'failed', ...MAYBE_SENT });
    expect(await s.outbox.send('u', held, 'k', s.prepare)).toEqual({ status: 409, body: MAYBE_SENT });
  });

  it('frees the key after a 421 after DATA, so the reopened message can be sent', async () => {
    const s = setup([{ reply: 421 }, { reply: 250 }]);
    const pendingId = await run(s);
    expect(s.outbox.held.status('u', pendingId)).toMatchObject({ status: 'failed' });
    expect(s.outbox.held.status('u', pendingId)).not.toMatchObject({ code: 'check_sent' });
    expect(s.keys.get('u', 'k')).toBeNull();
    expect(await s.outbox.send('u', body, 'k', s.prepare)).toEqual({ status: 200, body: { ok: true } });
    expect(s.accepted()).toBe(1);
  });
});

describe('the scheduled sender reads the same SMTP failures', () => {
  const failure = async (steps: AfterData[]) => {
    mock.script(steps);
    const err = await smtp({ from: 'a@example.test', to: 'b@example.test', text: 'hi' }).then(
      () => null,
      (e: unknown) => new DeliveryError(e),
    );
    if (!err) throw new Error('expected a failure');
    return err;
  };

  it('a drop or a timeout after DATA is uncertain, never retried', async () => {
    for (const step of [{ drop: true }, { hang: true }] as AfterData[]) {
      const err = await failure([step]);
      expect(mayHaveBeenDelivered(err)).toBe(true);
      expect(classify(err, 'send')).toEqual({ outcome: 'uncertain', code: 'connection_lost' });
    }
  });

  it('a 421 after DATA is retried, a 5xx fails', async () => {
    const busy = await failure([{ reply: 421 }]);
    expect(mayHaveBeenDelivered(busy)).toBe(false);
    expect(classify(busy, 'send')).toEqual({ outcome: 'retry', code: 'smtp_temporary' });
    const refused = await failure([{ reply: 554 }]);
    expect(mayHaveBeenDelivered(refused)).toBe(false);
    expect(classify(refused, 'send')).toEqual({ outcome: 'failed', code: 'smtp_rejected' });
  });
});

describe('a server that never stops talking', () => {
  /** Answers `verb` with a line that announces another one, for ever; the rest as a server does. */
  const talker = async (verb: string) => {
    let closed = 0;
    const server = createServer((socket) => {
      let timer: NodeJS.Timeout | undefined;
      socket.on('error', () => {});
      socket.on('close', () => {
        closed++;
        clearInterval(timer);
      });
      socket.write('220 ready\r\n');
      let body = false;
      const drip = () => {
        timer = setInterval(() => socket.write('250-and more\r\n'), 20);
      };
      socket.on('data', (chunk) => {
        for (const line of chunk.toString().split('\r\n')) {
          if (body) {
            if (line !== '.') continue;
            body = false;
            if (verb === 'BODY') drip();
            else socket.write('250 taken\r\n');
          } else if (line.startsWith(verb)) drip();
          else if (line === 'DATA') {
            body = true;
            socket.write('354 go\r\n');
          } else if (line) socket.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as { port: number };
    const send = () =>
      sendWithRetry(
        { from: 'a@example.test', to: 'b@example.test', text: 'hi' },
        {
          addresses: ['127.0.0.1'],
          host: '127.0.0.1',
          options: { port, secure: false, ignoreTLS: true },
          socketTimeoutMs: 5_000,
          sessionTimeoutMs: 300,
        },
      ).then(
        () => null,
        (e) => e,
      );
    return { send, closed: () => closed, end: () => server.close() };
  };

  it('is left at the deadline of the session, its connection closed: nothing was sent', async () => {
    const t = await talker('EHLO');
    const from = Date.now();
    const err = await t.send();
    expect(Date.now() - from).toBeLessThan(2_000);
    expect(err).toMatchObject({ code: 'ETIMEDOUT', smtpStage: { mailFromSent: false, bodyStarted: false } });
    expect(mayHaveBeenDelivered(err)).toBe(false);
    await expect.poll(t.closed).toBe(1);
    t.end();
  });

  it('after the body, the message may have been sent', async () => {
    const t = await talker('BODY');
    expect(mayHaveBeenDelivered(await t.send())).toBe(true);
    await expect.poll(t.closed).toBe(1);
    t.end();
  });

  it('leaves a slow line the time for 25 MB of files, and a claim is never outlived', () => {
    const files = (mb: number) => ({ attachments: [{ content: Buffer.alloc(mb * 1024 * 1024) }] });
    expect(sessionMs({ text: 'hi' })).toBeGreaterThanOrEqual(3 * 60_000);
    // 25 MB is 34 MB on the wire: 60 KB/s is enough
    expect(sessionMs(files(25))).toBeGreaterThanOrEqual((25 * 1024 * 1.37 * 1000) / 60);
    expect(sessionMs(files(200))).toBe(SESSION_MAX_MS);
    expect(SESSION_MAX_MS).toBeLessThan(CLAIM_CAP_MS);
  });
});
