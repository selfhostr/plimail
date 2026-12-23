import type { WsServerEvent } from '@plimail/contract';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';
import { BATCH_MS, createEventBatcher } from './eventBatch.ts';

const ACCOUNT = '00000000-0000-4000-8000-000000000101';
const LIST = ['mail.listMessages', { folder: 'INBOX', threaded: 'true' }];
const FLAT = ['mail.listMessages', { accountId: ACCOUNT, folder: 'INBOX' }];

/** Timers driven by the test. */
function manualTimers() {
  const pending = new Map<number, { fn: () => void; at: number }>();
  let now = 0;
  let next = 1;
  return {
    setTimeout: (fn: () => void, ms: number) => {
      pending.set(next, { fn, at: now + ms });
      return next++;
    },
    clearTimeout: (h: unknown) => void pending.delete(h as number),
    advance(ms: number) {
      now += ms;
      for (const [h, t] of [...pending]) {
        if (t.at <= now) {
          pending.delete(h);
          t.fn();
        }
      }
    },
  };
}

type Deferred = { resolve: (v: unknown) => void; signal: AbortSignal };

/** A list query on screen whose fetches the test answers. */
function observedList(qc: QueryClient, key: unknown[]) {
  const fetches: Deferred[] = [];
  const observer = new QueryObserver(qc, {
    queryKey: key,
    queryFn: ({ signal }) =>
      new Promise((resolve) => {
        fetches.push({ resolve, signal });
      }),
  });
  const unsubscribe = observer.subscribe(() => {});
  return { fetches, unsubscribe };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

const newMessages: WsServerEvent = {
  type: 'new_messages',
  accountId: ACCOUNT,
  folder: 'INBOX',
  messages: [],
  count: 1,
  alertMessages: [],
  alertCount: 0,
};

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup) fn();
  cleanup = [];
});

describe('createEventBatcher', () => {
  it('applies a burst of events as one refetch of the list on screen', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const timers = manualTimers();
    const seen: string[] = [];
    const batcher = createEventBatcher(qc, (e) => seen.push(e.type), timers);
    const list = observedList(qc, LIST);
    cleanup.push(list.unsubscribe, batcher.stop);
    await tick();
    list.fetches[0]?.resolve({ messages: [], total: 0 });
    await tick();
    expect(list.fetches).toHaveLength(1);

    for (let i = 0; i < 200; i++) batcher.push(newMessages);
    await tick();
    expect(list.fetches).toHaveLength(1);
    timers.advance(BATCH_MS);
    await tick();
    expect(seen).toHaveLength(200);
    expect(list.fetches).toHaveLength(2);
  });

  it('restarts a running fetch once, then lets the one it started end and refetches after it', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const timers = manualTimers();
    const batcher = createEventBatcher(qc, () => {}, timers);
    const list = observedList(qc, LIST);
    cleanup.push(list.unsubscribe, batcher.stop);
    await tick();
    list.fetches[0]?.resolve({ messages: [], total: 1 });
    await tick();
    // Something else refetches the list (an action that settled, a focus).
    void qc.invalidateQueries({ queryKey: LIST });
    const running = list.fetches[1];
    if (!running) throw new Error('no refetch');

    // It may have read the rows before the event: it is restarted.
    batcher.push(newMessages);
    timers.advance(BATCH_MS);
    await tick();
    expect(running.signal.aborted).toBe(true);
    expect(list.fetches).toHaveLength(3);
    const restarted = list.fetches[2];
    if (!restarted) throw new Error('no restart');

    // More events while it runs: it is not cancelled again, so the list does load.
    for (let i = 0; i < 3; i++) {
      batcher.push(newMessages);
      timers.advance(BATCH_MS);
      await tick();
    }
    expect(restarted.signal.aborted).toBe(false);
    expect(list.fetches).toHaveLength(3);

    restarted.resolve({ messages: [], total: 0 });
    await tick();
    await tick();
    // Its answer may predate those events: it is asked again, once.
    expect(list.fetches).toHaveLength(4);
    expect(qc.getQueryData(LIST)).toEqual({ messages: [], total: 0 });
  });

  it('writes what the events carry, in order, and flushes at once on demand', () => {
    const qc = new QueryClient();
    const timers = manualTimers();
    const batcher = createEventBatcher(qc, () => {}, timers);
    cleanup.push(batcher.stop);
    const row = { id: 'm1', is_read: false, is_starred: false };
    qc.setQueryData(FLAT, { messages: [row], total: 1 });
    const flags = (is_starred: boolean): WsServerEvent => ({
      type: 'message_flags',
      accountId: ACCOUNT,
      changes: [{ id: 'm1', is_starred }],
    });
    batcher.push(flags(true));
    batcher.push(flags(false));
    batcher.push(flags(true));
    expect(qc.getQueryData<{ messages: (typeof row)[] }>(FLAT)?.messages[0]?.is_starred).toBe(false);
    batcher.flush();
    expect(qc.getQueryData<{ messages: (typeof row)[] }>(FLAT)?.messages[0]?.is_starred).toBe(true);
  });

  it('drops the waiting events when stopped', () => {
    const qc = new QueryClient();
    const timers = manualTimers();
    const seen: string[] = [];
    const batcher = createEventBatcher(qc, (e) => seen.push(e.type), timers);
    batcher.push(newMessages);
    batcher.stop();
    timers.advance(BATCH_MS);
    expect(seen).toEqual([]);
  });
});

