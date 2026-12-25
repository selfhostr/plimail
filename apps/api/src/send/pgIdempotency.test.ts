// The idempotency keys of sends in Postgres (send_idempotency, migration 0062): the same rules as the
// in-memory cache, and an answer that outlives the process, so a retry after a restart sends nothing.
import {
  buildMessage,
  type Delivery,
  HELD_LOST_AFTER_MS,
  type HtmlTools,
  MAYBE_SENT_MARK,
  Outbox,
  type OutgoingMailbox,
  type SendBookkeeping,
  type SendInput,
  sentRowMeta,
} from '@plimail/smtp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { PgIdempotencyKeys } from './pgIdempotency.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

let n = 0;
async function user(): Promise<string> {
  const { rows } = await t.pool.query(
    'INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id',
    [`idem-${++n}`, 'x'],
  );
  return rows[0].id;
}

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h };
const identity = {
  fromName: 'A',
  fromEmail: 'a@example.test',
  replyTo: null,
  signature: null,
  plaintextEmail: true,
};
const body = { accountId: 'acc', to: ['b@example.test'] };

/** A process: its own Outbox (own memory, own held sends) on the shared table. */
function processOn(
  send: Delivery['send'],
  now: () => number = Date.now,
  keys: PgIdempotencyKeys = new PgIdempotencyKeys(t.db),
) {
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
  const outbox = new Outbox({ mailbox, bookkeeping, later: () => {} }, { idempotency: keys, now });
  const prepare = async (input: SendInput): Promise<Delivery> => {
    const built = buildMessage(input, identity, html);
    return {
      userId: 'u',
      accountId: input.accountId,
      built,
      send,
      serverAutoSaves: false,
      sentMeta: sentRowMeta(built, '', false),
    };
  };
  return { outbox, prepare };
}

