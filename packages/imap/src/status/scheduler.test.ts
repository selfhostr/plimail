import type { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WsEvent } from '../events/index.ts';
import { folderAllowanceMs, folderStaleMs, type StatusCadence } from '../sync/counts.ts';
import type { FolderState } from './rules.ts';
import { MAX_TICK_CYCLE_STATUS, rotationShare, StatusScheduler } from './scheduler.ts';
import type { StatusStore } from './store.ts';

const silent = { debug() {}, info() {}, warn() {}, error() {}, fatal() {}, trace() {} };

const T0 = new Date('2026-01-01T12:00:00Z');
const fresh = () => ({ uidNext: '11', uidValidity: '7', modseq: null, at: new Date(Date.now() - 60_000) });

function mkFolder(path: string, o: Partial<FolderState> = {}): FolderState {
  return {
    id: path,
    path,
    cachedTotal: 10,
    cachedUnread: 2,
    attemptedAt: null,
    server: null,
    statusError: null,
    checkpoint: fresh(),
    ...o,
  };
}

const goodAnswer = { messages: 10, unseen: 2, uidNext: 11, uidValidity: 7 };

function setup(
  folders: FolderState[],
  answer: (path: string) => unknown = () => goodAnswer,
  opts: { tickDriven?: boolean; active?: (accountId: string) => boolean; noClient?: () => Error } = {},
) {
  const warns: string[] = [];
  const log = { ...silent, warn: (_o: unknown, msg: string) => warns.push(msg) } as never;
  const asked: string[] = [];
  const closed = vi.fn();
  const client = {
    status: async (path: string) => {
      asked.push(path);
      const a = answer(path);
      if (a instanceof Error) throw a;
      return a;
    },
    close: closed,
  } as unknown as ImapFlow;
  let rev = 0;
  const samples: string[] = [];
  const errors: { folder: string; message: string }[] = [];
  const store: StatusStore = {
    listSelectable: async () => folders,
    nextRevision: async () => String(++rev),
    recordSample: async (id) => {
      samples.push(id);
      const f = folders.find((x) => x.id === id);
      if (f) f.attemptedAt = new Date();
      return true;
    },
    recordError: async (folder, _r, message) => {
      errors.push({ folder, message });
    },
    checkpoint: async () => true,
  };
  const events: WsEvent[] = [];
  const syncs: string[] = [];
  const withClientCalls = vi.fn();
  let accept = () => true;
  const sched = new StatusScheduler({
    store,
    log,
    accounts: async () => ['acc'],
    emit: (_id, e) => events.push(e),
    requestSync: (_id, folder) => {
      const ok = accept();
      if (ok) syncs.push(folder);
      return ok;
    },
    withClient: async (id, fn) => {
      withClientCalls(id);
      if (opts.noClient) throw opts.noClient();
      return fn(client);
    },
    ...(opts.tickDriven ? { tickDriven: () => true } : {}),
    ...(opts.active ? { active: opts.active } : {}),
  });
  return {
    sched,
    asked,
    closed,
    samples,
    errors,
    events,
    syncs,
    withClientCalls,
    client,
    warns,
    refuse: () => (accept = () => false),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe('StatusScheduler cycle', () => {
  it('asks for the syncs once its pooled session is released, so the sync can take that same session', async () => {
    const old = { uidNext: '11', uidValidity: '7', modseq: null, at: new Date(Date.now() - 15 * 60_000) };
    let leased = false;
    const asked: Array<{ folder: string; duringLease: boolean }> = [];
    const client = { status: async () => goodAnswer, close() {} } as unknown as ImapFlow;
    const folders = [mkFolder('INBOX', { checkpoint: old }), mkFolder('A', { checkpoint: old })];
    const sched = new StatusScheduler({
      store: {
        listSelectable: async () => folders,
        nextRevision: async () => '1',
        recordSample: async () => true,
        recordError: async () => {},
        checkpoint: async () => true,
      },
      log: silent as never,
      accounts: async () => ['acc'],
      emit: () => {},
      requestSync: (_id, folder) => {
        asked.push({ folder, duringLease: leased });
        return true;
      },
      withClient: async (_id, fn) => {
        leased = true;
        try {
          return await fn(client);
        } finally {
          leased = false;
        }
      },
    });
    await sched.tick();
    expect(asked.map((a) => a.folder).sort()).toEqual(['A', 'INBOX']);
    expect(asked.every((a) => !a.duringLease)).toBe(true);
  });

  it('asks INBOX first, at most 6 folders, and broadcasts folder_counts', async () => {
    const folders = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'INBOX'].map((p) => mkFolder(p));
    const t = setup(folders);
    await t.sched.tick();
    expect(t.asked).toHaveLength(6);
    expect(t.asked[0]).toBe('INBOX');
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'acc' }]);
  });

  it('never treats equal counts as healthy: a 15 minute old checkpoint requests a sync', async () => {
    const old = { uidNext: '11', uidValidity: '7', modseq: null, at: new Date(Date.now() - 15 * 60_000) };
    const t = setup([mkFolder('INBOX', { checkpoint: old }), mkFolder('Fresh')]);
    await t.sched.tick();
    expect(t.syncs).toEqual(['INBOX']);
  });

  it('queues at most 2 syncs per cycle, counting only those the engine accepted', async () => {
    const none = { uidNext: null, uidValidity: null, modseq: null, at: null };
    const folders = ['INBOX', 'A', 'B', 'C'].map((p) => mkFolder(p, { checkpoint: none }));
    const t = setup(folders);
    await t.sched.tick();
    expect(t.syncs).toHaveLength(2);

    const t2 = setup(folders);
    t2.refuse();
    await t2.sched.tick();
    expect(t2.syncs).toHaveLength(0);
  });

  it('records an inconsistent STATUS as an error, keeps no sample, and backs off 60 s', async () => {
    const t = setup([mkFolder('INBOX')], () => ({ ...goodAnswer, unseen: 99 }));
    await t.sched.tick();
    expect(t.samples).toEqual([]);
    expect(t.errors).toHaveLength(1);
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'acc' }]);
    expect(t.syncs).toEqual([]);

    await vi.advanceTimersByTimeAsync(59_000);
    await t.sched.tick();
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await t.sched.tick();
    expect(t.withClientCalls).toHaveBeenCalledTimes(2);
  });

  it('doubles the account backoff on consecutive failures', async () => {
    const t = setup([mkFolder('INBOX')], () => new Error('nope'));
    await t.sched.tick();
    await vi.advanceTimersByTimeAsync(60_000);
    await t.sched.tick();
    expect(t.withClientCalls).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(119_000);
    await t.sched.tick();
    expect(t.withClientCalls).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    await t.sched.tick();
    expect(t.withClientCalls).toHaveBeenCalledTimes(3);
  });

  it('runs a healthy account once per 60 s', async () => {
    const t = setup([mkFolder('INBOX')]);
    await t.sched.tick();
    await vi.advanceTimersByTimeAsync(59_000);
    await t.sched.tick();
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await t.sched.tick();
    expect(t.withClientCalls).toHaveBeenCalledTimes(2);
  });

  it('closes the connection on a STATUS timeout and leaves the other folders for the next cycle', async () => {
    const folders = [mkFolder('INBOX'), mkFolder('A'), mkFolder('B')];
    const hang = new Promise(() => {});
    const t2 = setup(folders, (p) => (p === 'INBOX' ? hang : goodAnswer));
    const run = t2.sched.tick();
    await vi.advanceTimersByTimeAsync(10_000);
    await run;
    expect(t2.closed).toHaveBeenCalledTimes(1);
    expect(t2.asked).toEqual(['INBOX']);
    expect(t2.errors[0]?.message).toMatch(/timed out/);
  });
});

