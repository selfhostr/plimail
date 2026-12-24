// Owns every IMAP connection of the process (SPEC.md sections 1-4): one persistent IDLE connection
// per account (or a poll-only timer past the per-host budget), a bounded command pool, the ticks
// that run the sync layer, the backoff ladders and the health checks.
import { type Logger, scrubEmails } from '@plimail/core';
import { type ExistsEvent, type FlagsEvent, ImapFlow } from 'imapflow';
import { readOnlyClient } from '../readonly.ts';
import { AccountErrors } from './accountErrors.ts';
import { Cooldowns, reconnectDelayMs } from './backoff.ts';
import { Connector, forceClose, type Lookup, serverKey } from './connect.ts';
import { defaultTimings, type Timings } from './constants.ts';
import {
  extractImapError,
  failureClass,
  imapErrorForLog,
  isThrottled,
  loginVerdict,
  ProviderRefusingError,
  sessionFailure,
} from './errors.ts';
import { collectFlagsPush, type FlagsPush } from './flagsPush.ts';
import {
  emptyIdleProbeHealth,
  type IdleBaseline,
  type IdleProbeHealth,
  type InboxStatus,
  idleMissed,
} from './idleProbe.ts';
import { oauthTerminal, type TokenProvider } from './oauth.ts';
import { AccountPool, type LeaseOptions, withTimeout } from './pool.ts';
import { effectivePoolSize, type ProviderProfile, providerProfile } from './profiles.ts';
import { KeyedSemaphore } from './semaphore.ts';
import type {
  ClientFactory,
  ConnEvent,
  ConnHealth,
  ConnState,
  CredentialsProvider,
  HostPolicySource,
  ImapCredentials,
  TickHandler,
  TickReason,
} from './types.ts';

export type ConnectionManagerOptions = {
  credentials: CredentialsProvider;
  /** The sync layer. Without it the manager still connects, idles and checks health. */
  tick?: TickHandler;
  createClient?: ClientFactory;
  policy?: HostPolicySource;
  /** IMAP_MAX_PERSISTENT_PER_HOST, see parseMaxPersistentPerHost. Unlimited by default. */
  maxPersistentPerHost?: number;
  /** IMAP_SYNC_INTERVAL_FLOOR_SECONDS, see parseSyncIntervalFloorSeconds. None (0) by default. */
  syncIntervalFloorMs?: number;
  timings?: Partial<Timings>;
  logger?: Logger;
  lookup?: Lookup;
  /** Access tokens of OAuth accounts; without it they log in with the stored token and never refresh. */
  tokens?: TokenProvider;
  /**
   * IMAP_READ_ONLY (shadow run): the persistent session opens INBOX with EXAMINE, so idling never changes
   * anything on the server (not even `\Recent`). Off by default: that session also writes INBOX flags.
   */
  readOnly?: boolean;
  /**
   * The wall clock of one tick, from the default one (`ms`, by reason). Shared mailboxes (shared.ts) run one
   * tick per attached account inside it, each with a budget of its own, so the whole gets their sum.
   */
  tickBudget?: (accountId: string, ms: number, reason: TickReason) => number;
};

type Mode = 'persistent' | 'poll-only';
type Timer = ReturnType<typeof setTimeout>;

type Account = {
  id: string;
  creds: ImapCredentials;
  profile: ProviderProfile;
  host: string;
  mode: Mode | null;
  /** Bumped by every disconnect; work started under an older value drops its result. */
  generation: number;
  client: ImapFlow | null;
  connecting: boolean;
  /** The persistent connect under way, from login to the end of its first tick. */
  connectRun: Promise<boolean> | null;
  /** A second login that confirms a refused password is under way. */
  confirmingRefusal: boolean;
  syncing: boolean;
  /** When the running persistent tick started; null when none runs. */
  syncStartedAt: number | null;
  pendingNewMail: boolean;
  throttleSkips: number;
  connectedAt: number | null;
  /** When the account was started: the staleness of an account that never synced counts from here. */
  startedAt: number;
  /** Kept across reconnects and mode switches: its age is how stale the account really is. */
  lastSyncOkAt: number | null;
  staleWarned: boolean;
  /** Persistent connect attempts since the last stable session, and when the next one may run. */
  reconnectAttempts: number;
  retryAt: number;
  /** reconnectFailAfter attempts without a stable session: reported failed until one holds. */
  reconnectFailing: boolean;
  /**
   * Whether the current session (persistent connection, or poll-only mode) announced the account as
   * healthy (account_connected). Its first successful tick or poll announces it even with no error in
   * memory: after a restart the stored error is still in the database. A login alone is not a success
   * (INV-11), so a session whose ticks all fail never announces.
   */
  announced: boolean;
  /** Poll-only ticks failed in a row; reconnectFailAfter of them are reported like a failing reconnect. */
  pollFailures: number;
  /** When the last poll-only tick opened its connection; null before the first. */
  lastPollAt: number | null;
  idleMissStreak: number;
  /** EXISTS responses that grew INBOX on the persistent session (the IDLE deafness probe's `heard`). */
  existsHeard: number;
  /** The previous deafness probe, valid for `client` only. */
  idleBaseline: (IdleBaseline & { client: ImapFlow }) | null;
  idleProbeRunning: boolean;
  idleProbe: IdleProbeHealth;
  /** Probe misses of the current persistent session (idleProbe.misses counts since the start). */
  sessionIdleMisses: number;
  /** When a deaf session was last replaced; null before the first. */
  deafReplacedAt: number | null;
  tickTimer: Timer | null;
  flagsTimer: Timer | null;
  expungeTimer: Timer | null;
  pool: AccountPool;
};

/** Non-positive, empty or non-numeric means unlimited (the default). */
export function parseMaxPersistentPerHost(raw: string | undefined): number {
  const n = Number(raw);
  return raw && raw.trim() !== '' && Number.isFinite(n) && n > 0 ? Math.floor(n) : Number.POSITIVE_INFINITY;
}

/**
 * The shortest time between two sync ticks of any account, in ms, above the user's preference and the
 * provider's ceiling: a shadow run polls real servers next to production and must stay gentle on them.
 * Non-positive, empty or non-numeric means no floor (0, the default).
 */
export function parseSyncIntervalFloorSeconds(raw: string | undefined): number {
  const n = Number(raw);
  return raw && raw.trim() !== '' && Number.isFinite(n) && n > 0 ? Math.floor(n * 1000) : 0;
}

/** The user's `syncInterval` preference in seconds: 15..120, else the 60 s default. */
export function parseSyncIntervalSeconds(seconds: unknown): number {
  const n = Number(seconds);
  return Number.isFinite(n) && n >= 15 && n <= 120 ? n * 1000 : defaultTimings.defaultSyncIntervalMs;
}

/** How long the login check waits for its LOGOUT before cutting the socket. */
const LOGOUT_CHECK_MS = 2_000;