describe('PgIdempotencyKeys', () => {
  it('reserves once, even concurrently, stores the answer, is per user, and frees a released key', async () => {
    const keys = new PgIdempotencyKeys(t.db);
    const [a, b] = [await user(), await user()];
    const tries = await Promise.all(Array.from({ length: 5 }, () => keys.reserve(a, 'k')));
    expect(tries.filter(Boolean)).toHaveLength(1);
    expect(await keys.get(a, 'k')).toBe('inflight');
    expect(await keys.get(b, 'k')).toBeNull();
    expect(await keys.reserve(b, 'k')).toBe('fresh');
    await keys.store(a, 'k', { ok: true, sentFolder: 'Sent' });
    expect(await keys.get(a, 'k')).toEqual({ ok: true, sentFolder: 'Sent' });
    expect(await keys.reserve(a, 'k')).toBe(false);
    await keys.release(b, 'k');
    expect(await keys.get(b, 'k')).toBeNull();
  });

  it('skips and revives an expired key, keeps the answer 24 h and the marker past the longest send, and goes with its user', async () => {
    const keys = new PgIdempotencyKeys(t.db);
    const a = await user();
    await keys.reserve(a, 'm');
    await keys.store(a, 'r', { ok: true });
    const { rows } = await t.pool.query(
      `SELECT key, round(extract(epoch FROM expires_at - NOW()) / 60) AS minutes
         FROM send_idempotency WHERE user_id = $1 ORDER BY key`,
      [a],
    );
    expect(rows.map((r) => [r.key, Number(r.minutes)])).toEqual([
      ['m', 32],
      ['r', 24 * 60],
    ]);
    await t.pool.query(
      "UPDATE send_idempotency SET expires_at = NOW() - interval '1 second' WHERE user_id = $1",
      [a],
    );
    expect(await keys.get(a, 'r')).toBeNull();
    expect(await keys.reserve(a, 'm')).toBe('again');
    // Whatever frees it, it says so.
    await keys.release(a, 'm');
    expect(await keys.get(a, 'm')).toBeNull();
    expect(await keys.reserve(a, 'm')).toBe('again');
    // A new answer prunes the user's rows that lapsed a week ago.
    await keys.store(a, 'm', { ok: true });
    expect((await t.pool.query('SELECT 1 FROM send_idempotency WHERE user_id = $1', [a])).rows).toHaveLength(
      2,
    );
    await t.pool.query(
      "UPDATE send_idempotency SET expires_at = NOW() - interval '7 days 1 second' WHERE user_id = $1 AND key = 'r'",
      [a],
    );
    await keys.store(a, 'm', { ok: true });
    expect((await t.pool.query('SELECT key FROM send_idempotency WHERE user_id = $1', [a])).rows).toEqual([
      { key: 'm' },
    ]);
    await t.pool.query('DELETE FROM users WHERE id = $1', [a]);
    expect((await t.pool.query('SELECT 1 FROM send_idempotency WHERE user_id = $1', [a])).rows).toEqual([]);
  });

  it('frees a lost held answer only while it is that exact, never-started answer, and only once', async () => {
    const keys = new PgIdempotencyKeys(t.db);
    const a = await user();
    const answer = {
      ok: true,
      pending: true,
      pendingId: 'p-1',
      sendAt: new Date().toISOString(),
      remainingMs: 0,
    } as const;
    await keys.store(a, 'h', { ...answer, started: true });
    expect(await keys.releaseLost(a, 'h', 'p-1')).toBe(false);
    await keys.store(a, 'h', answer);
    expect(await keys.releaseLost(a, 'h', 'p-2')).toBe(false);
    const tries = await Promise.all(Array.from({ length: 5 }, () => keys.releaseLost(a, 'h', 'p-1')));
    expect(tries.filter(Boolean)).toHaveLength(1);
    expect(await keys.get(a, 'h')).toBeNull();
    // Neither a marker nor a result is ever freed this way.
    await keys.reserve(a, 'h');
    expect(await keys.releaseLost(a, 'h', 'p-1')).toBe(false);
    await keys.store(a, 'h', { ok: true });
    expect(await keys.releaseLost(a, 'h', 'p-1')).toBe(false);
    expect(await keys.get(a, 'h')).toEqual({ ok: true });
  });

  it('keeps the "may have been sent" mark of a send that may have gone out, and never frees it as lost', async () => {
    const keys = new PgIdempotencyKeys(t.db);
    const a = await user();
    expect(await keys.reserve(a, 'm')).toBe('fresh');
    await keys.store(a, 'm', MAYBE_SENT_MARK);
    expect(await keys.get(a, 'm')).toEqual({ ok: false, maybeSent: true });
    expect(await keys.reserve(a, 'm')).toBe(false);
    expect(await keys.releaseLost(a, 'm', 'p-1')).toBe(false);
    expect(await keys.get(a, 'm')).toEqual(MAYBE_SENT_MARK);
  });
});

