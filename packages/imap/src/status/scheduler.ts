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
  PROMPT_MIN_GAP_MS,
  PROMPT_REFRESH_DELAY_MS,
  pickCycleFolders,
  STATUS_TIMEOUT_MS,
  type StatusSample,
  validateStatus,
} from './rules.ts';
import type { StatusStore } from './store.ts';

/** How early a tick may come and still run a cycle that is due by the 60 s cadence. */
const TICK_EARLY_TOLERANCE_MS = 10_000;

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
  /**
   * Accounts the engine still runs. A refresh asked for any other (stopped, or its row deleted) is
   * dropped, and a cycle in flight when it went away ends without a word. Default: all of them.
   */
  active?: (accountId: string) => boolean;
  /** Ticks of the driver, rule 70 says 10 s. */
  tickMs?: number;
  now?: () => number;
};

type AccountState = {
  nextCheck: number;
  failures: number;
  running: boolean;
  /** Start of the last rotation cycle (a prompt cycle leaves it alone). */
  lastStart: number;
  /** Start of the last cycle of any kind. */
  lastAnyStart: number;
  forceAgain: boolean;
  /** The refresh `forceAgain` asks for is a prompt one. */
  promptAgain: boolean;
  /** The armed timer is a prompt refresh. */
  prompt: boolean;
  /** The next cycle asks every selectable folder, not one batch. */
  full: boolean;
  /** Tick-driven only: a refresh was asked since the last cycle, the next tick runs it even if not due. */
  forced: boolean;
  changed: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
};