describe('StatusScheduler forced refresh', () => {
  it('fires 5 s after the first request even while requests keep coming, with every touched folder', async () => {
    const folders = [
      mkFolder('INBOX', { attemptedAt: new Date() }),
      mkFolder('A', { attemptedAt: new Date(1) }),
      mkFolder('Arch', { attemptedAt: new Date() }),
      mkFolder('Sent', { attemptedAt: new Date() }),
    ];
    const t = setup(folders);
    t.sched.scheduleCountRefresh('acc', ['Arch']);
    await vi.advanceTimersByTimeAsync(4_000);
    t.sched.scheduleCountRefresh('acc', ['Sent']);
    await vi.advanceTimersByTimeAsync(999);
    expect(t.withClientCalls).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
    expect(t.asked.slice(0, 3)).toEqual(['INBOX', 'Arch', 'Sent']);
  });

  it('is not pushed back forever by steady activity', async () => {
    const t = setup([mkFolder('INBOX')]);
    for (let i = 0; i < 30; i++) {
      t.sched.scheduleCountRefresh('acc', ['INBOX']);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    // one refresh every 5 s at most, not zero
    expect(t.withClientCalls.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(t.withClientCalls.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('holds a refresh that fires less than 5 s after a cycle started, rather than dropping it', async () => {
    const t = setup([mkFolder('INBOX')]);
    t.sched.scheduleCountRefresh('acc'); // would fire at +5 s
    await vi.advanceTimersByTimeAsync(4_000);
    await t.sched.tick(); // a cycle starts at +4 s
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_900); // +8.9 s: the forced refresh fired at +5 s and is held
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100); // +9 s = cycle start + 5 s
    expect(t.withClientCalls).toHaveBeenCalledTimes(2);
  });

  it('does not override the backoff of a failing account', async () => {
    const t = setup([mkFolder('INBOX')], () => new Error('nope'));
    await t.sched.tick();
    t.sched.scheduleCountRefresh('acc');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
  });
});

describe('StatusScheduler prompt refresh (#49)', () => {
  const P = { prompt: true };

  it('asks INBOX and the touched folders within 150 ms, without the rotation, and keeps the 60 s cadence', async () => {
    const folders = ['INBOX', 'A', 'B', 'C', 'Touched'].map((p) => mkFolder(p));
    const t = setup(folders);
    await t.sched.tick(); // a rotation cycle: next check in 60 s
    t.asked.length = 0;
    t.events.length = 0;
    await vi.advanceTimersByTimeAsync(2_000);
    t.sched.scheduleCountRefresh('acc', ['Touched'], P);
    await vi.advanceTimersByTimeAsync(149);
    expect(t.asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.asked).toEqual(['INBOX', 'Touched']);
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'acc' }]);
    // the rotation is not pushed back by the prompt cycle: due 60 s after the first tick
    t.asked.length = 0;
    await vi.advanceTimersByTimeAsync(58_000 - 150);
    await t.sched.tick();
    expect(t.asked.length).toBeGreaterThan(2);
  });

  it('runs at most once a second under a burst, and the last change is still observed', async () => {
    const t = setup([mkFolder('INBOX')]);
    for (let i = 0; i < 20; i++) {
      t.sched.scheduleCountRefresh('acc', ['INBOX'], P);
      await vi.advanceTimersByTimeAsync(100);
    }
    const during = t.withClientCalls.mock.calls.length;
    expect(during).toBeGreaterThanOrEqual(2);
    expect(during).toBeLessThanOrEqual(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.withClientCalls.mock.calls.length).toBe(during + 1);
  });

  it('brings an armed 5 s refresh forward, and a plain request does not push a prompt one back', async () => {
    const t = setup([mkFolder('INBOX'), mkFolder('Arch')]);
    t.sched.scheduleCountRefresh('acc', ['Arch']);
    await vi.advanceTimersByTimeAsync(1_000);
    t.sched.scheduleCountRefresh('acc', ['INBOX'], P);
    t.sched.scheduleCountRefresh('acc', ['Arch']);
    await vi.advanceTimersByTimeAsync(150);
    expect(t.asked).toEqual(['INBOX', 'Arch']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
  });

  it('a prompt request during a cycle runs promptly after it', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let first = true;
    const t = setup([mkFolder('INBOX')], () => {
      if (!first) return goodAnswer;
      first = false;
      return gate.then(() => goodAnswer);
    });
    const running = t.sched.tick();
    await vi.advanceTimersByTimeAsync(0);
    t.sched.scheduleCountRefresh('acc', ['INBOX'], P);
    release();
    await running;
    await vi.advanceTimersByTimeAsync(1_000); // 1 s after the first cycle started
    expect(t.withClientCalls).toHaveBeenCalledTimes(2);
  });

  it('marks a tick-driven account for its next tick at once, so the tick that found new mail runs it', async () => {
    const t = setup([mkFolder('INBOX'), mkFolder('A')], undefined, { tickDriven: true });
    await t.sched.runOn('acc', t.client);
    t.asked.length = 0;
    await vi.advanceTimersByTimeAsync(5_000);
    t.sched.scheduleCountRefresh('acc', ['INBOX'], P);
    await t.sched.runOn('acc', t.client);
    expect(t.asked[0]).toBe('INBOX');
    expect(t.withClientCalls).not.toHaveBeenCalled();
  });

  it('does not override the backoff of a failing account', async () => {
    const t = setup([mkFolder('INBOX')], () => new Error('nope'));
    await t.sched.tick();
    t.sched.scheduleCountRefresh('acc', ['INBOX'], P);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
  });
});