describe('a send retried after a restart', () => {
  it('replays the answer of the first process and sends nothing', async () => {
    const u = await user();
    const send = vi.fn(async () => ({
      accepted: ['b@example.test'],
      rejected: [],
    })) as unknown as Delivery['send'];
    const before = processOn(send);
    expect(await before.outbox.send(u, body, 'retry-1', before.prepare)).toEqual({
      status: 200,
      body: { ok: true },
    });
    const after = processOn(send);
    expect(await after.outbox.send(u, body, 'retry-1', after.prepare)).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(send).toHaveBeenCalledOnce();
    // Another key is another message.
    expect((await after.outbox.send(u, body, 'retry-2', after.prepare)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('replays a held send delivered by the stopping process instead of sending it again', async () => {
    const u = await user();
    const send = vi.fn(async () => ({
      accepted: ['b@example.test'],
      rejected: [],
    })) as unknown as Delivery['send'];
    const before = processOn(send);
    const held = await before.outbox.send(u, { ...body, undoSeconds: 10 }, 'held-1', before.prepare);
    expect(held.status).toBe(202);
    // A deploy: the stopping process delivers its held sends first (graceful stop).
    before.outbox.held.beginShutdown();
    expect(await before.outbox.held.flush(5000)).toBe(1);
    expect(send).toHaveBeenCalledOnce();
    const after = processOn(send);
    expect(await after.outbox.send(u, { ...body, undoSeconds: 10 }, 'held-1', after.prepare)).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it('sends once a held send that a crashed process never started (no flush)', async () => {
    const u = await user();
    const send = vi.fn(async () => ({
      accepted: ['b@example.test'],
      rejected: [],
    })) as unknown as Delivery['send'];
    const crashed = processOn(send);
    const held = await crashed.outbox.send(u, { ...body, undoSeconds: 30 }, 'crash-1', crashed.prepare);
    expect(held.status).toBe(202);
    // The process dies before its timer: nothing delivered, the pending answer stays in the table.
    const later = Date.now() + 30_000 + HELD_LOST_AFTER_MS + 1_000;
    const after = processOn(send, () => later);
    expect(await after.outbox.send(u, { ...body, undoSeconds: 30 }, 'crash-1', after.prepare)).toMatchObject({
      status: 202,
    });
    // A third retry while the new job waits: replayed, not held a second time.
    const again = processOn(send, () => later);
    expect(await again.outbox.send(u, body, 'crash-1', again.prepare)).toMatchObject({
      status: 200,
      body: { pending: true },
    });
    await after.outbox.held.flush(5000);
    expect(send).toHaveBeenCalledOnce();
    // Cleanup: the crashed process's timer must never fire in this test run.
    await crashed.outbox.held.cancel(u, (held.body as { pendingId: string }).pendingId);
    expect(send).toHaveBeenCalledOnce();
  });

  it('sends a lost held send once when two retries come at the same time', async () => {
    const u = await user();
    const send = vi.fn(async () => ({
      accepted: ['b@example.test'],
      rejected: [],
    })) as unknown as Delivery['send'];
    const crashed = processOn(send);
    const held = await crashed.outbox.send(u, { ...body, undoSeconds: 30 }, 'twin-1', crashed.prepare);
    expect(held.status).toBe(202);
    const later = Date.now() + 30_000 + HELD_LOST_AFTER_MS + 1_000;
    const [a, b] = [processOn(send, () => later), processOn(send, () => later)];
    const answers = await Promise.all([
      a.outbox.send(u, body, 'twin-1', a.prepare),
      b.outbox.send(u, body, 'twin-1', b.prepare),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(send).toHaveBeenCalledOnce();
    await crashed.outbox.held.cancel(u, (held.body as { pendingId: string }).pendingId);
    expect(send).toHaveBeenCalledOnce();
  });

  it('does not send a held message whose started mark cannot be written, and frees the key', async () => {
    const u = await user();
    const send = vi.fn(async () => ({
      accepted: ['b@example.test'],
      rejected: [],
    })) as unknown as Delivery['send'];
    // The database refuses the `started` mark (three attempts): no SMTP, the send fails, the key is freed.
    const keys = new PgIdempotencyKeys(t.db);
    const store = keys.store.bind(keys);
    keys.store = async (userId, key, value) => {
      if ('started' in value) throw new Error('connection terminated');
      await store(userId, key, value);
    };
    const p = processOn(send, Date.now, keys);
    const held = await p.outbox.send(u, { ...body, undoSeconds: 1 }, 'mark-1', p.prepare);
    expect(held.status).toBe(202);
    const { pendingId } = held.body as { pendingId: string };
    expect(p.outbox.held.sendNow(u, pendingId)).toEqual({ started: true, status: 'sending' });
    await vi.waitFor(() => expect(p.outbox.held.status(u, pendingId).status).toBe('failed'), {
      timeout: 3000,
    });
    expect(send).not.toHaveBeenCalled();
    expect(await keys.get(u, 'mark-1')).toBeNull();
    // The reopened message, sent again with the same key, goes out once.
    const retry = processOn(send);
    expect(await retry.outbox.send(u, body, 'mark-1', retry.prepare)).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it('answers 409 to a retry while the first process still has it in flight', async () => {
    const u = await user();
    let release: () => void = () => {};
    const slow = vi.fn(
      () => new Promise((r) => (release = () => r({ accepted: [], rejected: [] }))),
    ) as unknown as Delivery['send'];
    const first = processOn(slow);
    const sending = first.outbox.send(u, body, 'slow', first.prepare);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    const second = processOn(slow);
    expect(await second.outbox.send(u, body, 'slow', second.prepare)).toEqual({
      status: 409,
      body: { error: 'This message is already being sent.' },
    });
    release();
    expect((await sending).status).toBe(200);
  });
});
