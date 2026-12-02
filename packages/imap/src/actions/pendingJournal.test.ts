import { describe, expect, it, vi } from 'vitest';
import { FlagPushQueue, LOCAL_WINS_WINDOW_MS } from './flagPush.ts';
import { MarkAllReadQueue, markAllReadOpOf } from './markAllReadQueue.ts';
import {
  PendingJournal,
  type PendingPushStore,
  type PendingRow,
  type PendingWrite,
} from './pendingJournal.ts';

function memoryStore(opts: { insertDelayMs?: number } = {}) {
  const rows = new Map<string, PendingWrite>();
  let next = 1;
  const store: PendingPushStore = {
    async insert(row) {
      if (opts.insertDelayMs) await new Promise((r) => setTimeout(r, opts.insertDelayMs));
      const id = String(next++);
      rows.set(id, { ...row });
      return id;
    },
    async update(id, row) {
      if (!rows.has(id)) return false;
      rows.set(id, { ...row });
      return true;
    },
    async remove(id) {
      rows.delete(id);
    },
    async load(accountId) {
      return [...rows].filter(([, r]) => r.accountId === accountId).map(([id, r]) => ({ ...r, id }));
    },
  };
  return { store, rows };
}

const write = (over: Partial<PendingWrite> = {}): PendingWrite => ({
  accountId: 'a',
  folder: 'INBOX',
  uid: 1,
  uidValidity: 7,
  messageId: '<m@x>',
  addFlags: ['\\Seen'],
  removeFlags: [],
  uidCeiling: null,
  attempts: 0,
  createdAt: new Date(0),
  ...over,
});

describe('PendingJournal', () => {
  it('drops the row an insert still in flight writes', async () => {
    const { store, rows } = memoryStore({ insertDelayMs: 20 });
    const journal = new PendingJournal(store, { warn() {} });
    journal.save('k', write());
    journal.drop('k');
    await journal.settled();
    expect(rows.size).toBe(0);
  });

  it('updates the key row instead of adding one, and inserts again once dropped', async () => {
    const { store, rows } = memoryStore();
    const journal = new PendingJournal(store, { warn() {} });
    journal.save('k', write());
    journal.save('k', write({ attempts: 3 }));
    await journal.settled();
    expect([...rows.values()].map((r) => r.attempts)).toEqual([3]);
    journal.drop('k');
    journal.save('k', write({ attempts: 0 }));
    await journal.settled();
    expect([...rows.keys()]).toEqual(['2']);
  });

  it('logs a write the database refused, and keeps going', async () => {
    const { store } = memoryStore();
    store.insert = async () => {
      throw new Error('relation "pending_flag_pushes" does not exist');
    };
    const warn = vi.fn();
    const journal = new PendingJournal(store, { warn });
    journal.save('k', write());
    await journal.settled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not saved'), expect.anything());
  });
});

describe('FlagPushQueue with a journal', () => {
  const at = { folder: 'INBOX', uid: 4, uidValidity: 7, messageId: '<m@x>' };
  const op = { accountId: 'a', messageId: 'row4', flag: 'read' as const, value: false, at };

  it('keeps an op in the journal until the server takes it, with its attempts', async () => {
    const { store, rows } = memoryStore();
    const journal = new PendingJournal(store, { warn() {} });
    let fail = true;
    const q = new FlagPushQueue(
      {
        isConnected: () => true,
        push: async () => {
          if (fail) throw new Error('down');
          return true;
        },
        bumpMarker: async () => {},
        clearMarker: async () => {},
      },
      undefined,
      journal,
    );
    q.enqueue(op);
    await q.reconcile();
    await journal.settled();
    expect([...rows.values()]).toMatchObject([
      { folder: 'INBOX', uid: 4, uidValidity: 7, messageId: '<m@x>', addFlags: [], removeFlags: ['\\Seen'] },
    ]);
    expect([...rows.values()][0]?.attempts).toBe(1);
    fail = false;
    await q.reconcile();
    await journal.settled();
    expect(rows.size).toBe(0);
  });

  it('leaves a later click and its row alone when an earlier push settles', async () => {
    const { store, rows } = memoryStore();
    const journal = new PendingJournal(store, { warn() {} });
    const clearMarker = vi.fn(async () => {});
    let q: FlagPushQueue | null = null;
    q = new FlagPushQueue(
      {
        isConnected: () => true,
        push: async () => {
          // the user clicks again while the first value is on its way
          q?.enqueue({ ...op, value: true });
          return true;
        },
        bumpMarker: async () => {},
        clearMarker,
      },
      undefined,
      journal,
    );
    q.enqueue(op);
    await q.reconcile();
    await journal.settled();
    expect(q.size).toBe(1);
    expect(clearMarker).not.toHaveBeenCalled();
    expect([...rows.values()]).toMatchObject([{ addFlags: ['\\Seen'], removeFlags: [] }]);
  });

  it('removes a restored op row once it is pushed, and restores nothing over a queued op', async () => {
    const { store, rows } = memoryStore();
    rows.set('9', write({ uid: 4 }));
    const journal = new PendingJournal(store, { warn() {} });
    const q = new FlagPushQueue(
      {
        isConnected: () => true,
        push: async () => true,
        bumpMarker: async () => {},
        clearMarker: async () => {},
      },
      undefined,
      journal,
    );
    expect(q.restore({ ...op, value: true, attempts: 5 }, '9')).toBe(true);
    expect(q.restore({ ...op, value: true, attempts: 5 }, '9')).toBe(false);
    await q.reconcile();
    await journal.settled();
    expect(rows.size).toBe(0);
  });
});

describe('MarkAllReadQueue with a journal', () => {
  const since = new Date(1_000_000);
  const op = () => ({ accountId: 'a', folder: 'INBOX', uidCeiling: 10, uidValidity: 7, since });

  it('journals a queued op with its ceiling and click time, and drops it once the server took it', async () => {
    const { store, rows } = memoryStore();
    const journal = new PendingJournal(store, { warn() {} });
    let fail = true;
    const q = new MarkAllReadQueue(
      {
        isConnected: () => true,
        run: async () => {
          if (fail) throw new Error('down');
          return { marked: 1, skipped: 0, uidCeiling: 10 };
        },
        hold: async () => {},
      },
      undefined,
      journal,
    );
    q.enqueue(op());
    await q.reconcile();
    await journal.settled();
    const [row] = [...rows.entries()].map(([id, r]): PendingRow => ({ ...r, id }));
    expect(row).toMatchObject({
      uid: null,
      uidCeiling: 10,
      uidValidity: 7,
      addFlags: ['\\Seen'],
      attempts: 1,
      createdAt: new Date(since.getTime() + LOCAL_WINS_WINDOW_MS),
    });
    // read back after a restart, the row is the same op
    expect(row && markAllReadOpOf({ ...row, uidCeiling: 10 })).toEqual(op());
    fail = false;
    await q.reconcile();
    await journal.settled();
    expect(rows.size).toBe(0);
  });

  it('holds a restored op and removes its row once it reaches the server', async () => {
    const { store, rows } = memoryStore();
    rows.set('3', write({ uid: null, uidCeiling: 10 }));
    const journal = new PendingJournal(store, { warn() {} });
    const hold = vi.fn(async () => {});
    const q = new MarkAllReadQueue(
      { isConnected: () => true, run: async () => ({ marked: 1, skipped: 0, uidCeiling: 10 }), hold },
      undefined,
      journal,
    );
    expect(q.restore(op(), 2, '3')).toBe(true);
    expect(q.restore(op(), 2, '3')).toBe(false);
    await q.tick();
    await journal.settled();
    expect(hold).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(0);
  });
});