describe('StatusScheduler rotation', () => {
  it('observes every folder of a 34-folder account within the allowance while 6 folders stay busy', async () => {
    const paths = ['INBOX', ...Array.from({ length: 33 }, (_, i) => `F${String(i).padStart(2, '0')}`)];
    const t = setup(paths.map((p) => mkFolder(p)));
    const busy = paths.slice(1, 7);
    const allowance = folderStaleMs(paths.length);
    for (let ms = 0; ms < allowance; ms += 2_000) {
      t.sched.scheduleCountRefresh('acc', busy);
      if (ms % 10_000 === 0) await t.sched.tick();
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(paths.filter((p) => !t.asked.includes(p))).toEqual([]);
  });

  it('keeps the touched folders a cycle could not take for the next one', async () => {
    const touched = Array.from({ length: 9 }, (_, i) => `T${i}`);
    const quiet = Array.from({ length: 12 }, (_, i) => `Q${i}`);
    const t = setup([
      mkFolder('INBOX'),
      ...touched.map((p) => mkFolder(p, { attemptedAt: new Date() })),
      ...quiet.map((p) => mkFolder(p)),
    ]);
    t.sched.scheduleCountRefresh('acc', touched);
    await vi.advanceTimersByTimeAsync(5_000);
    const left = touched.filter((p) => !t.asked.includes(p));
    expect(left).toHaveLength(3);
    t.asked.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    await t.sched.tick();
    expect(t.asked.slice(0, 4)).toEqual(['INBOX', ...left]);
  });
});

describe('StatusScheduler full pass', () => {
  it('asks every selectable folder at once, not one batch', async () => {
    const paths = [...Array.from({ length: 33 }, (_, i) => `F${i}`), 'INBOX'];
    const t = setup(paths.map((p) => mkFolder(p)));
    t.sched.fullPass('acc');
    await vi.advanceTimersByTimeAsync(0);
    expect(new Set(t.asked)).toEqual(new Set(paths));
    expect(t.asked[0]).toBe('INBOX');
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'acc' }]);
  });

  it('runs again in full when the pass was interrupted', async () => {
    const paths = ['INBOX', ...Array.from({ length: 12 }, (_, i) => `F${i}`)];
    let hangOnce = true;
    const t = setup(
      paths.map((p) => mkFolder(p)),
      (p) => {
        if (p === 'F3' && hangOnce) {
          hangOnce = false;
          return new Promise(() => {});
        }
        return goodAnswer;
      },
    );
    t.sched.fullPass('acc');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.asked).not.toContain('F11');
    t.asked.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    await t.sched.tick();
    expect(new Set(t.asked)).toEqual(new Set(paths));
  });
});

