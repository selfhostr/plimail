import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from './call.ts';
import {
  AuthError,
  ContractError,
  NetworkError,
  ServerError,
  TimeoutError,
  ValidationError,
} from './errors.ts';
import {
  createOutbox,
  type NewOutboxItem,
  type OutboxItem,
  type OutboxStorage,
  outboxPerformer,
  type PerformResult,
} from './outbox.ts';
import { routes } from './routes.ts';

class MemoryStorage implements OutboxStorage {
  readonly data = new Map<string, string>();
  getItem = async (k: string) => this.data.get(k) ?? null;
  setItem = async (k: string, v: string) => {
    this.data.set(k, v);
  };
  removeItem = async (k: string) => {
    this.data.delete(k);
  };
}

const KEY = 'plimail.outbox.u1';
const send = (composeId = 'c1', subject = 's'): NewOutboxItem => ({
  kind: 'send',
  composeId,
  payload: { accountId: 'a', to: ['x@example.com'], subject },
});
const draft = (composeId = 'c1', subject = 'd'): NewOutboxItem => ({
  kind: 'draft',
  composeId,
  payload: { accountId: 'a', subject },
});

function setup(perform: (item: OutboxItem) => Promise<PerformResult> = async () => ({ ok: true })) {
  const storage = new MemoryStorage();
  let n = 0;
  const performed: OutboxItem[] = [];
  const outbox = createOutbox({
    storage,
    key: KEY,
    newId: () => `i${++n}`,
    now: () => 1,
    perform: async (item) => {
      performed.push(item);
      return perform(item);
    },
  });
  return { storage, outbox, performed };
}

const stored = (s: MemoryStorage) => JSON.parse(s.data.get(KEY) ?? '[]') as OutboxItem[];

