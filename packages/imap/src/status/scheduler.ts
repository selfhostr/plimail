import type { Logger } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { type WsEvent, ws } from '../events/index.ts';
import { STATUS_FOLDER_BATCH, STATUS_INTERVAL_MS, type StatusCadence } from '../sync/counts.ts';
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
/** Weight of the newest gap in the smoothed cycle time. */
const CADENCE_ALPHA = 0.3;
/** A gap longer than this (a sleep, an outage) is counted as this much in the smoothed cycle time. */
const MAX_CADENCE_GAP_MS = 30 * 60_000;
/** Rotating folders a cycle may take when its cycles come late, as a multiple of the regular share. */
const MAX_SHARE_FACTOR = 4;
/** Past this gap (an outage, a sleep, a stopped account) a late cycle does not catch up: regular share. */
const LONG_GAP_MS = 2 * MAX_SHARE_FACTOR * STATUS_INTERVAL_MS;
/**
 * Most STATUS one cycle of a tick-driven account sends, INBOX and touched folders included: the regular
 * cycle's 6 at most `MAX_SHARE_FACTOR` times over the rotation, never more whatever the gap or the activity.
 */
export const MAX_TICK_CYCLE_STATUS = 1 + MAX_SHARE_FACTOR * (STATUS_FOLDER_BATCH - 1);

/**
 * Rotating folders (INBOX and the touched ones aside) a cycle asks, given the time since the last rotation
 * cycle started. Cycles come every 60 s on a persistent account, but on a poll-only one they ride the sync
 * tick (IMAP_SYNC_INTERVAL, its floor of #411, a slow server): the share grows with the gap so the rotation
 * keeps about `STATUS_FOLDER_BATCH - 1` folders a minute, up to `MAX_SHARE_FACTOR` times the regular share.
 */
export function rotationShare(sinceLastStartMs: number): number {
  const regular = STATUS_FOLDER_BATCH - 1;
  if (!Number.isFinite(sinceLastStartMs) || sinceLastStartMs <= STATUS_INTERVAL_MS) return regular;
  if (sinceLastStartMs > LONG_GAP_MS) return regular;
  return Math.min(regular * MAX_SHARE_FACTOR, Math.ceil((regular * sinceLastStartMs) / STATUS_INTERVAL_MS));
}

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
  /** Smoothed gap between two rotation cycle starts; null until two were seen. */
  cycleMs: number | null;
  /** Start of the previous rotation cycle that observed folders, for the next gap. */
  prevOkStart: number;
  /** Rotating folders and the share of the last regular rotation cycle. */
  rotating: number;
  share: number;
  lastCycleAt: number;
};