describe('StatusScheduler lost connection', () => {
  const lost = () => Object.assign(new Error('Connection not available'), { code: 'NoConnection' });

  it('stops at the first NoConnection, logs once, and runs the full pass again in full', async () => {
    const paths = ['INBOX', ...Array.from({ length: 40 }, (_, i) => `F${i}`)];
    let dead = true;
    let n = 0;
    const t = setup(
      paths.map((p) => mkFolder(p)),
      () => (dead && ++n > 4 ? lost() : goodAnswer),
    );
    t.sched.fullPass('acc');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.asked).toHaveLength(5);
    expect(t.warns).toHaveLength(1);
    expect(t.errors).toHaveLength(1);
    dead = false;
    t.asked.length = 0;
    await vi.advanceTimersByTimeAsync(120_000);
    await t.sched.tick();
    expect(new Set(t.asked)).toEqual(new Set(paths));
  });

  it('replays the folder that met the lost connection, even when it was the last one of the pass', async () => {
    const paths = ['INBOX', 'A', 'B'];
    let dead = true;
    const t = setup(
      paths.map((p) => mkFolder(p)),
      () => (dead && t.asked.length === 3 ? lost() : goodAnswer),
    );
    t.sched.fullPass('acc');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.asked).toEqual(['INBOX', 'A', 'B']);
    dead = false;
    t.asked.length = 0;
    await vi.advanceTimersByTimeAsync(120_000);
    await t.sched.tick();
    expect(t.asked).toContain('B');
    expect(new Set(t.asked)).toEqual(new Set(paths));
  });
});

