// Timings of the connection layer (SPEC.md sections 1-4). All in milliseconds.
// Every value can be overridden through ConnectionManagerOptions.timings, which the lab tests use
// to shrink minutes into seconds; production keeps these.
export const defaultTimings = {
  /** Persistent, reconnect, fresh-login, poll-only and pool connects. */
  connectTimeoutMs: 30_000,
  /** Host resolution before a connect (INV-18). */
  resolveTimeoutMs: 15_000,
  /** Folder LIST of a folder list sync (INV-18). */
  folderListTimeoutMs: 20_000,
  /** Per-host concurrent handshakes (bounds the open rate, not open connections). */
  connectConcurrencyPerHost: 3,
  /** Per-host connections for background work (poll-only ticks, backfill, STATUS). */
  backgroundConnMaxPerHost: 2,
  backgroundAdmissionTimeoutMs: 30_000,
  poolSize: 4,
  poolRefreshTimeoutMs: 10_000,
  poolStallTimeoutMs: 45_000,
  /** imapflow's own socket idle timeout, set explicitly so the TTL below is provably under it. */
  socketTimeoutMs: 5 * 60_000,
  /** An unused pooled session is closed cleanly this long after its last use (below socketTimeoutMs). */
  poolIdleTtlMs: 4 * 60_000,
  /** Kept below the body route's 40 s deadline. */
  acquireTimeoutMs: 35_000,
  /** Arms IDLE after this much quiet. MUST stay below minSyncIntervalMs, see idleOptions(). */
  autoIdleDelayMs: 3_000,
  defaultIdleKeepaliveMs: 25 * 60_000,
  minSyncIntervalMs: 15_000,
  defaultSyncIntervalMs: 60_000,
  /** First tick after a random jitter in [0, min(interval, this)). */
  maxTickJitterMs: 30_000,
  /** Wall clock of one INBOX tick on the persistent connection. */
  tickTimeoutMs: 55_000,
  /** Initial folder sync (20 s) plus initial INBOX sync (40 s). */
  initialSyncTimeoutMs: 60_000,
  /** Poll-only tick: folder sync (20 s) plus INBOX sync (40 s). */
  pollTickTimeoutMs: 60_000,
  /** A manual sync of a poll-only account this soon after its last poll joins it (no new login). */
  manualPollMinGapMs: 60_000,
  persistentCommandTimeoutMs: 5_000,
  throttleSkipTicks: 4,
  healthCheckMs: 90_000,
  staleSyncWarnMs: 5 * 60_000,
  idleMissWarnStreak: 3,
  /**
   * IDLE deafness probe (SPEC rule 37a): while the persistent session idles, STATUS INBOX on a pooled session
   * this often, compared with what IDLE announced. 0 turns it off. Dovecot without inotify looks at the
   * mailbox every 30 s on its own, a server that never looks is only caught by this or the interval tick.
   */
  idleProbeMs: 30_000,
  /** How long an EXISTS still in flight gets after the probe saw new mail, before IDLE counts as deaf. */
  idleProbeGraceMs: 5_000,
  /** The probe's STATUS, pool lease included. */
  idleProbeTimeoutMs: 10_000,
  /** Probe misses after which the persistent session is deaf and replaced (one login). */
  idleDeafReplaceAfter: 2,
  /** At most one deaf session replaced per this long: a server whose every session is deaf is not hammered. */
  idleDeafReplaceEveryMs: 30 * 60_000,
  flagsDebounceMs: 500,
  expungeDebounceMs: 1_500,
  defaultConnectStaggerMs: 200,
  /** Refusal and secondary ladders: 30 s * 2^(n-1), at most 15 min. */
  refusalBaseMs: 30_000,
  refusalMaxMs: 15 * 60_000,
  /** Auth ladder: 5 min * 2^(n-1), exponent capped at 10, at most 6 h. */
  authBaseMs: 5 * 60_000,
  authMaxMs: 6 * 60 * 60_000,
  /**
   * Reconnect ladder of the persistent connection, whatever the failure: the attempt after the n-th
   * waits reconnectBaseMs * 2^(n-2) (the second is immediate), at most reconnectMaxMs. Only a session
   * that stayed up stableConnectionMs with a good sync resets it, so a connection that drops right
   * after every login is bounded too.
   */
  reconnectBaseMs: 30_000,
  reconnectMaxMs: 15 * 60_000,
  stableConnectionMs: 5 * 60_000,
  /** Attempts without a stable session before the account is reported failed (error log, account_error). */
  reconnectFailAfter: 5,
  /** Consecutive refusals before an account error is shown. */
  accountErrorMinStreak: 2,
};

export type Timings = typeof defaultTimings;