/** `broken`: a STATUS timed out and the connection was closed, so the next cycle needs a new login. */
type CycleResult = {
  observed: number;
  failed: number;
  broken?: boolean;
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

  /**
   * Re-reads the server counts of `folders` on `client`, the session that has just changed their flags
   * for the user (a read, an unread, mark all read), still inside its lease. The counter then follows
   * the user's own action at once, in every connection mode: it does not wait for the prompt timer, for
   * a second pooled session, nor, on a poll-only account, for the next tick. No connection is opened,
   * and the cycle state (cadence, rotation, backoff, touched folders) is left alone: the scheduled
   * refresh still runs as before. The revision is taken after the change, so a cycle in flight whose
   * STATUS predates it can never overwrite this sample. Never throws: the change itself succeeded.
   * `announce: false` leaves `folder_counts` to the caller (`announceCounts`), so an action over several
   * folders sends one event. True when a sample was stored.
   */
  async observeOn(
    accountId: string,
    client: ImapFlow,
    folders: readonly string[],
    opts: { announce?: boolean } = {},
  ): Promise<boolean> {
    if (folders.length === 0 || !this.isActive(accountId)) return false;
    const { store, log } = this.deps;
    let observed = 0;
    try {
      const wanted = new Set(folders);
      const known = (await store.listSelectable(accountId)).filter((f) => wanted.has(f.path));
      for (const folder of known) {
        if (!this.isActive(accountId)) return false;
        const revision = await store.nextRevision();
        const sample = await this.status(client, folder.path);
        if (sample && (await store.recordSample(folder.id, revision, sample))) observed += 1;
      }
    } catch (err) {
      // a timed out STATUS closed the session; the scheduled refresh asks again
      log.debug({ err, accountId }, 'folder status: count after the change not read');
    }
    if (observed > 0 && opts.announce !== false) this.announceCounts(accountId);
    return observed > 0;
  }

  /** `folder_counts` for the account, unless it is gone. */
  announceCounts(accountId: string): void {
    if (this.isActive(accountId)) this.deps.emit(accountId, ws.folderCounts(accountId));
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
        cycleMs: null,
        prevOkStart: -Infinity,
        rotating: 0,
        share: STATUS_FOLDER_BATCH - 1,
        lastCycleAt: -Infinity,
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
    // Only a tick-driven account takes a larger share: its cycles ride the sync tick on the tick's own
    // connection. A persistent account's gap includes its previous cycle's own duration, so a slow server
    // would get more STATUS the slower it answers; and no account catches up right after a backoff.
    // The first cycle of a tick-driven account takes the widest share, so its counts are known after a
    // tick or two instead of several minutes (a persistent account gets `fullPass` on connect instead).
    const tickDriven = this.deps.tickDriven?.(accountId) === true;
    const share =
      !tickDriven || s.failures > 0
        ? STATUS_FOLDER_BATCH - 1
        : Number.isFinite(s.lastStart)
          ? rotationShare(s.lastAnyStart - s.lastStart)
          : MAX_TICK_CYCLE_STATUS - 1;
    if (!narrow) s.lastStart = s.lastAnyStart;
    const changed = new Set(s.changed);
    s.changed.clear();
    const full = !narrow && s.full;
    if (!narrow) s.full = false;
    let result: CycleResult = { observed: 0, failed: 1, candidates: [] };
    try {
      result = client
        ? await this.cycle(accountId, client, changed, full, narrow, share)
        : await this.deps.withClient(accountId, (c) =>
            this.cycle(accountId, c, changed, full, narrow, share),
          );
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
    // Rule 75: the account backs off when the cycle could not observe anything (no client, every STATUS
    // failed), or when a STATUS timed out and closed the connection: whatever INBOX answered, the next
    // cycle would log in again, and a slow or fail2ban-guarded host must not see that every minute. A
    // folder that only answers NO is marked stale by its own error and does not slow the others down.
    if (result.failed > 0 && (result.observed === 0 || result.broken)) {
      s.failures += 1;
      s.nextCheck = this.now() + accountBackoffMs(s.failures);
    } else {
      s.failures = 0;
      if (!narrow) s.nextCheck = this.now() + STATUS_INTERVAL_MS;
    }
    // The rotation moved on if the cycle observed anything: one folder that keeps failing must not make
    // the whole account look stalled (its own error already marks it stale).
    if (!narrow && result.observed > 0) this.measured(s, s.lastStart);
    if (result.observed > 0 || result.failed > 0) this.deps.emit(accountId, ws.folderCounts(accountId));
    if (s.forceAgain) {
      const prompt = s.promptAgain;
      s.forceAgain = false;
      s.promptAgain = false;
      if (this.deps.tickDriven?.(accountId)) s.forced = true;
      else this.scheduleCountRefresh(accountId, [], { prompt });
    }
  }

  /**
   * The cadence measured for the account (rule 76 judges staleness by it), or null before two rotation
   * cycles went through. The rotation time is how long the measured cycles take to visit every non-INBOX
   * folder at the share of the last regular cycle.
   */
  cadence(accountId: string): StatusCadence | null {
    const s = this.accountsState.get(accountId);
    if (!s || s.cycleMs === null) return null;
    const cycles = Math.max(1, Math.ceil(s.rotating / Math.max(1, s.share)));
    return { cycleMs: s.cycleMs, rotationMs: cycles * s.cycleMs, lastCycleAt: s.lastCycleAt };
  }

  /** A rotation cycle observed folders: its start feeds the smoothed cycle time. */
  private measured(s: AccountState, start: number): void {
    if (Number.isFinite(s.prevOkStart)) {
      const gap = Math.min(MAX_CADENCE_GAP_MS, Math.max(0, start - s.prevOkStart));
      s.cycleMs = s.cycleMs === null ? gap : s.cycleMs + CADENCE_ALPHA * (gap - s.cycleMs);
    }
    s.prevOkStart = start;
    s.lastCycleAt = this.now();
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
    share = STATUS_FOLDER_BATCH - 1,
  ): Promise<CycleResult> {
    const { store, log } = this.deps;
    const s = this.state(accountId);
    const folders = await store.listSelectable(accountId);
    const picked = pickCycleFolders(folders, changed, full ? Number.POSITIVE_INFINITY : share + 1, narrow);
    const batch = this.deps.tickDriven?.(accountId) ? capTickCycle(picked, changed) : picked;
    if (!narrow) {
      s.rotating = folders.filter((f) => f.path.toUpperCase() !== 'INBOX').length;
      if (!full) s.share = share;
    }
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
        const lost = connectionLost(err, client);
        if (lost) {
          log.warn(
            { accountId, folder: folder.path, err, left: batch.length - reached.size },
            'folder status: connection lost, the rest of the cycle waits for the next one',
          );
        } else {
          log.warn({ accountId, folder: folder.path, err }, 'folder status: STATUS failed');
        }
        if (err instanceof StatusTimeout || lost) {
          result.broken = true;
          // the folder that hit the lost connection was not read either: it is replayed with the rest
          if (lost) reached.delete(folder.path);
          break; // closed connection: the rest waits for the next cycle
        }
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

/**
 * A tick-driven cycle sends at most `MAX_TICK_CYCLE_STATUS` STATUS, on the tick's own connection: INBOX,
 * then the touched folders, leaving the regular share to the rotation so steady activity cannot starve
 * it, then the rest of the rotation. Touched folders cut here are noted again for the next cycle.
 */
export function capTickCycle(picked: FolderState[], changed: ReadonlySet<string>): FolderState[] {
  if (picked.length <= MAX_TICK_CYCLE_STATUS) return picked;
  const inbox = picked.filter((f) => f.path.toUpperCase() === 'INBOX');
  const others = picked.filter((f) => f.path.toUpperCase() !== 'INBOX');
  const touched = others.filter((f) => changed.has(f.path));
  const rest = others.filter((f) => !changed.has(f.path));
  const room = MAX_TICK_CYCLE_STATUS - inbox.length;
  const keepRest = Math.min(rest.length, STATUS_FOLDER_BATCH - 1);
  const keptTouched = touched.slice(0, Math.max(0, room - keepRest));
  return [...inbox, ...keptTouched, ...rest.slice(0, room - keptTouched.length)];
}

/**
 * The session is gone (imapflow's `NoConnection`, or no longer usable): the pool was evicted under the lease,
 * the server hung up. Every further STATUS on it fails the same way at once, so a full pass of hundreds of
 * folders logged and marked every one of them in a few seconds, and was never run again.
 */
function connectionLost(err: unknown, client: ImapFlow): boolean {
  return (err as { code?: unknown } | null)?.code === 'NoConnection' || client.usable === false;
}

class StatusTimeout extends Error {
  constructor(path: string) {
    super(`STATUS ${path} timed out after ${STATUS_TIMEOUT_MS} ms`);
  }
}