describe('StatusScheduler on a sync tick (poll-only accounts)', () => {
  it('runs the cycle on the tick client, never opening one, and queues the syncs it finds', async () => {
    const none = { uidNext: null, uidValidity: null, modseq: null, at: null };
    const t = setup([mkFolder('INBOX'), mkFolder('Archive', { checkpoint: none })], undefined, {
      tickDriven: true,
    });
    await t.sched.runOn('acc', t.client);
    expect(t.withClientCalls).not.toHaveBeenCalled();
    expect(t.asked).toEqual(['INBOX', 'Archive']);
    expect(t.syncs).toEqual(['Archive']);
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'acc' }]);
  });

  it('holds a forced refresh of a tick-driven account for its next tick, touched folders first', async () => {
    const folders = ['INBOX', 'A', 'B', 'C', 'D', 'E', 'Touched'].map((p) => mkFolder(p));
    const t = setup(folders, undefined, { tickDriven: true });
    t.sched.scheduleCountRefresh('acc', ['Touched']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.withClientCalls).not.toHaveBeenCalled();
    expect(t.asked).toEqual([]);
    await t.sched.runOn('acc', t.client);
    expect(t.asked.slice(0, 2)).toEqual(['INBOX', 'Touched']);
  });

  it('keeps the 60 s cadence of rule 70 on a 15 s tick: STATUS is asked again only once it is due', async () => {
    const t = setup([mkFolder('INBOX')], undefined, { tickDriven: true });
    await t.sched.runOn('acc', t.client);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      await t.sched.runOn('acc', t.client);
    }
    expect(t.asked).toEqual(['INBOX']);
    expect(t.events).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000);
    await t.sched.runOn('acc', t.client);
    expect(t.asked).toEqual(['INBOX', 'INBOX']);
  });

  it('runs STATUS on every tick of a 60 s interval, though each cycle starts a little after its tick', async () => {
    const t = setup([mkFolder('INBOX')], undefined, { tickDriven: true });
    // the tick's own sync ran first: the cycle starts 3 s into the tick
    await vi.advanceTimersByTimeAsync(3_000);
    await t.sched.runOn('acc', t.client);
    // the next tick, 60 s after the first, syncs for a second before its cycle
    await vi.advanceTimersByTimeAsync(58_000);
    await t.sched.runOn('acc', t.client);
    expect(t.asked).toEqual(['INBOX', 'INBOX']);
  });

  it('a forced refresh asked between two cycles still runs on the next tick, touched folders first', async () => {
    const folders = ['INBOX', 'A', 'B', 'C', 'D', 'E', 'Touched'].map((p) => mkFolder(p));
    const t = setup(folders, undefined, { tickDriven: true });
    await t.sched.runOn('acc', t.client);
    t.asked.length = 0;
    await vi.advanceTimersByTimeAsync(15_000);
    t.sched.scheduleCountRefresh('acc', ['Touched']);
    await vi.advanceTimersByTimeAsync(5_000);
    await t.sched.runOn('acc', t.client);
    expect(t.asked.slice(0, 2)).toEqual(['INBOX', 'Touched']);
    // honoured once: the tick after it is back on the 60 s cadence
    t.asked.length = 0;
    await vi.advanceTimersByTimeAsync(15_000);
    await t.sched.runOn('acc', t.client);
    expect(t.asked).toEqual([]);
  });

  it('a refresh asked while the tick runs its cycle is honoured on the next tick', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let calls = 0;
    const t = setup([mkFolder('INBOX')], () => (calls++ === 0 ? gate.then(() => goodAnswer) : goodAnswer), {
      tickDriven: true,
    });
    const run = t.sched.runOn('acc', t.client);
    await vi.advanceTimersByTimeAsync(0);
    t.sched.scheduleCountRefresh('acc', ['INBOX']);
    release();
    await run;
    await vi.advanceTimersByTimeAsync(15_000);
    await t.sched.runOn('acc', t.client);
    expect(t.asked).toEqual(['INBOX', 'INBOX']);
  });

  it('a failing account keeps its backoff on the tick too', async () => {
    const t = setup([mkFolder('INBOX')], () => ({ ...goodAnswer, unseen: 99 }), { tickDriven: true });
    await t.sched.runOn('acc', t.client);
    await t.sched.runOn('acc', t.client);
    expect(t.asked).toEqual(['INBOX']);
    await vi.advanceTimersByTimeAsync(60_000);
    await t.sched.runOn('acc', t.client);
    expect(t.asked).toEqual(['INBOX', 'INBOX']);
  });
});