describe("an event that echoes this client's own flag change", () => {
  const echo: WsServerEvent = {
    type: 'message_flags',
    accountId: ACCOUNT,
    changes: [{ id: 'm1', is_read: true }],
  };

  async function run(isOwn: boolean) {
    const qc = new QueryClient();
    const timers = manualTimers();
    const threaded = observedList(qc, LIST);
    const batcher = createEventBatcher(
      qc,
      () => {},
      timers,
      () => isOwn,
    );
    await tick();
    threaded.fetches[0]?.resolve({ messages: [] });
    await tick();
    batcher.push(echo);
    timers.advance(BATCH_MS);
    await tick();
    const fetches = threaded.fetches.length;
    batcher.stop();
    threaded.unsubscribe();
    return fetches;
  }

  it('does not refetch the threaded list', async () => {
    expect(await run(true)).toBe(1);
  });

  it("another client's change does", async () => {
    expect(await run(false)).toBe(2);
  });
});

describe('a hidden page', () => {
  const setVisibility = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  afterEach(() => setVisibility('visible'));

  it('marks the lists stale but reads them when the page shows, once', async () => {
    const qc = new QueryClient();
    const timers = manualTimers();
    const list = observedList(qc, LIST);
    const batcher = createEventBatcher(qc, () => {}, timers);
    await tick();
    list.fetches[0]?.resolve({ messages: [] });
    await tick();

    setVisibility('hidden');
    batcher.push(newMessages);
    timers.advance(BATCH_MS);
    batcher.push(newMessages);
    timers.advance(BATCH_MS);
    await tick();
    expect(list.fetches).toHaveLength(1);
    expect(qc.getQueryState(LIST)?.isInvalidated).toBe(true);

    setVisibility('visible');
    await tick();
    expect(list.fetches).toHaveLength(2);
    batcher.stop();
    list.unsubscribe();
  });

  it('empties the whole chat when the user lost it, and reads again only what is on screen', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const timers = manualTimers();
    const batcher = createEventBatcher(qc, () => {}, timers);
    const members = observedList(qc, ['chat.members']);
    cleanup.push(members.unsubscribe, batcher.stop);
    await tick();
    members.fetches[0]?.resolve({ members: ['everyone'] });
    await tick();
    const kept = [['chat.me'], ['chat.bots'], ['chat.rooms'], ['chat.messages', { id: 'c1' }]];
    for (const key of [...kept, FLAT]) qc.setQueryData(key, { seeded: true });

    batcher.push({ type: 'chat', kind: 'conversations', reset: true });
    timers.advance(BATCH_MS);
    // At once: nothing is left while the server is asked again.
    for (const key of [...kept, ['chat.members']])
      expect(qc.getQueryData(key), key[0] as string).toBeUndefined();
    expect(qc.getQueryData(FLAT)).toEqual({ seeded: true });
    await tick();
    expect(members.fetches).toHaveLength(2);
    members.fetches[1]?.resolve({ members: ['me'] });
    await tick();
    expect(qc.getQueryData(['chat.members'])).toEqual({ members: ['me'] });
  });
});
