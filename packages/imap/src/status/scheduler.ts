import type { Logger } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { type WsEvent, ws } from '../events/index.ts';
import { STATUS_INTERVAL_MS } from '../sync/counts.ts';
import {
  accountBackoffMs,
  FORCED_REFRESH_DELAY_MS,
  type FolderState,
  folderRowNeedsSync,
  MAX_SYNCS_QUEUED_PER_CYCLE,
  orderSyncCandidates,
  pickCycleFolders,
  STATUS_TIMEOUT_MS,
  type StatusSample,
  validateStatus,
} from './rules.ts';
import type { StatusStore } from './store.ts';

/** Runs `fn` with an authenticated client that has no mailbox selected, so IDLE is left alone. */
export type WithClient = <T>(accountId: string, fn: (client: ImapFlow) => Promise<T>) => Promise<T>;

export type StatusSchedulerDeps = {
  store: StatusStore;
  withClient: WithClient;
  log: Logger;
  /** Enabled accounts that currently have a usable engine slot. */
  accounts: () => Promise<string[]>;
  emit: (accountId: string, event: WsEvent) => void;
  /**
   * Asks the sync engine to re-check a folder. Returns false when it will not (integrity run, backfill,
   * on-demand sync running, per-folder backoff, skip list): the scheduler then does not count it
   * against the per-cycle limit.
   */
  requestSync: (accountId: string, folder: string) => boolean;
  /**
   * Accounts whose cycles run on their own sync tick (poll-only: rule 20 keeps them inside the host's
   * connection budget). The scheduler never opens a client for them; a forced refresh waits for `runOn`.
   */
  tickDriven?: (accountId: string) => boolean;
  /** Ticks of the driver, rule 70 says 10 s. */
  tickMs?: number;
  now?: () => number;
};

type AccountState = {
  nextCheck: number;
  failures: number;
  running: boolean;
  lastStart: number;
  forceAgain: boolean;
  /** The next cycle asks every selectable folder, not one batch. */
  full: boolean;
  changed: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
};

type CycleResult = { observed: number; failed: number };

export class StatusScheduler {
  private readonly accountsState = new Map<string, AccountState>();
  private interval: ReturnType<typeof setInterval> | null = null;
  private readonly inflight = new Set<Promise<void>>();
  private readonly now: () => number;

  private readonly deps: StatusSchedulerDeps;