describe('StatusScheduler and a removed account', () => {
  it('drops a refresh pending when the account went away, and one asked afterwards', async () => {
    let active = true;
    const t = setup([mkFolder('INBOX')], undefined, { active: () => active });
    t.sched.scheduleCountRefresh('acc', ['INBOX']);
    active = false;
    t.sched.forget('acc');
    await vi.advanceTimersByTimeAsync(10_000);
    // a sync still in flight when the account was removed reports a change
    t.sched.scheduleCountRefresh('acc', ['INBOX']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.withClientCalls).not.toHaveBeenCalled();
    expect(t.warns).toEqual([]);
  });

  it('a cycle in flight when the account is removed ends without a warning, an event or another refresh', async () => {
    let active = true;
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const folders = ['INBOX', 'A', 'B'].map((p) => mkFolder(p));
    // the account row goes, and its connection with it
    const t = setup(
      folders,
      (p) => (p === 'INBOX' ? gate.then(() => Promise.reject(new Error('connection closed'))) : goodAnswer),
      {
        active: () => active,
      },
    );
    const run = t.sched.tick();
    await vi.advanceTimersByTimeAsync(0);
    t.sched.scheduleCountRefresh('acc'); // forceAgain
    active = false;
    t.sched.forget('acc');
    release();
    await run;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.asked).toEqual(['INBOX']);
    expect(t.withClientCalls).toHaveBeenCalledTimes(1);
    expect(t.events).toEqual([]);
    expect(t.warns).toEqual([]);
  });

  it('a cycle that cannot get a client for a removed account is not reported as failed', async () => {
    let active = true;
    const t = setup([mkFolder('INBOX')], undefined, {
      active: () => active,
      noClient: () => {
        active = false;
        return new Error('IMAP account acc is not started');
      },
    });
    await t.sched.tick();
    expect(t.warns).toEqual([]);
    expect(t.events).toEqual([]);
  });
});

describe('StatusScheduler cadence (poll-only, #49)', () => {
  const paths = ['INBOX', ...Array.from({ length: 23 }, (_, i) => `F${String(i).padStart(2, '0')}`)];
  /** Counts older than their allowance, at this instant (the sample time is the attempt time here). */
  const staleNow = (folders: FolderState[], cadence: StatusCadence | null) =>
    folders
      .filter(
        (f) =>
          !f.attemptedAt ||
          Date.now() - f.attemptedAt.getTime() >
            folderAllowanceMs(f.path, folders.length, cadence, Date.now()),
      )
      .map((f) => f.path);

  it('grows the share of a late cycle, up to four times the regular one', () => {
    expect(rotationShare(Number.NEGATIVE_INFINITY)).toBe(5);
    expect(rotationShare(50_000)).toBe(5);
    expect(rotationShare(60_000)).toBe(5);
    expect(rotationShare(150_000)).toBe(13);
    expect(rotationShare(240_000)).toBe(20);
    expect(rotationShare(480_000)).toBe(20);
    // past 8 min (an outage, a sleep): no catch-up
    expect(rotationShare(480_001)).toBe(5);
    expect(rotationShare(3_600_000)).toBe(5);
  });

  it('measures the cycle and rotation of a tick-driven account', async () => {
    const folders = paths.map((p) => mkFolder(p));
    const t = setup(folders, undefined, { tickDriven: true });
    expect(t.sched.cadence('acc')).toBeNull();
    for (let i = 0; i < 12; i++) {
      await t.sched.runOn('acc', t.client);
      await vi.advanceTimersByTimeAsync(240_000);
    }
    const c = t.sched.cadence('acc');
    expect(c?.cycleMs).toBe(240_000);
    // 23 rotating folders, 20 a cycle: two cycles
    expect(c?.rotationMs).toBe(480_000);
    expect(t.sched.cadence('other')).toBeNull();
  });

  it('flags no folder of a healthy 24-folder rotation on a 240 s tick, and every one once it stalls', async () => {
    const folders = paths.map((p) => mkFolder(p));
    const t = setup(folders, undefined, { tickDriven: true });
    let fixedWouldFlag = 0;
    // two hours of ticks, the counts checked every 20 s after the first rotation
    for (let ms = 0; ms < 2 * 3_600_000; ms += 20_000) {
      if (ms % 240_000 === 0) await t.sched.runOn('acc', t.client);
      if (ms >= 15 * 60_000) {
        expect(staleNow(folders, t.sched.cadence('acc'))).toEqual([]);
        fixedWouldFlag += staleNow(folders, null).length;
      }
      await vi.advanceTimersByTimeAsync(20_000);
    }
    // the fixed allowances (60 s cycles) would have flagged healthy folders, INBOX included
    expect(fixedWouldFlag).toBeGreaterThan(0);

    // The ticks stop (connection lost, engine wedged): within three cycles and one more, all of them are stale.
    await vi.advanceTimersByTimeAsync(4 * 240_000);
    expect(staleNow(folders, t.sched.cadence('acc'))).toEqual(paths);
  });

  it('keeps measuring when one folder fails every time', async () => {
    const folders = paths.map((p) => mkFolder(p));
    const t = setup(folders, (p) => (p === 'F03' ? new Error('NO STATUS') : goodAnswer), {
      tickDriven: true,
    });
    for (let i = 0; i < 20; i++) {
      await t.sched.runOn('acc', t.client);
      await vi.advanceTimersByTimeAsync(240_000);
    }
    const c = t.sched.cadence('acc');
    expect(c).not.toBeNull();
    expect(Date.now() - (c?.lastCycleAt ?? 0)).toBeLessThanOrEqual(240_000);
  });
});