type CycleResult = {
  observed: number;
  failed: number;
  /** Folders STATUS found in need of a sync, asked for once the cycle's session is back in the pool. */
  candidates: { folder: FolderState; sample: StatusSample }[];
};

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

  /** The account is gone: its pending refresh is dropped, and a cycle in flight ends quietly. */
  forget(accountId: string): void {
    const s = this.accountsState.get(accountId);
    if (s?.timer) clearTimeout(s.timer);
    this.accountsState.delete(accountId);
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
   *
   * `prompt` (new mail, a read or star change: what the unread counter shows) refreshes after
   * `PROMPT_REFRESH_DELAY_MS` instead, at most once per `PROMPT_MIN_GAP_MS`, and asks only INBOX and the
   * touched folders. A tick-driven account runs it on its next tick, which for new mail is the tick that
   * found it, right after its INBOX sync.
   */
  scheduleCountRefresh(accountId: string, folders: string[] = [], opts: { prompt?: boolean } = {}): void {
    if (!this.isActive(accountId)) return;
    const s = this.state(accountId);
    for (const f of folders) s.changed.add(f);
    const prompt = opts.prompt === true;
    if (s.running) {
      s.forceAgain = true;
      if (prompt) s.promptAgain = true;
      return;
    }
    if (prompt && this.deps.tickDriven?.(accountId)) {
      s.forced = true;
      return;
    }
    if (s.timer) {
      // an armed forced refresh is brought forward by a prompt one, never pushed back
      if (!prompt || s.prompt) return;
      clearTimeout(s.timer);
    }
    s.prompt = prompt;
    s.timer = setTimeout(
      () => {
        s.timer = null;
        this.fireForced(accountId);
      },
      prompt ? PROMPT_REFRESH_DELAY_MS : FORCED_REFRESH_DELAY_MS,
    );
  }

  /**
   * A cycle over every selectable folder, started now: when an account connects, its counts are known
   * after one round of STATUS instead of after the first tick and a whole rotation.
   */
  fullPass(accountId: string): void {
    if (!this.isActive(accountId)) return;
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
    s.prompt = false;
    void this.runTracked(accountId);
  }

  /**
   * Runs the account's cycle on `client`, the connection its sync tick already holds, when it is due: the
   * 60 s cadence of rule 70 holds whatever the sync interval, but a refresh asked since the last cycle
   * runs on the next tick. A failing account keeps its backoff either way.
   */
  async runOn(accountId: string, client: ImapFlow): Promise<void> {
    const s = this.state(accountId);
    const now = this.now();
    // Due from the start of the last cycle, not its end: that cycle ran after its tick's sync, so a
    // tick at the same interval would always come a little early and STATUS would run every other one.
    const due =
      s.failures > 0
        ? now >= s.nextCheck
        : s.forced || now >= s.lastStart + STATUS_INTERVAL_MS - TICK_EARLY_TOLERANCE_MS;
    if (s.running || !due) return;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    s.prompt = false;
    s.forced = false;
    await this.runTracked(accountId, client);
  }

  private fireForced(accountId: string): void {
    if (!this.isActive(accountId)) return;
    const s = this.state(accountId);
    const prompt = s.prompt;
    // the touched folders stay noted: the account's next tick checks them first, due or not
    if (this.deps.tickDriven?.(accountId)) {
      s.prompt = false;
      s.forced = true;
      return;
    }
    if (s.running) {
      s.prompt = false;
      s.forceAgain = true;
      if (prompt) s.promptAgain = true;
      return;
    }
    const now = this.now();
    if (s.failures > 0 && now < s.nextCheck) {
      s.prompt = false;
      return; // a failing account keeps its backoff
    }
    // Held, not dropped, when the previous cycle started less than 5 s ago (1 s for a prompt one).
    const earliest = prompt ? s.lastAnyStart + PROMPT_MIN_GAP_MS : s.lastStart + FORCED_REFRESH_DELAY_MS;
    if (now < earliest) {
      s.timer = setTimeout(() => {
        s.timer = null;
        this.fireForced(accountId);
      }, earliest - now);
      return;
    }
    s.prompt = false;
    void this.runTracked(accountId, undefined, prompt);
  }

  private state(accountId: string): AccountState {
    let s = this.accountsState.get(accountId);
    if (!s) {
      s = {
        nextCheck: 0,
        failures: 0,
        running: false,
        lastStart: -Infinity,
        lastAnyStart: -Infinity,
        forceAgain: false,
        promptAgain: false,
        prompt: false,
        full: false,
        forced: false,
        changed: new Set(),
        timer: null,
      };
      this.accountsState.set(accountId, s);
    }
    return s;
  }

  private runTracked(accountId: string, client?: ImapFlow, narrow = false): Promise<void> {
    const p = this.runCycle(accountId, client, narrow).finally(() => this.inflight.delete(p));
    this.inflight.add(p);
    return p;
  }

  /** `narrow`: a prompt cycle, INBOX and the touched folders only; the rotation keeps its cadence. */
  private async runCycle(accountId: string, client?: ImapFlow, narrow = false): Promise<void> {
    const s = this.state(accountId);
    s.running = true;
    s.lastAnyStart = this.now();
    if (!narrow) s.lastStart = s.lastAnyStart;
    const changed = new Set(s.changed);
    s.changed.clear();
    const full = !narrow && s.full;
    if (!narrow) s.full = false;
    let result: CycleResult = { observed: 0, failed: 1, candidates: [] };
    try {
      result = client
        ? await this.cycle(accountId, client, changed, full, narrow)
        : await this.deps.withClient(accountId, (c) => this.cycle(accountId, c, changed, full, narrow));
    } catch (err) {
      if (this.gone(accountId, s)) {
        this.deps.log.debug({ err, accountId }, 'folder status: account removed during its cycle');
        return;
      }
      // The client could not be had (cooldown, auth, closed): the whole cycle failed.
      this.deps.log.warn({ err, accountId }, 'folder status: cycle failed');
      for (const f of changed) s.changed.add(f);
      if (full) s.full = true;
    } finally {
      s.running = false;
    }
    if (this.gone(accountId, s)) return;
    // After the lease, not inside it: a sync asked for while STATUS still held the pooled session would log in
    // a second one, which then sat unused until its idle TTL closed it, at every membership check.
    let queued = 0;
    for (const { folder } of orderSyncCandidates(result.candidates)) {
      if (queued >= MAX_SYNCS_QUEUED_PER_CYCLE) break;
      if (this.deps.requestSync(accountId, folder.path)) queued += 1;
    }
    if (result.failed > 0) {
      s.failures += 1;
      s.nextCheck = this.now() + accountBackoffMs(s.failures);
    } else {
      s.failures = 0;
      if (!narrow) s.nextCheck = this.now() + STATUS_INTERVAL_MS;
    }
    if (result.observed > 0 || result.failed > 0) this.deps.emit(accountId, ws.folderCounts(accountId));
    if (s.forceAgain) {
      const prompt = s.promptAgain;
      s.forceAgain = false;
      s.promptAgain = false;
      if (this.deps.tickDriven?.(accountId)) s.forced = true;
      else this.scheduleCountRefresh(accountId, [], { prompt });
    }
  }

  private isActive(accountId: string): boolean {
    return this.deps.active?.(accountId) ?? true;
  }

  /** Stopped or forgotten while `s` was its state. */
  private gone(accountId: string, s: AccountState): boolean {
    return !this.isActive(accountId) || this.accountsState.get(accountId) !== s;
  }

  private async cycle(
    accountId: string,
    client: ImapFlow,
    changed: Set<string>,
    full: boolean,
    narrow = false,
  ): Promise<CycleResult> {
    const { store, log } = this.deps;
    const s = this.state(accountId);
    const folders = await store.listSelectable(accountId);
    const batch = pickCycleFolders(folders, changed, full ? Number.POSITIVE_INFINITY : undefined, narrow);
    const inBatch = new Set(batch.map((f) => f.path));
    // Touched folders beyond this cycle's share wait for the next one; a folder gone from the list is dropped.
    for (const f of folders) if (changed.has(f.path) && !inBatch.has(f.path)) s.changed.add(f.path);
    const result: CycleResult = { observed: 0, failed: 0, candidates: [] };
    const candidates = result.candidates;
    const reached = new Set<string>();

    for (const folder of batch) {
      if (!this.isActive(accountId)) break;
      reached.add(folder.path);
      const revision = await store.nextRevision();
      let sample: StatusSample | null;
      try {
        sample = await this.status(client, folder.path);
      } catch (err) {
        if (!this.isActive(accountId)) break; // removed meanwhile, its connection with it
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

    if (!this.isActive(accountId)) return { ...result, candidates: [] };
    // Folders the cycle never reached are noted again for the next one.
    // An interrupted full pass is run again in full.
    for (const f of batch) if (!reached.has(f.path)) s.changed.add(f.path);
    if (full && reached.size < batch.length) s.full = true;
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
