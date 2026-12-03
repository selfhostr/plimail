// The IDLE deafness probe (SPEC.md rule 37a). A server can keep a session in IDLE, answer its keepalives and
// still never tell it about new mail: Dovecot that cannot get an inotify instance ("Inotify instance limit
// for user ... exceeded, disabling") only looks at the mailbox every 30 s on its own, and a broken server
// may never look. Nothing on the idling connection shows it. The probe asks another session for STATUS
// INBOX and compares it with what IDLE told the persistent session; the manager wires the timer, the
// grace period and what to do about a miss.

/** What the server says about INBOX, over a session other than the idling one. */
export type InboxStatus = { messages: number; uidNext: number };

/** What IDLE told the persistent session. */
export type IdleView = {
  /** The session's EXISTS count of INBOX. */
  exists: number;
  /** EXISTS responses that grew the count, since the session opened. */
  heard: number;
};

/** The previous probe on the same session: its UIDNEXT, and the `heard` count when it ran. */
export type IdleBaseline = { uidNext: number; heard: number };

/**
 * True when the server holds mail IDLE did not announce: more messages than the session knows of, or a
 * UIDNEXT that moved since the previous probe while no EXISTS came in. The second catches a delivery that
 * an expunge hid from the count. A message delivered and removed again before a working IDLE reported
 * either is a false positive; its only cost is one extra sync.
 */
export function idleMissed(server: InboxStatus, view: IdleView, baseline: IdleBaseline | null): boolean {
  if (server.messages > view.exists) return true;
  return baseline !== null && server.uidNext > baseline.uidNext && view.heard === baseline.heard;
}

export type IdleProbeHealth = {
  /** Last probe that got an answer, ISO; null before the first. */
  lastProbeAt: string | null;
  /**
   * Probes skipped because no pooled session was idle: the probe never logs in for itself, so an account
   * with no recent activity on its pool is not probed (the interval tick still bounds the delay).
   */
  skippedNoSession: number;
  /** Last time the probe found mail IDLE had not announced (`idle_deaf`), ISO. */
  lastMissAt: string | null;
  /** Misses since the account was started. */
  misses: number;
  /** The last probe failure, cleared by a probe that got an answer. */
  lastError: string | null;
};

export const emptyIdleProbeHealth = (): IdleProbeHealth => ({
  lastProbeAt: null,
  skippedNoSession: 0,
  lastMissAt: null,
  misses: 0,
  lastError: null,
});

/**
 * `IMAP_IDLE_PROBE_SECONDS`: unset, empty or non-numeric keeps the default; `0` or less turns the probe off;
 * anything else is seconds, at least 5 (fractions are rounded down).
 */
export function parseIdleProbeSeconds(raw: string | undefined, fallbackMs: number): number {
  if (raw === undefined || raw.trim() === '') return fallbackMs;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallbackMs;
  if (n <= 0) return 0;
  return Math.max(5, Math.floor(n)) * 1000;
}
