import { type ActionLogger, KeyedMutex } from './types.ts';

/**
 * A flag change the server has not confirmed yet, as `pending_flag_pushes` keeps it (@plimail/core
 * migrations). One message (`uid` set, one flag in `addFlags` or `removeFlags`) or a folder up to
 * `uidCeiling` (mark all read).
 */
export type PendingWrite = {
  accountId: string;
  folder: string;
  uid: number | null;
  uidValidity: number | null;
  messageId: string | null;
  addFlags: string[];
  removeFlags: string[];
  uidCeiling: number | null;
  attempts: number;
  createdAt: Date;
};

export type PendingRow = PendingWrite & { id: string };

export interface PendingPushStore {
  insert(row: PendingWrite): Promise<string>;
  /** False when the row is no longer there. */
  update(id: string, row: PendingWrite): Promise<boolean>;
  remove(id: string): Promise<void>;
  /** The account's rows, oldest first. */
  load(accountId: string): Promise<PendingRow[]>;
}

/**
 * Mirrors a queue into the store, so its operations outlive the process. Writes of one queue key run in
 * order (a drop never overtakes the insert it removes). A failed write is logged and the operation stays
 * queued in memory: only a restart before the server takes it loses it.
 */
export class PendingJournal {
  private readonly ids = new Map<string, string>();
  private readonly order = new KeyedMutex();
  private readonly inflight = new Set<Promise<unknown>>();
  private readonly store: PendingPushStore;
  private readonly log: ActionLogger;

  constructor(store: PendingPushStore, log: ActionLogger) {
    this.store = store;
    this.log = log;
  }

  /** Inserts the key's row, or updates the one it already has. */
  save(key: string, row: PendingWrite): void {
    this.write(
      key,
      'pending flag push not saved: a restart before the server takes it loses it',
      async () => {
        const id = this.ids.get(key);
        if (id !== undefined && (await this.store.update(id, row))) return;
        this.ids.set(key, await this.store.insert(row));
      },
    );
  }

  /** The key's operation reached the server or was given up. */
  drop(key: string): void {
    this.write(key, 'pending flag push not removed: it runs again after a restart', async () => {
      const id = this.ids.get(key);
      if (id === undefined) return;
      this.ids.delete(key);
      await this.store.remove(id);
    });
  }

  /** A row loaded after a restart now backs the key's operation. */
  adopt(key: string, id: string): void {
    this.ids.set(key, id);
  }

  /** Resolves once every write started so far is done. */
  async settled(): Promise<void> {
    while (this.inflight.size > 0) await Promise.all([...this.inflight]);
  }

  private write(key: string, failure: string, fn: () => Promise<void>): void {
    const done = this.order.run(key, fn).catch((error) => this.log.warn(failure, { error: String(error) }));
    this.inflight.add(done);
    void done.finally(() => this.inflight.delete(done));
  }
}
