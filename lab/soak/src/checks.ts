// The soak's verdicts, kept free of I/O so each rule is tested on its own.

/** The fields of ConnectionManager.health() the soak judges. */
export type HealthView = {
  mode: 'persistent' | 'poll-only' | 'stopped';
  connected: boolean;
  idling: boolean;
  idleExpected: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  cooldownUntil: string | null;
};

export type IdleVerdict =
  | { ok: true; state: 'idling' | 'poll-only' | 'backoff' | 'excused' }
  | { ok: false; reason: string };

export type IdleRules = {
  /** A persistent or poll-only account must have synced at least this recently. */
  maxSyncAgeMs: number;
};

/**
 * An account is fine when it idles on a connection that still ticks, polls on time (poll-only), or sits
 * in a backoff the connection layer documents (`cooldownUntil`). `excusedUntil` covers a fault the soak
 * injected on this account, plus the recovery grace after it is healed.
 */
export function judgeIdle(h: HealthView, now: number, excusedUntil: number, rules: IdleRules): IdleVerdict {
  const cooldown = h.cooldownUntil ? Date.parse(h.cooldownUntil) : 0;
  if (cooldown > now) return { ok: true, state: 'backoff' };
  if (now < excusedUntil) return { ok: true, state: 'excused' };
  const age = h.lastSyncAt ? now - Date.parse(h.lastSyncAt) : Number.POSITIVE_INFINITY;
  const stale = age > rules.maxSyncAgeMs;
  const ageText = Number.isFinite(age) ? `${Math.round(age / 1000)} s ago` : 'never';
  if (h.mode === 'poll-only') {
    if (h.connected && !stale) return { ok: true, state: 'poll-only' };
    return {
      ok: false,
      reason: `poll-only account not polling (connected=${h.connected}, last sync ${ageText})`,
    };
  }
  if (h.mode === 'stopped') return { ok: false, reason: 'account is stopped' };
  if (!h.connected)
    return { ok: false, reason: `not connected, no backoff (lastError=${h.lastError ?? 'none'})` };
  if (h.idleExpected && !h.idling) return { ok: false, reason: 'IDLE-capable connection is not idling' };
  if (stale) return { ok: false, reason: `idling but no successful sync (last ${ageText})` };
  return { ok: true, state: 'idling' };
}

/**
 * Extends an account's excuse while the connection layer reports a cooldown: once it expires the account
 * gets `graceMs` to reconnect (the health check runs every 90 s, a tick every interval).
 */
export function extendExcuse(prev: number, h: HealthView, now: number, graceMs: number): number {
  const cooldown = h.cooldownUntil ? Date.parse(h.cooldownUntil) : 0;
  return cooldown > now ? Math.max(prev, cooldown + graceMs) : prev;
}

export type FolderState = { uids: number[]; seen: number[]; flagged: number[] };

export type FolderDiff = {
  /** On the server, not in the cache: mail the user cannot see. */
  missing: number[];
  /** In the cache, gone from the server: an action on it would hit the wrong message or nothing. */
  extra: number[];
  /** UIDs present on both sides whose \Seen or \Flagged differs. */
  flagMismatch: number[];
};

export function diffFolder(server: FolderState, cache: FolderState): FolderDiff {
  const s = new Set(server.uids);
  const c = new Set(cache.uids);
  const both = server.uids.filter((u) => c.has(u));
  const sSeen = new Set(server.seen);
  const cSeen = new Set(cache.seen);
  const sFlag = new Set(server.flagged);
  const cFlag = new Set(cache.flagged);
  return {
    missing: server.uids.filter((u) => !c.has(u)),
    extra: cache.uids.filter((u) => !s.has(u)),
    flagMismatch: both.filter((u) => sSeen.has(u) !== cSeen.has(u) || sFlag.has(u) !== cFlag.has(u)),
  };
}

export const isConverged = (d: FolderDiff): boolean =>
  d.missing.length === 0 && d.extra.length === 0 && d.flagMismatch.length === 0;