  constructor(deps: StatusSchedulerDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.interval) return;
    this.interval = setInterval(() => void this.tick(), this.deps.tickMs ?? 10_000);
    this.interval.unref?.();
  }

  async stop(): Promise<void> {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    for (const s of this.accountsState.values()) if (s.timer) clearTimeout(s.timer);
    await Promise.allSettled([...this.inflight]);
  }

  /** One scheduler tick: runs the cycle of every account whose next check is due. */
  async tick(): Promise<void> {
    let ids: string[];
    try {
      ids = await this.deps.accounts();
    } catch (err) {
      this.deps.log.warn({ err }, 'folder status: cannot list accounts');
      return;
    }
    const now = this.now();
    await Promise.all(
      ids.map((id) => {
        const s = this.state(id);
        return !s.running && now >= s.nextCheck ? this.runTracked(id) : undefined;
      }),
    );
  }

  /**
   * Rule 70: after a mutation, refresh within 5 s, with the touched folders queued first. Throttled, not
   * debounced: a request while the timer is armed only adds its folders, so steady activity cannot push
   * the refresh back forever. It never overrides the backoff of a failing account.
   */
  scheduleCountRefresh(accountId: string, folders: string[] = []): void {
    const s = this.state(accountId);
    for (const f of folders) s.changed.add(f);
    if (s.running) {
      s.forceAgain = true;
      return;
    }
    if (s.timer) return;
    s.timer = setTimeout(() => {
      s.timer = null;
      this.fireForced(accountId);
    }, FORCED_REFRESH_DELAY_MS);
  }

  /**
   * A cycle over every selectable folder, started now: when an account connects, its counts are known
   * after one round of STATUS instead of after the first tick and a whole rotation.
   */
  fullPass(accountId: string): void {
    const s = this.state(accountId);
    s.full = true;
    if (s.running) {
      s.forceAgain = true;
      return;
    }
    if (s.timer) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    void this.runTracked(accountId);
  }

  /**
   * Runs the account's cycle now on `client`, the connection its sync tick already holds. Every tick of a
   * tick-driven account gets one (its sync interval paces it), except while a failing account backs off.
   */
  async runOn(accountId: string, client: ImapFlow): Promise<void> {
    const s = this.state(accountId);
    if (s.running || (s.failures > 0 && this.now() < s.nextCheck)) return;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    await this.runTracked(accountId, client);
  }

  private fireForced(accountId: string): void {
    const s = this.state(accountId);
    // the touched folders stay noted: the account's next tick checks them first
    if (this.deps.tickDriven?.(accountId)) return;
    if (s.running) {
      s.forceAgain = true;
      return;
    }
    const now = this.now();
    if (s.failures > 0 && now < s.nextCheck) return; // a failing account keeps its backoff
    // Held, not dropped, when the previous cycle started less than 5 s ago.
    const earliest = s.lastStart + FORCED_REFRESH_DELAY_MS;
    if (now < earliest) {
      s.timer = setTimeout(() => {
        s.timer = null;
        this.fireForced(accountId);
      }, earliest - now);
      return;
    }
    void this.runTracked(accountId);
  }

  private state(accountId: string): AccountState {
    let s = this.accountsState.get(accountId);
    if (!s) {
      s = {
        nextCheck: 0,
        failures: 0,
        running: false,
        lastStart: -Infinity,
        forceAgain: false,
        full: false,
        changed: new Set(),
        timer: null,
      };
      this.accountsState.set(accountId, s);
    }
    return s;
  }

  private runTracked(accountId: string, client?: ImapFlow): Promise<void> {
    const p = this.runCycle(accountId, client).finally(() => this.inflight.delete(p));
    this.inflight.add(p);
    return p;
  }

  private async runCycle(accountId: string, client?: ImapFlow): Promise<void> {
    const s = this.state(accountId);
    s.running = true;
    s.lastStart = this.now();
    const changed = new Set(s.changed);
    s.changed.clear();
    const full = s.full;
    s.full = false;
    let result: CycleResult = { observed: 0, failed: 1 };
    try {
      result = client
        ? await this.cycle(accountId, client, changed, full)
        : await this.deps.withClient(accountId, (c) => this.cycle(accountId, c, changed, full));
    } catch (err) {
      // The client could not be had (cooldown, auth, closed): the whole cycle failed.
      this.deps.log.warn({ err, accountId }, 'folder status: cycle failed');
      for (const f of changed) s.changed.add(f);
      if (full) s.full = true;
    } finally {
      s.running = false;
    }
    if (result.failed > 0) {
      s.failures += 1;
      s.nextCheck = this.now() + accountBackoffMs(s.failures);
    } else {
      s.failures = 0;
      s.nextCheck = this.now() + STATUS_INTERVAL_MS;
    }
    if (result.observed > 0 || result.failed > 0) this.deps.emit(accountId, ws.folderCounts(accountId));
    if (s.forceAgain) {
      s.forceAgain = false;
      if (!this.deps.tickDriven?.(accountId)) this.scheduleCountRefresh(accountId);
    }
  }

  private async cycle(
    accountId: string,
    client: ImapFlow,
    changed: Set<string>,
    full: boolean,
  ): Promise<CycleResult> {
    const { store, log } = this.deps;
    const s = this.state(accountId);
    const folders = await store.listSelectable(accountId);
    const batch = pickCycleFolders(folders, changed, full ? Number.POSITIVE_INFINITY : undefined);
    const inBatch = new Set(batch.map((f) => f.path));
    // Touched folders beyond this cycle's share wait for the next one; a folder gone from the list is dropped.
    for (const f of folders) if (changed.has(f.path) && !inBatch.has(f.path)) s.changed.add(f.path);
    const result: CycleResult = { observed: 0, failed: 0 };
    const candidates: { folder: FolderState; sample: StatusSample }[] = [];
    const reached = new Set<string>();

    for (const folder of batch) {
      reached.add(folder.path);
      const revision = await store.nextRevision();
      let sample: StatusSample | null;
      try {
        sample = await this.status(client, folder.path);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await store.recordError(folder.id, revision, message);
        result.failed += 1;
        log.warn({ accountId, folder: folder.path, err }, 'folder status: STATUS failed');
        if (err instanceof StatusTimeout) break; // closed connection: the rest waits for the next cycle
        continue;
      }
      if (!sample) {
        await store.recordError(folder.id, revision, 'STATUS answer is not consistent');
        result.failed += 1;
        log.warn({ accountId, folder: folder.path }, 'folder status: inconsistent STATUS answer, skipped');
        continue;
      }
      const stored = await store.recordSample(folder.id, revision, sample);
      if (!stored) continue; // a newer sample is already there
      result.observed += 1;
      if (folderRowNeedsSync(folder, sample, new Date(this.now()))) candidates.push({ folder, sample });
    }

    // Folders the cycle never reached are noted again for the next one.
    // An interrupted full pass is run again in full.
    for (const f of batch) if (!reached.has(f.path)) s.changed.add(f.path);
    if (full && reached.size < batch.length) s.full = true;

    let queued = 0;
    for (const { folder } of orderSyncCandidates(candidates)) {
      if (queued >= MAX_SYNCS_QUEUED_PER_CYCLE) break;
      if (this.deps.requestSync(accountId, folder.path)) queued += 1;
    }
    return result;
  }

  private async status(client: ImapFlow, path: string): Promise<StatusSample | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          client.close();
        } catch {
          // already gone
        }
        reject(new StatusTimeout(path));
      }, STATUS_TIMEOUT_MS);
    });
    try {
      const raw = await Promise.race([
        client.status(path, {
          messages: true,
          unseen: true,
          uidNext: true,
          uidValidity: true,
          highestModseq: true,
        }),
        timeout,
      ]);
      return raw ? validateStatus(raw) : null;
    } finally {
      clearTimeout(timer);
    }
  }
}

class StatusTimeout extends Error {
  constructor(path: string) {
    super(`STATUS ${path} timed out after ${STATUS_TIMEOUT_MS} ms`);
  }
}