describe('StatusScheduler load on the server (review of #49 cadence)', () => {
  const many = (n: number) => [
    'INBOX',
    ...Array.from({ length: n - 1 }, (_, i) => `M${String(i).padStart(2, '0')}`),
  ];
  const never = () => new Promise<never>(() => {});

  it('backs off after a STATUS timeout even when INBOX answered: logins over 30 min stay at the base', async () => {
    // INBOX answers, every other folder hangs: the 10 s timeout closes the connection each cycle.
    const t = setup(
      many(24).map((p) => mkFolder(p)),
      (p) => (p === 'INBOX' ? goodAnswer : never()),
    );
    for (let ms = 0; ms < 30 * 60_000; ms += 10_000) {
      void t.sched.tick();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    // backoff 60, 120, 240, 480, 600, 600... s: 6 cycles in 30 min on the base, one login each
    expect(t.withClientCalls.mock.calls.length).toBeLessThanOrEqual(6);
    expect(t.closed.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('keeps the regular share on a slow persistent account: 61 folders at 8 s per STATUS', async () => {
    const t = setup(
      many(61).map((p) => mkFolder(p)),
      () => new Promise((r) => setTimeout(() => r(goodAnswer), 8_000)),
    );
    for (let ms = 0; ms < 60 * 60_000; ms += 10_000) {
      void t.sched.tick();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    // 6 STATUS of 8 s, then 60 s: one cycle every ~108 s, about 3.3 STATUS a minute
    expect(t.asked.length / 60).toBeLessThanOrEqual(3.5);
    // never more than INBOX and 5 rotating folders in a cycle
    expect(rotationShare(Number.POSITIVE_INFINITY)).toBe(5);
  });

  it('takes no catch-up burst on a tick-driven account right after a backoff', async () => {
    let down = true;
    const folders = many(30).map((p) => mkFolder(p));
    const t = setup(folders, () => (down ? new Error('NO server down') : goodAnswer), { tickDriven: true });
    await t.sched.runOn('acc', t.client); // first cycle: full pass, everything fails
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(240_000);
      await t.sched.runOn('acc', t.client);
    }
    down = false;
    await vi.advanceTimersByTimeAsync(600_000);
    t.asked.length = 0;
    await t.sched.runOn('acc', t.client);
    expect(t.asked.length).toBeLessThanOrEqual(6);
    // the next late cycle of the healthy account may catch up again
    await vi.advanceTimersByTimeAsync(240_000);
    t.asked.length = 0;
    await t.sched.runOn('acc', t.client);
    expect(t.asked.length).toBe(21);
  });
});

describe('StatusScheduler tick-mode cap (review of #437)', () => {
  const many = (n: number) => [
    'INBOX',
    ...Array.from({ length: n - 1 }, (_, i) => `K${String(i).padStart(2, '0')}`),
  ];

  it('never sends more than 21 STATUS in one tick-driven cycle, touched folders included', async () => {
    expect(MAX_TICK_CYCLE_STATUS).toBe(21);
    const paths = many(80);
    const t = setup(
      paths.map((p) => mkFolder(p)),
      undefined,
      { tickDriven: true },
    );
    await t.sched.runOn('acc', t.client); // first cycle: the widest share, still capped
    expect(t.asked.length).toBeLessThanOrEqual(21);
    // late cycles (4 min, the widest share) with 30 folders touched before each one
    let worst = 0;
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(240_000);
      t.sched.scheduleCountRefresh('acc', paths.slice(1 + i, 31 + i));
      t.asked.length = 0;
      await t.sched.runOn('acc', t.client);
      worst = Math.max(worst, t.asked.length);
      // the rotation keeps its regular share: activity cannot starve it
      const touched = new Set(paths.slice(1 + i, 31 + i));
      expect(t.asked.filter((p) => p !== 'INBOX' && !touched.has(p)).length).toBeGreaterThanOrEqual(5);
    }
    expect(worst).toBeLessThanOrEqual(21);
  });

  it('does not catch up after a long gap: INBOX and the regular 5', async () => {
    const t = setup(
      many(60).map((p) => mkFolder(p)),
      undefined,
      { tickDriven: true },
    );
    await t.sched.runOn('acc', t.client);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    t.asked.length = 0;
    await t.sched.runOn('acc', t.client);
    expect(t.asked).toHaveLength(6);
  });

  it('a touched folder cut by the cap is kept for the next cycles, not dropped', async () => {
    const paths = many(60);
    const t = setup(
      paths.map((p) => mkFolder(p)),
      undefined,
      { tickDriven: true },
    );
    await t.sched.runOn('acc', t.client);
    await vi.advanceTimersByTimeAsync(240_000);
    const touched = paths.slice(1, 31);
    t.sched.scheduleCountRefresh('acc', touched);
    t.asked.length = 0;
    await t.sched.runOn('acc', t.client);
    expect(t.asked).toHaveLength(21);
    const cut = touched.filter((p) => !t.asked.includes(p));
    expect(cut.length).toBeGreaterThan(0);
    t.asked.length = 0;
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(60_000);
      await t.sched.runOn('acc', t.client);
    }
    for (const p of cut) expect(t.asked).toContain(p);
  });
});

describe('StatusScheduler.observeOn (counts after the user own change)', () => {
  it('asks the changed folders on the given session at once, even tick-driven, and announces the counts', async () => {
    const t = setup([mkFolder('INBOX'), mkFolder('A'), mkFolder('B')], () => goodAnswer, {
      tickDriven: true,
    });
    await t.sched.observeOn('acc', t.client, ['A']);
    expect(t.asked).toEqual(['A']);
    expect(t.samples).toEqual(['A']);
    expect(t.withClientCalls).not.toHaveBeenCalled();
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'acc' }]);
  });

  it('leaves the cycle state alone: the next tick still runs the regular cycle', async () => {
    const t = setup([mkFolder('INBOX'), mkFolder('A')]);
    await t.sched.observeOn('acc', t.client, ['INBOX']);
    t.asked.length = 0;
    await t.sched.tick();
    expect(t.asked).toEqual(['INBOX', 'A']);
  });

  it('asks nothing for a folder that is not selectable or synced, nor for a stopped account', async () => {
    const t = setup([mkFolder('INBOX')]);
    await t.sched.observeOn('acc', t.client, ['Gone']);
    const stopped = setup([mkFolder('INBOX')], () => goodAnswer, { active: () => false });
    await stopped.sched.observeOn('acc', stopped.client, ['INBOX']);
    expect([...t.asked, ...stopped.asked]).toEqual([]);
    expect([...t.events, ...stopped.events]).toEqual([]);
  });

  it('never throws: a failed or timed out STATUS leaves the counts and the folder error to the cycles', async () => {
    const failing = setup([mkFolder('INBOX')], () => new Error('NO'));
    await expect(failing.sched.observeOn('acc', failing.client, ['INBOX'])).resolves.toBe(false);
    expect(failing.errors).toEqual([]);
    expect(failing.events).toEqual([]);

    const hung = setup([mkFolder('INBOX')], () => new Promise(() => {}));
    const done = hung.sched.observeOn('acc', hung.client, ['INBOX']);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(done).resolves.toBe(false);
    expect(hung.closed).toHaveBeenCalled();
    expect(hung.events).toEqual([]);
  });
});

describe('StatusScheduler.observeOn announce: false', () => {
  it('stores the sample and leaves folder_counts to announceCounts', async () => {
    const t = setup([mkFolder('INBOX')]);
    await expect(t.sched.observeOn('acc', t.client, ['INBOX'], { announce: false })).resolves.toBe(true);
    expect(t.samples).toEqual(['INBOX']);
    expect(t.events).toEqual([]);
    t.sched.announceCounts('acc');
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'acc' }]);
  });
});