/** Rule 77: a token refreshed this recently that is still refused is not a re-login. */
const FRESH_TOKEN_MS = 15 * 60_000;

const unref = <T extends Timer | ReturnType<typeof setInterval>>(t: T): T => {
  (t as { unref?: () => void }).unref?.();
  return t;
};

export class ConnectionManager {
  private readonly t: Timings;
  private readonly accounts = new Map<string, Account>();
  private readonly listeners = new Set<(e: ConnEvent) => void>();
  private readonly connector: Connector;
  private readonly cooldowns: Cooldowns;
  private readonly errors: AccountErrors;
  private readonly background: KeyedSemaphore;
  private readonly credentials: CredentialsProvider;
  private readonly tick: TickHandler | undefined;
  private readonly maxPersistent: number;
  private readonly syncIntervalFloorMs: number;
  private readonly log: Logger | undefined;
  private readonly readOnly: boolean;
  private readonly tickBudget: NonNullable<ConnectionManagerOptions['tickBudget']>;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private idleProbeTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: ConnectionManagerOptions) {
    this.t = { ...defaultTimings, ...opts.timings };
    if (this.t.autoIdleDelayMs >= this.t.minSyncIntervalMs) {
      throw new Error('autoIdleDelayMs must be below minSyncIntervalMs, or IDLE never starts');
    }
    this.credentials = opts.credentials;
    this.tick = opts.tick;
    this.maxPersistent = opts.maxPersistentPerHost ?? Number.POSITIVE_INFINITY;
    this.syncIntervalFloorMs = opts.syncIntervalFloorMs ?? 0;
    this.log = opts.logger;
    this.readOnly = opts.readOnly ?? false;
    this.tickBudget = opts.tickBudget ?? ((_id, ms) => ms);
    this.cooldowns = new Cooldowns(this.t);
    this.errors = new AccountErrors(this.t.accountErrorMinStreak);
    this.background = new KeyedSemaphore(this.t.backgroundConnMaxPerHost);
    this.connector = new Connector({
      factory: opts.createClient ?? ((o) => new ImapFlow(o)),
      timings: this.t,
      ...(opts.policy ? { policy: opts.policy } : {}),
      ...(opts.lookup ? { lookup: opts.lookup } : {}),
      ...(opts.logger ? { logger: opts.logger } : {}),
      ...(opts.tokens ? { tokens: opts.tokens } : {}),
    });
  }

  /** Subscribes to connection events; returns the unsubscribe function. */
  on(listener: (e: ConnEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Connects the account: a persistent IDLE connection, or poll-only past the per-host budget.
   * Resolves false when the connect failed (the health check retries) or the account is disabled.
   */
  async start(accountId: string): Promise<boolean> {
    this.ensureHealthTimer();
    const creds = await this.credentials(accountId);
    if (!creds) {
      await this.stop(accountId);
      return false;
    }
    let a = this.accounts.get(accountId);
    if (a?.connecting) return false;
    if (a) this.setCreds(a, creds);
    else {
      a = this.newAccount(accountId, creds);
      this.accounts.set(accountId, a);
    }
    // The whole plan is applied at once, before this account's connect is awaited: applying the rest of it
    // after that connect (seconds later) used a stale plan once other starts had changed it meanwhile, which
    // flipped accounts persistent -> poll-only -> persistent at boot and left the host over its cap.
    let result: Promise<boolean> = Promise.resolve(true);
    for (const [other, mode] of this.plan(a.host)) {
      // idempotent: a live account in the right mode is left alone
      if (other === a) result = a.mode === mode && this.live(a) ? result : this.enter(a, mode);
      else if (other.mode !== mode) void this.enter(other, mode);
    }
    return result;
  }

  /** Connects several accounts with the provider's stagger, so a restart does not storm a host. */
  async startAll(accountIds: string[]): Promise<void> {
    let delay = 0;
    const runs: Promise<unknown>[] = [];
    for (const id of accountIds) {
      const a = this.accounts.get(id);
      if (a && (a.client || a.connecting)) continue;
      const creds = await this.credentials(id);
      if (!creds) continue;
      const base = providerProfile(creds.host, creds.oauthProvider).connectStaggerMs ?? 200;
      runs.push(
        new Promise((resolve) => setTimeout(resolve, delay)).then(() => this.start(id).catch(() => false)),
      );
      delay += Math.round(base * Math.min(1 + accountIds.length / 25, 2));
    }
    await Promise.all(runs);
  }

  async stop(accountId: string): Promise<void> {
    const a = this.accounts.get(accountId);
    if (!a) return;
    this.disconnect(a, 'stopped', true);
    this.accounts.delete(accountId);
    // a poll-only account of the same host may now hold a persistent connection
    for (const [other, mode] of this.plan(a.host)) if (other.mode !== mode) void this.enter(other, mode);
  }

  /** Stops everything; the manager can be dropped afterwards. */
  async shutdown(): Promise<void> {
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
    if (this.idleProbeTimer) clearInterval(this.idleProbeTimer);
    this.idleProbeTimer = null;
    for (const a of [...this.accounts.values()]) this.disconnect(a, 'shutdown', true);
    this.accounts.clear();
  }

  /**
   * Runs `fn` on a pooled connection (SPEC rule 14). A failed `fn` never returns its session to the
   * pool. An arrow property so it can be handed around as a `WithClient` without binding.
   */
  readonly withClient = <T>(
    accountId: string,
    fn: (client: ImapFlow) => Promise<T>,
    opts?: LeaseOptions,
  ): Promise<T> => this.account(accountId).pool.lease(fn, opts);

  /** The spec's name for withClient. */
  readonly withFreshClient = this.withClient;

  /**
   * A one-off login, always closed afterwards, for when a pooled session may hold a frozen view.
   * `background` work takes a per-host background slot and honours the secondary ladder.
   */
  readonly withFreshLogin = async <T>(
    accountId: string,
    fn: (client: ImapFlow) => Promise<T>,
    opts: { background?: boolean; timeoutMs?: number } = {},
  ): Promise<T> => {
    const a = this.account(accountId);
    const run = async () => {
      const client = await this.openSecondary(a, opts.background ?? false, opts.timeoutMs);
      try {
        return await fn(client);
      } finally {
        forceClose(client);
      }
    };
    if (!opts.background) return run();
    return this.background.run(
      serverKey(a.creds),
      run,
      this.t.backgroundAdmissionTimeoutMs,
      'Background connection admission timed out',
    );
  };

  /** Runs one short command on the persistent connection (INBOX flag writes). A timeout drops the connection. */
  async withPersistent<T>(
    accountId: string,
    fn: (client: ImapFlow) => Promise<T>,
    timeoutMs = this.t.persistentCommandTimeoutMs,
  ): Promise<T> {
    const a = this.account(accountId);
    const client = a.client;
    if (!client) throw new Error('IMAP account is not connected');
    try {
      const handed = this.readOnly ? readOnlyClient(client) : client;
      return await withTimeout(fn(handed), timeoutMs, 'IMAP command on the persistent connection timed out');
    } catch (err) {
      if (!client.usable || (err instanceof Error && err.name === 'TimeoutError'))
        this.dropPersistent(a, client, extractImapError(err));
      throw err;
    }
  }

  /**
   * One short login with `creds`, logged out at once: proves a secret to the server without touching any
   * session (a shared mailbox checks it before an account rides on its session). Inside the host's
   * background budget, and never while `accountId` is in a backoff (a refused password is not tried again
   * before its cooldown ends: fail2ban-style servers ban the address otherwise). Throws what the login
   * threw. `recordAuth`: a refused password arms the auth cooldown of `accountId` and records its error,
   * exactly as a refused connect would, so the account's own connect waits for the cooldown.
   */
  async checkLogin(
    accountId: string,
    creds: ImapCredentials,
    opts: { recordAuth?: boolean } = {},
  ): Promise<void> {
    const until = Math.max(this.cooldowns.liveUntil(accountId), this.cooldowns.blockedUntil(accountId));
    if (until > 0) throw new ProviderRefusingError(until);
    const profile = providerProfile(creds.host, creds.oauthProvider);
    await this.background.run(
      serverKey(creds),
      async () => {
        let client: ImapFlow;
        try {
          client = await this.connector.open(creds, 'fresh', profile, { accountId });
        } catch (err) {
          const text = extractImapError(err);
          if (opts.recordAuth && failureClass(text) === 'auth') {
            this.cooldowns.auth(accountId);
            this.recordError({ id: accountId, creds }, text, err);
          }
          throw err;
        }
        // the login was the proof: say goodbye without waiting, and cut the socket if the server dawdles
        const cut = unref(setTimeout(() => forceClose(client), LOGOUT_CHECK_MS));
        client
          .logout()
          .catch(() => {})
          .finally(() => {
            clearTimeout(cut);
            forceClose(client);
          });
      },
      this.t.backgroundAdmissionTimeoutMs,
      'Background connection admission timed out',
    );
  }

  /**
   * The server refused the account's credentials on a fresh login while its persistent session, logged in
   * before, still runs (a password changed on the server): the session is closed and the account goes
   * through the auth cooldown and the reconnect ladder, as if its connect had been refused.
   */
  credentialsRefused(accountId: string, err: unknown): void {
    const a = this.accounts.get(accountId);
    if (!a) return;
    this.disconnect(a, 'credentials refused by the server', true);
    // refused in words the ladder does not know: the same wait, or the reconnects would go on trying it
    if (failureClass(extractImapError(err)) !== 'auth') this.cooldowns.auth(a.id);
    this.connectFailed(a, err);
  }

  /**
   * Triggers a tick now (manual sync). A poll-only account logs in for each poll, so a press within
   * `manualPollMinGapMs` of its last poll joins that poll instead of opening one more connection: the button
   * can be pressed as often as anyone likes, the server sees at most one login per gap. `joinRecentPoll: false`
   * is for a shared mailbox's joiner (conn/shared.ts), whose first tick a recent poll did not include.
   */
  async syncNow(accountId: string, opts: { joinRecentPoll?: boolean } = {}): Promise<void> {
    const a = this.account(accountId);
    if (a.mode === 'poll-only') {
      const recent = a.lastPollAt !== null && Date.now() - a.lastPollAt < this.t.manualPollMinGapMs;
      if (recent && opts.joinRecentPoll !== false) return;
      await this.pollTick(a);
    } else if (!a.client && !a.connecting) await this.connectPersistent(a);
    else await this.runTick(a, 'manual');
  }

  /**
   * The persistent connect under way, when it is worth waiting for: logging in, or running its first tick on
   * a connection that still works. Resolves to whether the account is connected once it ends. Null when none
   * runs, or when its first tick goes on over a dropped connection, which would hold a retry until it times out.
   */
  joinableConnect(accountId: string): Promise<boolean> | null {
    const a = this.accounts.get(accountId);
    const run = a?.connectRun;
    if (!a || !run) return null;
    if (!a.connecting && !a.client?.usable) return null;
    return run.then(() => this.accounts.get(accountId) === a && this.live(a));
  }

  /** The user edited credentials or signed in again: clear ladders and the shown error. */
  forgetAccountError(accountId: string): void {
    this.cooldowns.clear(accountId);
    const a = this.accounts.get(accountId);
    if (a) {
      this.resetReconnects(a, false);
      a.announced = true;
    }
    this.errors.forget(accountId);
    this.emit({ type: 'account_connected', accountId });
  }

  /**
   * What the staleness probe (SPEC rule 37) needs to know about the persistent connection: an opaque token
   * that changes with the connection, and how long the running tick has run (null: none runs).
   */
  probeState(accountId: string): { connection: object | null; syncRunningMs: number | null } {
    const a = this.accounts.get(accountId);
    if (a?.mode !== 'persistent') return { connection: null, syncRunningMs: null };
    return {
      connection: a.client,
      syncRunningMs: a.syncStartedAt === null ? null : Date.now() - a.syncStartedAt,
    };
  }

  /**
   * SPEC rule 37: the persistent connection `connection` missed mail. Closes it and the pool, then ticks
   * after `tickAfterMs`, which reconnects. A session in use finishes its command, unless a sync runs: the
   * probe recycles under a sync only when it hangs, and its sessions are cut so that it ends now. Left to the
   * stall timeout, it would hold back every tick, and so the reconnect, for that much longer. False when `connection` is no longer the account's current one.
   */
  recycleStale(accountId: string, connection: object, tickAfterMs: number): boolean {
    const a = this.accounts.get(accountId);
    if (a?.mode !== 'persistent' || !a.client || a.client !== connection) return false;
    this.dropPersistent(a, a.client, 'staleness probe found missed mail');
    a.pool.evict('IMAP pool evicted', { now: a.syncing });
    const gen = a.generation;
    setTimeout(() => {
      if (gen === a.generation) void this.runTick(a, 'manual');
    }, tickAfterMs);
    return true;
  }

  /** Closes every pooled session of the account, those in use included, and fails its waiters. */
  evictPool(accountId: string): void {
    this.accounts.get(accountId)?.pool.evict('IMAP pool evicted', { now: true });
  }

  health(accountId: string): ConnHealth {
    const a = this.accounts.get(accountId);
    const shown = this.errors.shown(accountId);
    const until = this.cooldowns.blockedUntil(accountId);
    const now = Date.now();
    const lastSyncAgeMs = a ? now - (a.lastSyncOkAt ?? a.startedAt) : 0;
    const { state, problem } = this.assess(a, shown?.text ?? null, lastSyncAgeMs);
    return {
      state,
      problem,
      mode: a?.mode ?? 'stopped',
      connected: a ? this.live(a) : false,
      idling: idling(a?.client),
      idleExpected: a ? this.idleExpected(a) : false,
      idleMissStreak: a?.idleMissStreak ?? 0,
      idleProbe: a ? { ...a.idleProbe } : emptyIdleProbeHealth(),
      lastSyncAt: a?.lastSyncOkAt != null ? new Date(a.lastSyncOkAt).toISOString() : null,
      lastSyncAgeMs,
      reconnectAttempts: a?.reconnectAttempts ?? 0,
      reconnectAfter: a && a.retryAt > now ? new Date(a.retryAt).toISOString() : null,
      lastError: shown?.text ?? null,
      lastErrorCode: shown?.code ?? null,
      lastErrorAt: isoOrNull(shown ? this.errors.shownAt(accountId) : null),
      cooldownUntil: until ? new Date(until).toISOString() : null,
      pool: a?.pool.stats() ?? { size: 0, idle: 0, waiting: 0 },
    };
  }

  /** One pass of the reconnect / IDLE / staleness checks; runs on a timer, exposed for tests. */
  checkHealth(): void {
    const now = Date.now();
    for (const a of this.accounts.values()) {
      // every mode, connected or not: an account that cannot reconnect is the stalest of all
      const since = a.lastSyncOkAt ?? a.startedAt;
      if (now - since > this.t.staleSyncWarnMs && !a.staleWarned) {
        a.staleWarned = true;
        this.warn(a, 'sync_stale', `no successful sync for ${Math.round((now - since) / 60_000)} min`);
      }
      if (a.mode === 'poll-only') {
        if (!a.tickTimer) this.schedule(a, () => this.pollTick(a));
        continue;
      }
      if (!a.client) {
        if (!a.connecting && !this.cooldowns.liveUntil(a.id) && now >= a.retryAt) void this.reconnect(a);
        continue;
      }
      if (this.stable(a, now)) this.resetReconnects(a, true);
      if (this.idleExpected(a) && !idling(a.client)) {
        a.idleMissStreak++;
        if (a.idleMissStreak === this.t.idleMissWarnStreak) {
          this.warn(a, 'idle_not_running', 'IDLE-capable account is not idling: push degraded to polling');
        }
      } else a.idleMissStreak = 0;
    }
  }

  /** One pass of the IDLE deafness probe (rule 37a) over every idling account; runs on a timer, exposed for tests. */
  probeIdle(): Promise<void> {
    return Promise.all([...this.accounts.values()].map((a) => this.probeIdleAccount(a))).then(() => {});
  }

  // ---- internals

  /**
   * SPEC rule 37a. STATUS INBOX on an already idle pooled session (none: the cycle is skipped and counted)
   * while the persistent one idles: mail the server holds that IDLE has not announced after a grace period
   * means the session is deaf. The miss is logged, counted in health and emitted as an `idle_deaf` warning,
   * and a tick fetches the mail now instead of at the next interval. A probe that fails says nothing about IDLE: it is recorded in health and logged at debug.
   */
  private async probeIdleAccount(a: Account): Promise<void> {
    const client = a.client;
    if (a.idleProbeRunning || !client || !this.idleExpected(a) || !idling(client) || a.syncing) return;
    if (mailboxPath(client) !== 'INBOX') return;
    const gen = a.generation;
    const same = () => gen === a.generation && a.client === client;
    a.idleProbeRunning = true;
    try {
      let server: InboxStatus;
      try {
        // only on a session that is already idle: a probe never logs in, nor keeps a session open, by itself
        // an expired probe closes its pooled session: left busy, it would block a pool of one for minutes
        const got = await a.pool.withIdle((c) => inboxStatus(c), {
          timeoutMs: this.t.idleProbeTimeoutMs,
          message: 'IDLE probe STATUS timed out',
        });
        if (!got) {
          if (same()) a.idleProbe.skippedNoSession++;
          return;
        }
        server = got.value;
      } catch (err) {
        if (!same()) return;
        a.idleProbe.lastError = extractImapError(err);
        this.log?.debug({ accountId: a.id, err: a.idleProbe.lastError }, 'IDLE probe failed');
        return;
      }
      if (!same()) return;
      a.idleProbe.lastProbeAt = new Date().toISOString();
      a.idleProbe.lastError = null;
      const base = a.idleBaseline?.client === client ? a.idleBaseline : null;
      const view = () => ({ exists: mailboxExists(client), heard: a.existsHeard });
      if (idleMissed(server, view(), base)) {
        // an EXISTS may still be on its way: a working IDLE announces new mail well within the grace
        await new Promise((r) => setTimeout(r, this.t.idleProbeGraceMs));
        if (!same()) return;
        // a tick that ran meanwhile fetched the mail, and its own EXISTS proves nothing about IDLE
        if (!a.syncing && idling(client) && idleMissed(server, view(), base))
          this.idleDeaf(a, client, server, view());
      }
      a.idleBaseline = { client, uidNext: server.uidNext, heard: a.existsHeard };
    } finally {
      a.idleProbeRunning = false;
    }
  }

  private idleDeaf(
    a: Account,
    client: ImapFlow,
    server: InboxStatus,
    view: { exists: number; heard: number },
  ): void {
    a.idleProbe.misses++;
    a.sessionIdleMisses++;
    a.idleProbe.lastMissAt = new Date().toISOString();
    const message =
      'IDLE missed new mail: the server holds INBOX mail the idling session was not told about ' +
      '(on Dovecot, check fs.inotify.max_user_instances); fetching it now';
    this.log?.warn(
      {
        accountId: a.id,
        kind: 'idle_deaf',
        signal: 'idle_deaf',
        serverMessages: server.messages,
        serverUidNext: server.uidNext,
        idleExists: view.exists,
        misses: a.idleProbe.misses,
      },
      message,
    );
    this.emit({ type: 'warning', accountId: a.id, kind: 'idle_deaf', message });
    if (this.replaceDeaf(a, client)) return;
    void this.runTick(a, 'new_mail');
  }

  /**
   * A session that missed mail idleDeafReplaceAfter times is replaced: closed, then a tick logs in a new one
   * (through the reconnect ladder) and fetches the mail. At most once per idleDeafReplaceEveryMs, so a server
   * whose every session is deaf (Dovecot out of inotify instances) costs one login per period, not one per probe.
   */
  private replaceDeaf(a: Account, client: ImapFlow): boolean {
    if (a.client !== client || a.sessionIdleMisses < this.t.idleDeafReplaceAfter) return false;
    const now = Date.now();
    if (a.deafReplacedAt !== null && now - a.deafReplacedAt < this.t.idleDeafReplaceEveryMs) return false;
    a.deafReplacedAt = now;
    this.log?.warn(
      { accountId: a.id, kind: 'idle_deaf', misses: a.sessionIdleMisses },
      'IDLE session keeps missing new mail: replacing it',
    );
    this.dropPersistent(a, client, 'IDLE session deaf to new mail');
    void this.runTick(a, 'new_mail');
    return true;
  }

  private account(accountId: string): Account {
    const a = this.accounts.get(accountId);
    if (!a) throw new Error(`IMAP account ${accountId} is not started`);
    return a;
  }

  private newAccount(id: string, creds: ImapCredentials): Account {
    const a: Account = {
      id,
      creds,
      profile: providerProfile(creds.host, creds.oauthProvider),
      host: creds.host.toLowerCase(),
      mode: null,
      generation: 0,
      client: null,
      connecting: false,
      connectRun: null,
      confirmingRefusal: false,
      syncing: false,
      syncStartedAt: null,
      pendingNewMail: false,
      throttleSkips: 0,
      connectedAt: null,
      startedAt: Date.now(),
      lastSyncOkAt: null,
      staleWarned: false,
      reconnectAttempts: 0,
      retryAt: 0,
      reconnectFailing: false,
      announced: false,
      pollFailures: 0,
      lastPollAt: null,
      idleMissStreak: 0,
      existsHeard: 0,
      idleBaseline: null,
      idleProbeRunning: false,
      idleProbe: emptyIdleProbeHealth(),
      sessionIdleMisses: 0,
      deafReplacedAt: null,
      tickTimer: null,
      flagsTimer: null,
      expungeTimer: null,
      pool: undefined as unknown as AccountPool,
    };
    a.pool = new AccountPool({
      open: () => this.connector.open(a.creds, 'pool', a.profile, { accountId: a.id }),
      cap: () => effectivePoolSize(a.profile, this.t.poolSize),
      blockedUntil: () => this.cooldowns.blockedUntil(a.id),
      onGrowError: (err) => this.secondaryFailed(a, err),
      onGrowOk: () => this.cooldowns.clearSecondary(a.id),
      acquireTimeoutMs: this.t.acquireTimeoutMs,
      refreshTimeoutMs: this.t.poolRefreshTimeoutMs,
      stallTimeoutMs: this.t.poolStallTimeoutMs,
      idleTtlMs: this.t.poolIdleTtlMs,
    });
    return a;
  }

  private setCreds(a: Account, creds: ImapCredentials): void {
    a.creds = creds;
    a.profile = providerProfile(creds.host, creds.oauthProvider);
    a.host = creds.host.toLowerCase();
  }

  /**
   * Per host, oldest account first (missing creation date first, then id): the first `cap` hold a
   * persistent connection, the rest poll.
   */
  private plan(host: string): Array<[Account, Mode]> {
    const same = [...this.accounts.values()].filter((a) => a.host === host);
    same.sort((x, y) => {
      const tx = x.creds.createdAt ? new Date(x.creds.createdAt).getTime() : Number.NEGATIVE_INFINITY;
      const ty = y.creds.createdAt ? new Date(y.creds.createdAt).getTime() : Number.NEGATIVE_INFINITY;
      return tx !== ty ? tx - ty : x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
    });
    const cap = Math.min(
      this.maxPersistent,
      same[0]?.profile.maxPersistentPerHost ?? Number.POSITIVE_INFINITY,
    );
    return same.map((a, i) => [a, i < cap ? 'persistent' : 'poll-only']);
  }

  private async enter(a: Account, mode: Mode): Promise<boolean> {
    // A switch the per-host plan asks for is no reconnect failure: the persistent connect or session it
    // abandons gives its attempt back, so switching back does not wait for the ladder's next step (or is
    // refused by it and stays unconnected until the health check). That attempt was admitted, so the wait
    // before it had passed already: none is left. A session that was failing keeps its ladder (no session
    // and no connect under way: nothing is abandoned).
    if (a.mode === 'persistent' && mode !== 'persistent' && (a.client || a.connecting)) {
      a.reconnectAttempts = Math.max(0, a.reconnectAttempts - 1);
      a.retryAt = 0;
    }
    this.disconnect(a, mode === a.mode ? 'reconnect' : `switching to ${mode}`);
    a.mode = mode;
    if (mode === 'persistent') return this.connectPersistent(a);
    this.startPollOnly(a);
    return true;
  }

  /**
   * Clears every timer and connection of the account. In-flight work sees the new generation; the pooled
   * sessions it holds finish their command and close when released, unless `now` (stop, shutdown, refused
   * credentials) cuts them too.
   */
  private disconnect(a: Account, reason: string, now = false): void {
    a.generation++;
    // a connect of the old generation still under way gives up on its own: it must not hold off the next one
    a.connecting = false;
    for (const t of [a.tickTimer, a.flagsTimer, a.expungeTimer]) if (t) clearTimeout(t);
    a.tickTimer = a.flagsTimer = a.expungeTimer = null;
    a.throttleSkips = 0;
    a.pollFailures = 0;
    a.pendingNewMail = false;
    a.idleMissStreak = 0;
    a.idleBaseline = null;
    this.sessionEnded(a);
    const c = a.client;
    a.client = null;
    a.connectedAt = null;
    if (c) {
      forceClose(c);
      this.emit({ type: 'disconnected', accountId: a.id, reason });
    }
    a.pool.evict('IMAP pool evicted', { now });
  }

  private connectPersistent(a: Account): Promise<boolean> {
    if (this.cooldowns.liveUntil(a.id) || a.connecting) return Promise.resolve(false);
    const run = this.runConnect(a).finally(() => {
      if (a.connectRun === run) a.connectRun = null;
    });
    a.connectRun = run;
    return run;
  }

  private async runConnect(a: Account): Promise<boolean> {
    const gen = a.generation;
    try {
      const client = await this.openPersistent(a);
      if (!client || gen !== a.generation) return false;
      a.announced = false; // a new session: its first successful tick announces it
      await this.runTick(a, 'initial');
      if (gen !== a.generation) return false;
      if (a.profile.preferFreshBodyFetch !== true && a.profile.poolPrewarm !== false) {
        setImmediate(() => {
          if (gen !== a.generation) return;
          a.pool
            .prewarm()
            .catch((err) =>
              this.log?.debug({ accountId: a.id, err: imapErrorForLog(err) }, 'pool prewarm failed'),
            );
        });
      }
      this.schedule(a, () => this.runTick(a, 'interval'));
      // A login is not a success (INV-11): only a tick that succeeds announces the account (clearError).
      return true;
    } catch (err) {
      this.connectFailed(a, err);
      return false;
    }
  }

  /** Opens, selects INBOX (IDLE needs a selected mailbox; EXAMINE in read-only mode) and registers the persistent connection. */
  private async openPersistent(a: Account): Promise<ImapFlow | null> {
    const gen = a.generation;
    if (!this.admitReconnect(a)) return null;
    a.connecting = true;
    try {
      const client = await this.connector.open(a.creds, 'persistent', a.profile, { accountId: a.id });
      try {
        await withTimeout(
          client.mailboxOpen('INBOX', { readOnly: this.readOnly }),
          this.t.connectTimeoutMs,
          `${this.readOnly ? 'EXAMINE' : 'SELECT'} INBOX timed out`,
        );
      } catch (err) {
        forceClose(client);
        throw err;
      }
      if (gen !== a.generation) {
        forceClose(client);
        return null;
      }
      this.attachListeners(a, client);
      a.client = client;
      a.connectedAt = Date.now();
      a.idleMissStreak = 0;
      a.sessionIdleMisses = 0;
      return client;
    } finally {
      if (gen === a.generation) a.connecting = false;
    }
  }

  private attachListeners(a: Account, client: ImapFlow): void {
    client.on('close', () => {
      if (a.client !== client) return;
      this.sessionEnded(a);
      a.client = null;
      a.connectedAt = null;
      this.log?.warn({ accountId: a.id }, 'persistent IMAP connection closed');
      this.emit({ type: 'disconnected', accountId: a.id, reason: 'closed by server or network' });
    });
    client.on('exists', (ev: ExistsEvent) => {
      if (a.client !== client || ev.count <= ev.prevCount) return;
      a.existsHeard++;
      this.emit({ type: 'exists_hint', accountId: a.id, delta: ev.count - ev.prevCount });
      if (a.syncing) a.pendingNewMail = true;
      else void this.runTick(a, 'new_mail');
    });
    let pushed: FlagsPush | null = null;
    client.on('flags', (ev: FlagsEvent) => {
      if (a.client !== client) return;
      pushed = collectFlagsPush(pushed, client, ev);
      if (a.flagsTimer) clearTimeout(a.flagsTimer);
      a.flagsTimer = setTimeout(() => {
        a.flagsTimer = null;
        const push = pushed;
        pushed = null;
        this.emit({ type: 'flags_changed', accountId: a.id, ...(push ? { push } : {}) });
      }, this.t.flagsDebounceMs);
    });
    client.on('expunge', () => {
      if (a.client !== client) return;
      if (a.expungeTimer) clearTimeout(a.expungeTimer);
      a.expungeTimer = setTimeout(() => {
        a.expungeTimer = null;
        this.emit({ type: 'expunged', accountId: a.id });
      }, this.t.expungeDebounceMs);
    });
  }

  /** The health check found no persistent connection: re-read the account and connect it again. */
  private async reconnect(a: Account): Promise<void> {
    const gen = a.generation;
    const creds = await this.credentials(a.id).catch(() => a.creds);
    if (!creds) return this.stop(a.id);
    // stopped, switched to poll-only or connected meanwhile: a connect now would be one connection too many
    if (gen !== a.generation || a.connecting || a.client) return;
    this.setCreds(a, creds);
    await this.enter(a, 'persistent');
  }

  /** SPEC rule 32: one INBOX tick on the persistent connection, reconnecting it first if needed. */
  private async runTick(a: Account, reason: TickReason): Promise<void> {
    if (reason === 'interval' && a.throttleSkips > 0) {
      a.throttleSkips--;
      return;
    }
    if (a.syncing) {
      if (reason === 'new_mail') a.pendingNewMail = true;
      return;
    }
    const gen = a.generation;
    a.syncing = true;
    a.syncStartedAt = Date.now();
    let stopAfter = false;
    try {
      let client = a.client;
      if (!client) {
        if (this.cooldowns.liveUntil(a.id) || a.connecting) return;
        try {
          const creds = await this.credentials(a.id);
          // Stopped or switched to poll-only meanwhile: openPersistent would take the new generation for its
          // own and leave a persistent connection nobody owns, or one above the host's cap.
          if (gen !== a.generation || a.connecting) return;
          if (!creds) {
            stopAfter = true;
            return;
          }
          this.setCreds(a, creds);
          client = a.client ?? (await this.openPersistent(a));
        } catch (err) {
          this.connectFailed(a, err);
          return;
        }
        if (!client) return;
        a.announced = false; // a new session: its first successful tick announces it
        // A login is not a success (INV-11): only a tick that succeeds announces the account (clearError),
        // so an account whose commands keep failing does not flicker between connected and error.
      } else if (reason !== 'initial') {
        const creds = await this.credentials(a.id);
        if (creds) this.setCreds(a, creds);
        else stopAfter = true;
      }
      if (this.cooldowns.liveUntil(a.id)) return;
      try {
        if (this.tick) {
          const ms = this.tickBudget(
            a.id,
            reason === 'initial' ? this.t.initialSyncTimeoutMs : this.t.tickTimeoutMs,
            reason,
          );
          await withTimeout(
            this.tick({ accountId: a.id, client, reason, mode: 'persistent' }),
            ms,
            `Sync wall-clock timeout (${Math.round(ms / 1000)}s)`,
          );
        }
        if (gen !== a.generation) return;
        a.lastSyncOkAt = Date.now();
        a.staleWarned = false;
        this.cooldowns.clearLive(a.id);
        this.clearError(a);
      } catch (err) {
        if (gen !== a.generation) return;
        const text = extractImapError(err);
        if (reason === 'initial') {
          // the connection stays; the next tick tries again
          this.warn(a, 'initial_sync_failed', `Initial sync skipped: ${text}`);
          return;
        }
        this.warn(a, 'tick_failed', text);
        if (isThrottled(text)) a.throttleSkips = this.t.throttleSkipTicks;
        const cls = failureClass(text);
        if (cls === 'auth') this.cooldowns.auth(a.id);
        if (cls === 'refusal') this.cooldowns.refusal(a.id);
        if (cls !== 'other') this.recordError(a, text, err);
        if (sessionFailure(err, client)) this.dropPersistent(a, client, text);
        else await this.dropIfDead(a, client, gen, text);
      }
    } finally {
      a.syncing = false;
      a.syncStartedAt = null;
      if (stopAfter) void this.stop(a.id);
      else if (a.pendingNewMail && gen === a.generation) {
        a.pendingNewMail = false;
        setImmediate(() => {
          if (gen === a.generation) void this.runTick(a, 'new_mail');
        });
      }
    }
  }

  /**
   * The tick runs on pooled sessions (rule 14): unless the IMAP server refused the account (sessionFailure),
   * its failure (an exhausted pool, our own refusal ladder, a slow folder) says nothing about the IDLE
   * session. Only a session that is gone or does not answer a NOOP is wedged or dead and dropped (the next
   * tick or the health check reconnects); a live one keeps idling.
   */
  private async dropIfDead(a: Account, client: ImapFlow, gen: number, reason: string): Promise<void> {
    if (a.client === client && client.usable) {
      try {
        await withTimeout(
          client.noop(),
          this.t.persistentCommandTimeoutMs,
          'NOOP on the persistent connection timed out',
        );
        if (client.usable) return;
      } catch {
        // wedged: dropped below
      }
    }
    if (gen !== a.generation) return;
    this.dropPersistent(a, client, reason);
  }

  private dropPersistent(a: Account, client: ImapFlow, reason: string): void {
    if (a.client === client) {
      this.sessionEnded(a);
      a.client = null;
      a.connectedAt = null;
      this.emit({ type: 'disconnected', accountId: a.id, reason });
    }
    forceClose(client);
  }

  private startPollOnly(a: Account): void {
    // Entering poll-only is not a success (INV-11): only a poll that succeeds announces the account (clearError).
    a.announced = false;
    void this.pollTick(a);
    // The poll above is this cycle's: the next one is a whole interval away. Started at the usual jitter, a
    // second login came within 30 s of the first on every start and every switch to poll-only.
    this.schedule(a, () => this.pollTick(a), true);
  }

  /** SPEC rule 20: open, sync, close, inside the host's background budget. */
  private async pollTick(a: Account): Promise<void> {
    if (a.syncing || this.cooldowns.liveUntil(a.id)) return;
    const gen = a.generation;
    a.syncing = true;
    try {
      const creds = await this.credentials(a.id);
      if (!creds) {
        void this.stop(a.id);
        return;
      }
      this.setCreds(a, creds);
      await this.background.run(
        serverKey(a.creds),
        async () => {
          a.lastPollAt = Date.now();
          const client = await this.connector.open(a.creds, 'fresh', a.profile, { accountId: a.id });
          try {
            if (gen !== a.generation || !this.tick) return;
            await withTimeout(
              this.tick({ accountId: a.id, client, reason: 'poll', mode: 'poll-only' }),
              this.tickBudget(a.id, this.t.pollTickTimeoutMs, 'poll'),
              'Poll-only sync timed out',
            );
          } finally {
            forceClose(client);
          }
        },
        this.t.backgroundAdmissionTimeoutMs,
        'Background connection admission timed out',
      );
      if (gen !== a.generation) return;
      a.lastSyncOkAt = Date.now();
      a.staleWarned = false;
      a.pollFailures = 0;
      this.cooldowns.clearLive(a.id);
      // A poll that worked ends the persistent ladder an account may have failed on before it was moved to
      // polling: that flag would otherwise keep clearError from ever clearing the failure.
      this.resetReconnects(a, false);
      this.clearError(a);
    } catch (err) {
      if (gen !== a.generation) return;
      const text = extractImapError(err);
      this.warn(a, 'tick_failed', text);
      const cls = failureClass(text);
      if (cls === 'auth') this.cooldowns.auth(a.id);
      if (cls === 'refusal') this.cooldowns.refusal(a.id);
      if (cls !== 'other') this.recordError(a, text, err);
      // One slow poll must not paint the account red, but polls that never succeed again are an
      // account that stopped syncing, whatever the class of the failure.
      a.pollFailures++;
      if (a.pollFailures === this.t.reconnectFailAfter && !this.errors.shown(a.id)) {
        const failing = `IMAP sync keeps failing: ${a.pollFailures} polls in a row failed (last: ${text})`;
        this.log?.error({ accountId: a.id, failures: a.pollFailures }, failing);
        this.emit({ type: 'warning', accountId: a.id, kind: 'reconnect_failing', message: failing });
        this.recordError(a, failing);
      }
    } finally {
      a.syncing = false;
    }
  }

  /** First run after a random jitter (plus one interval when `justRan`), then at the account's interval. */
  private schedule(a: Account, run: () => Promise<void>, justRan = false): void {
    if (a.tickTimer) clearTimeout(a.tickTimer);
    const interval = Math.max(
      this.syncIntervalFloorMs,
      Math.min(
        a.creds.syncIntervalMs ?? this.t.defaultSyncIntervalMs,
        a.profile.maxSyncIntervalMs ?? Number.POSITIVE_INFINITY,
      ),
    );
    const gen = a.generation;
    const loop = (delay: number) => {
      a.tickTimer = unref(
        setTimeout(() => {
          if (gen !== a.generation) return;
          loop(interval);
          void run().catch((err) => this.log?.error({ accountId: a.id, err }, 'tick crashed'));
        }, delay),
      );
    };
    const jitter = Math.floor(Math.random() * Math.min(interval, this.t.maxTickJitterMs));
    loop(justRan ? interval + jitter : jitter);
  }

  private async openSecondary(a: Account, background: boolean, timeoutMs?: number): Promise<ImapFlow> {
    const until = background ? this.cooldowns.blockedUntil(a.id) : this.cooldowns.authUntil(a.id);
    if (until) throw new ProviderRefusingError(until);
    try {
      const client = await this.connector.open(a.creds, 'fresh', a.profile, {
        accountId: a.id,
        ...(timeoutMs ? { timeoutMs } : {}),
      });
      if (background) this.cooldowns.clearSecondary(a.id);
      return client;
    } catch (err) {
      if (background) this.secondaryFailed(a, err);
      else void this.checkRefusal(a, err);
      throw err;
    }
  }

  private secondaryFailed(a: Account, err: unknown): void {
    if (failureClass(extractImapError(err)) !== 'other') this.cooldowns.secondaryFailure(a.id);
    void this.checkRefusal(a, err);
  }

  /**
   * The server refused the password on a second login (a pool session, a one-off login, the staleness probe)
   * while the persistent session, logged in before, still runs: most servers leave open sessions alone when a
   * password changes. One more login confirms it, then the session is closed and the account shows why. Without
   * this the session would go on, and each of those logins would fail again, which gets the instance's address
   * banned by servers that count failures. Not for a provider sign-in: its token has its own renewal.
   */
  private async checkRefusal(a: Account, err: unknown): Promise<void> {
    if (a.creds.oauthProvider || a.creds.accessToken || a.confirmingRefusal || loginVerdict(err) === null)
      return;
    if (a.mode !== 'persistent' || !a.client) return;
    const client = a.client;
    const tried = a.creds;
    const still = () => this.accounts.get(a.id) === a && a.client === client;
    a.confirmingRefusal = true;
    try {
      const creds = await this.credentials(a.id);
      // changed in Plimail meanwhile: the refusal was about the old password
      if (!creds || !still() || creds.pass !== tried.pass || creds.user !== tried.user) return;
      forceClose(await this.connector.open(creds, 'fresh', a.profile, { accountId: a.id }));
    } catch (again) {
      if (!still() || loginVerdict(again) === null) return;
      this.log?.warn(
        { accountId: a.id, err: imapErrorForLog(again) },
        'the server refuses the password of a running session: the session is closed',
      );
      this.credentialsRefused(a.id, again);
    } finally {
      a.confirmingRefusal = false;
    }
  }

  private connectFailed(a: Account, err: unknown): void {
    const text = extractImapError(err);
    const cls = failureClass(text);
    if (cls === 'auth') this.cooldowns.auth(a.id);
    if (cls === 'refusal') this.cooldowns.refusal(a.id);
    this.log?.warn({ accountId: a.id, err: scrubEmails(text) }, 'IMAP connect failed');
    this.recordError(a, text, err);
  }

  private recordError(a: Pick<Account, 'id' | 'creds'>, text: string, err?: unknown): void {
    const change = this.errors.record(a.id, text, {
      oauthProvider: a.creds.oauthProvider ?? null,
      oauthTenant: a.creds.oauthTenant ?? null,
      email: a.creds.email ?? null,
      terminalRefresh: oauthTerminal(err),
      freshToken: this.connector.tokenRefreshedWithin(a.id, FRESH_TOKEN_MS),
    });
    if (change?.kind === 'error') {
      this.emit({ type: 'account_error', accountId: a.id, error: change.text, code: change.code });
    }
  }

  private clearError(a: Account): void {
    // a session that drops again right away does not clear "keeps failing"; only a stable one does
    if (a.reconnectFailing) return;
    // One place announces a healthy account (INV-11): on an error to clear transition, and on the first
    // success of a session, which also clears an error a restart left in the database.
    const cleared = this.errors.clear(a.id)?.kind === 'cleared';
    if (!cleared && a.announced) return;
    a.announced = true;
    this.emit({ type: 'account_connected', accountId: a.id });
  }

  /**
   * The reconnect ladder (invariant: no endless reconnect in silence). Counts this persistent connect
   * attempt and sets when the next may run; false while the previous attempt's wait has not passed.
   * Reaching reconnectFailAfter is logged as an error and shown as an account error.
   */
  private admitReconnect(a: Account): boolean {
    const now = Date.now();
    if (now < a.retryAt) return false;
    a.reconnectAttempts++;
    a.retryAt = now + reconnectDelayMs(a.reconnectAttempts, this.t);
    if (a.reconnectAttempts >= this.t.reconnectFailAfter && !a.reconnectFailing) {
      a.reconnectFailing = true;
      const text = `IMAP connection keeps failing: ${a.reconnectAttempts} connection attempts without a stable session`;
      this.log?.error(
        { accountId: a.id, attempts: a.reconnectAttempts, nextAttempt: new Date(a.retryAt).toISOString() },
        text,
      );
      this.emit({ type: 'warning', accountId: a.id, kind: 'reconnect_failing', message: text });
      this.recordError(a, text);
    }
    return true;
  }

  /** The current session held stableConnectionMs with a good sync on it. */
  private stable(a: Account, now: number): boolean {
    return (
      a.reconnectAttempts > 0 &&
      a.connectedAt !== null &&
      now - a.connectedAt >= this.t.stableConnectionMs &&
      (a.lastSyncOkAt ?? 0) >= a.connectedAt
    );
  }

  /** Called whenever the persistent session goes away, before connectedAt is cleared. */
  private sessionEnded(a: Account): void {
    if (this.stable(a, Date.now())) this.resetReconnects(a, true);
  }

  private resetReconnects(a: Account, announce: boolean): void {
    const wasFailing = a.reconnectFailing;
    a.reconnectAttempts = 0;
    a.retryAt = 0;
    a.reconnectFailing = false;
    if (wasFailing && announce) {
      this.log?.info({ accountId: a.id }, 'IMAP connection stable again');
      this.clearError(a);
    }
  }

  /** The health check's verdict: the state, and the first broken invariant in words. */
  private assess(
    a: Account | undefined,
    lastError: string | null,
    lastSyncAgeMs: number,
  ): { state: ConnState; problem: string | null } {
    if (!a) return { state: 'stopped', problem: null };
    // A floor near the warning threshold would paint every quiet account red between two ticks.
    const stale = lastSyncAgeMs > Math.max(this.t.staleSyncWarnMs, 2 * this.syncIntervalFloorMs);
    const idleMissed =
      this.idleExpected(a) && !idling(a.client) && a.idleMissStreak >= this.t.idleMissWarnStreak;
    // a deaf session not replaced (yet, or again within idleDeafReplaceEveryMs): push is down to the probe
    const deaf = Boolean(a.client) && a.sessionIdleMisses >= this.t.idleDeafReplaceAfter;
    const problem = a.reconnectFailing
      ? `reconnects keep failing: ${a.reconnectAttempts} attempts without a stable session`
      : lastError
        ? `error: ${lastError}`
        : stale
          ? `no successful sync for ${Math.round(lastSyncAgeMs / 60_000)} min`
          : idleMissed
            ? `IDLE-capable account not idling for ${a.idleMissStreak} health checks`
            : deaf
              ? `IDLE missed new mail ${a.sessionIdleMisses} times on this session`
              : null;
    let state: ConnState;
    if (a.reconnectFailing || lastError || stale) state = 'failed';
    else if (a.mode === 'poll-only') state = 'polling';
    else if (!a.client) state = 'reconnecting';
    else if (deaf) state = 'polling';
    else if (idling(a.client)) state = 'idle';
    else if (this.idleExpected(a)) state = idleMissed ? 'polling' : 'syncing';
    else state = 'polling';
    return { state, problem };
  }

  private live(a: Account): boolean {
    return a.mode === 'poll-only' ? a.tickTimer !== null : Boolean(a.client?.usable);
  }

  private idleExpected(a: Account): boolean {
    return (
      a.mode === 'persistent' && a.profile.usesIdle !== false && Boolean(a.client?.capabilities?.has('IDLE'))
    );
  }

  private warn(a: Account, kind: Extract<ConnEvent, { type: 'warning' }>['kind'], message: string): void {
    this.log?.warn({ accountId: a.id, kind }, message);
    this.emit({ type: 'warning', accountId: a.id, kind, message });
  }

  private emit(e: ConnEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch (err) {
        this.log?.error({ err, event: e.type }, 'connection event listener threw');
      }
    }
  }

  private ensureHealthTimer(): void {
    if (this.healthTimer) return;
    this.healthTimer = unref(setInterval(() => this.checkHealth(), this.t.healthCheckMs));
    if (this.t.idleProbeMs > 0 && !this.idleProbeTimer) {
      this.idleProbeTimer = unref(setInterval(() => void this.probeIdle(), this.t.idleProbeMs));
    }
  }
}

/** STATUS INBOX (MESSAGES UIDNEXT); a server that leaves either out fails the probe rather than fooling it. */
async function inboxStatus(client: ImapFlow): Promise<InboxStatus> {
  const st = await client.status('INBOX', { messages: true, uidNext: true });
  if (!st || typeof st.messages !== 'number' || typeof st.uidNext !== 'number') {
    throw new Error('STATUS INBOX answered without MESSAGES or UIDNEXT');
  }
  return { messages: st.messages, uidNext: st.uidNext };
}

function mailboxPath(client: ImapFlow): string | null {
  const box = client.mailbox;
  return box ? box.path : null;
}

function mailboxExists(client: ImapFlow): number {
  const box = client.mailbox;
  return box && typeof box.exists === 'number' ? box.exists : 0;
}

/**
 * The session really idles: imapflow keeps `idling` set while it polls with NOOP instead, once the server
 * refused IDLE (`skipIdle`, not in its types), and such a session hears of new mail only at each NOOP.
 */
function idling(client: ImapFlow | null | undefined): boolean {
  return Boolean(client?.idling) && (client as { skipIdle?: boolean }).skipIdle !== true;
}

const isoOrNull = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