describe('outbox', () => {
  it('only queues drafts and sends, never a move or a delete', async () => {
    const { outbox, storage } = setup();
    for (const kind of ['move', 'delete', 'flag']) {
      await expect(outbox.add({ kind, composeId: 'c', payload: {} } as never)).rejects.toThrow(
        /cannot be queued/,
      );
    }
    expect(stored(storage)).toEqual([]);
  });

  it('persists items and finds them again after a reload', async () => {
    const { outbox, storage } = setup();
    await outbox.add(send());
    expect(stored(storage)).toHaveLength(1);
    const again = createOutbox({ storage, key: KEY, perform: async () => ({ ok: true }) });
    expect((await again.load()).map((i) => i.kind)).toEqual(['send']);
  });

  it('ignores stored rows of a kind it does not know', async () => {
    const storage = new MemoryStorage();
    storage.data.set(
      KEY,
      JSON.stringify([{ id: 'x', composeId: 'c', kind: 'delete', payload: {}, state: 'pending' }]),
    );
    const outbox = createOutbox({ storage, key: KEY, perform: async () => ({ ok: true }) });
    expect(await outbox.load()).toEqual([]);
  });

  it('keeps one pending draft per compose, and a send drops them', async () => {
    const { outbox } = setup();
    await outbox.add(draft('c1', 'one'));
    await outbox.add(draft('c1', 'two'));
    await outbox.add(draft('c2', 'other'));
    expect(outbox.list().map((i) => [i.composeId, i.payload.subject])).toEqual([
      ['c1', 'two'],
      ['c2', 'other'],
    ]);
    await outbox.add(send('c1'));
    expect(outbox.list().map((i) => `${i.kind}:${i.composeId}`)).toEqual(['draft:c2', 'send:c1']);
  });

  it('flushes in order and empties on success', async () => {
    const { outbox, performed, storage } = setup();
    await outbox.add(draft('c2'));
    await outbox.add(send('c1'));
    await outbox.flush();
    expect(performed.map((i) => i.kind)).toEqual(['draft', 'send']);
    expect(outbox.list()).toEqual([]);
    expect(stored(storage)).toEqual([]);
  });

  it('marks a send in flight as sending in storage before performing it', async () => {
    const { outbox, storage } = setup(async () => {
      expect(stored(storage)[0]?.state).toBe('sending');
      return { ok: true };
    });
    await outbox.add(send());
    await outbox.flush();
  });

  it('never retries a send whose outcome is unknown on its own', async () => {
    const { outbox, performed } = setup(async () => ({ ok: false, outcome: 'unknown', error: 'timeout' }));
    await outbox.add(send());
    await outbox.flush();
    await outbox.flush();
    expect(performed).toHaveLength(1);
    expect(outbox.list()[0]).toMatchObject({ state: 'uncertain', lastError: 'timeout', attempts: 1 });
    await outbox.retry('i1');
    await outbox.flush();
    expect(performed).toHaveLength(2);
  });

  it('a perform that throws counts as unknown', async () => {
    const { outbox } = setup(async () => {
      throw new Error('boom');
    });
    await outbox.add(send());
    await outbox.flush();
    expect(outbox.list()[0]?.state).toBe('uncertain');
  });

  it('a draft with an unknown outcome stays pending (saving again is harmless) and stops the flush', async () => {
    const { outbox, performed } = setup(async () => ({ ok: false, outcome: 'unknown', error: 'reset' }));
    await outbox.add(draft('c1'));
    await outbox.add(draft('c2'));
    await outbox.flush();
    expect(performed).toHaveLength(1);
    expect(outbox.list().map((i) => i.state)).toEqual(['pending', 'pending']);
  });

  it('keeps a retryable item pending and stops, keeps a rejected one as failed and goes on', async () => {
    const results: PerformResult[] = [
      { ok: false, outcome: 'rejected', error: 'Invalid recipient' },
      { ok: false, outcome: 'retry', error: 'offline' },
    ];
    const { outbox, performed } = setup(async () => results.shift() ?? { ok: true });
    await outbox.add(send('c1'));
    await outbox.add(send('c2'));
    await outbox.add(send('c3'));
    await outbox.flush();
    expect(performed.map((i) => i.composeId)).toEqual(['c1', 'c2']);
    expect(outbox.list().map((i) => `${i.composeId}:${i.state}`)).toEqual([
      'c1:failed',
      'c2:pending',
      'c3:pending',
    ]);
    await outbox.flush();
    expect(outbox.list().map((i) => i.composeId)).toEqual(['c1']);
  });

  it('turns a send cut off mid-flight (crash, closed tab) into uncertain on load', async () => {
    const storage = new MemoryStorage();
    const item = { ...send(), id: 'x', createdAt: 1, state: 'sending', attempts: 1, lastError: null };
    storage.data.set(KEY, JSON.stringify([item]));
    const perform = vi.fn(async () => ({ ok: true }) as const);
    const outbox = createOutbox({ storage, key: KEY, perform });
    await outbox.load();
    await outbox.flush();
    expect(perform).not.toHaveBeenCalled();
    expect(stored(storage)[0]?.state).toBe('uncertain');
  });

  it('runs one flush at a time', async () => {
    let release = () => {};
    const { outbox, performed } = setup(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true });
        }),
    );
    await outbox.add(send());
    const a = outbox.flush();
    const b = outbox.flush();
    expect(a).toBe(b);
    await vi.waitFor(() => expect(performed).toHaveLength(1));
    await expect(outbox.remove('i1')).rejects.toThrow(/being sent/);
    release();
    await a;
    expect(performed).toHaveLength(1);
  });

  it('clear wipes the storage and notifies', async () => {
    const { outbox, storage } = setup();
    const seen = vi.fn();
    outbox.subscribe(seen);
    await outbox.add(send());
    await outbox.clear();
    expect(storage.data.has(KEY)).toBe(false);
    expect(seen).toHaveBeenLastCalledWith([]);
  });
});

describe('outboxPerformer', () => {
  const item = (kind: 'draft' | 'send'): OutboxItem =>
    ({
      ...(kind === 'draft' ? draft() : send()),
      id: 'x',
      createdAt: 1,
      state: 'sending',
      attempts: 1,
      lastError: null,
    }) as OutboxItem;
  const failing = (err: unknown) =>
    ({ call: vi.fn(async () => Promise.reject(err)) }) as unknown as ApiClient;

  it('calls saveDraft or send with the payload', async () => {
    const api = { call: vi.fn(async () => ({ ok: true })) };
    const perform = outboxPerformer(api as unknown as ApiClient);
    await perform(item('draft'));
    await perform(item('send'));
    expect(api.call.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      routes.mailSend.saveDraft,
      routes.mailSend.send,
    ]);
  });

  it.each([
    [new AuthError('r', 401, {}), 'retry'],
    [new ValidationError('r', 400, {}), 'rejected'],
    [new ServerError('r', 500, {}), 'unknown'],
    [new TimeoutError('r', 't'), 'unknown'],
    [new NetworkError('r', 'n'), 'unknown'],
  ] as const)('maps %s to %s', async (err, outcome) => {
    expect(await outboxPerformer(failing(err))(item('send'))).toMatchObject({ ok: false, outcome });
  });

  it('counts a 2xx that drifted from the contract as done', async () => {
    expect(await outboxPerformer(failing(new ContractError('r', 200, {}, 'x')))(item('send'))).toEqual({
      ok: true,
    });
  });
});