export type Sample = { t: number; value: number };

export type Trend = {
  baseline: number;
  last: number;
  growth: number;
  /** Least-squares slope, per minute. */
  slopePerMin: number;
  ok: boolean;
};

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
};

/**
 * Is a series flat? Compares the median of the first `window` samples after the warm-up with the median
 * of the last `window`, so one GC-unlucky sample does not decide. Growth beyond `maxGrowth` (absolute)
 * and `maxRatio` (relative to the baseline) both have to be exceeded to fail.
 */
export function trend(
  samples: Sample[],
  opts: { warmupMs: number; window?: number; maxGrowth: number; maxRatio: number },
): Trend | null {
  const t0 = samples[0]?.t;
  if (t0 === undefined) return null;
  const kept = samples.filter((s) => s.t - t0 >= opts.warmupMs);
  const w = opts.window ?? 3;
  if (kept.length < 2 * w) return null;
  const baseline = median(kept.slice(0, w).map((s) => s.value));
  const last = median(kept.slice(-w).map((s) => s.value));
  const growth = last - baseline;
  const mx = kept.reduce((a, s) => a + s.t, 0) / kept.length;
  const my = kept.reduce((a, s) => a + s.value, 0) / kept.length;
  const num = kept.reduce((a, s) => a + (s.t - mx) * (s.value - my), 0);
  const den = kept.reduce((a, s) => a + (s.t - mx) ** 2, 0);
  const slopePerMin = den === 0 ? 0 : (num / den) * 60_000;
  const ok = growth <= opts.maxGrowth || growth <= opts.maxRatio * baseline;
  return { baseline, last, growth, slopePerMin, ok };
}

/** Parses `--name=value` flags; bare `--name` is `true`. */
export function parseFlags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (m?.[1]) out.set(m[1], m[2] ?? 'true');
  }
  return out;
}

/** Small seeded PRNG (mulberry32), so a failing run can be replayed with the same `--seed`. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type RateLimits = {
  /** Incomplete INBOX syncs per hour that no injected fault explains. The last clean run had none. */
  incompletePerHour: number;
  /** "server answers disagree with each other" warnings per hour, from any folder. */
  disagreePerHour: number;
};

export const DEFAULT_RATE_LIMITS: RateLimits = { incompletePerHour: 0, disagreePerHour: 2 };

/**
 * Events per hour, over at least one hour: a rate measured on a shorter run says little (two benign
 * retries in 28 minutes would read as 4/h), so a short run is held to the same absolute count as a full hour.
 */
const perHour = (count: number, durationMs: number) => (count * 3_600_000) / Math.max(durationMs, 3_600_000);

/**
 * Judges the two engine warnings that signal a sync limping: an INBOX sync that ended incomplete, and the
 * server answering inconsistently. Rates are per hour of run, with a floor of one hour (see perHour). Returns one message per exceeded limit.
 */
export function judgeRates(
  counts: { incompleteInbox: number; disagree: number },
  durationMs: number,
  limits: RateLimits = DEFAULT_RATE_LIMITS,
): string[] {
  if (durationMs <= 0) return [];
  const out: string[] = [];
  const inc = perHour(counts.incompleteInbox, durationMs);
  if (inc > limits.incompletePerHour)
    out.push(
      `${counts.incompleteInbox} incomplete INBOX sync(s) = ${inc.toFixed(1)}/h, limit ${limits.incompletePerHour}/h`,
    );
  const dis = perHour(counts.disagree, durationMs);
  if (dis > limits.disagreePerHour)
    out.push(
      `${counts.disagree} "server answers disagree" warning(s) = ${dis.toFixed(1)}/h, limit ${limits.disagreePerHour}/h`,
    );
  return out;
}

/**
 * An `account_error` is explained when the soak had a fault on that account at the time, or was still
 * inside the recovery grace after it. `excusedUntil` is the same per-account deadline the idle check uses.
 */
export const isExplainedError = (at: number, excusedUntil: number): boolean => at < excusedUntil;
