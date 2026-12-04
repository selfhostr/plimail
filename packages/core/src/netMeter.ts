// Counts what the process asks of remote servers: IMAP connections and commands, SMTP sessions, CalDAV and
// CardDAV requests, other outbound HTTPS (favicons, images). A mail server that blocks an address for too many
// connections (mail.example.org did) is only understood with numbers; the summary is logged every `everyMs`.
import type { Logger } from 'pino';

export type NetKind = 'imap' | 'smtp' | 'dav' | 'https';

/** Scopes listed per kind in one summary; the rest are added up under `others`. */
const MAX_SCOPES = 25;

export type NetSummary = {
  windowMs: number;
  /** Per kind, per operation, over every scope. */
  totals: Partial<Record<NetKind, Record<string, number>>>;
  /** Per kind, per scope (host, or `host/account`), per operation. */
  scopes: Partial<Record<NetKind, Record<string, Record<string, number>>>>;
};

export class NetMeter {
  private counts = new Map<string, number>();
  private since: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.since = now();
  }

  count(kind: NetKind, scope: string, op: string, n = 1): void {
    const key = `${kind}\u0000${scope}\u0000${op}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + n);
  }

  /** What was counted since the last reset; `reset` starts a new window. */
  summary(reset = false): NetSummary {
    const totals: NetSummary['totals'] = {};
    const byScope: Partial<Record<NetKind, Map<string, Record<string, number>>>> = {};
    for (const [key, n] of this.counts) {
      const [kind, scope, op] = key.split('\u0000') as [NetKind, string, string];
      const t = totals[kind] ?? {};
      totals[kind] = t;
      t[op] = (t[op] ?? 0) + n;
      const m = byScope[kind] ?? new Map<string, Record<string, number>>();
      byScope[kind] = m;
      const s = m.get(scope) ?? {};
      s[op] = (s[op] ?? 0) + n;
      m.set(scope, s);
    }
    const scopes: NetSummary['scopes'] = {};
    for (const [kind, m] of Object.entries(byScope) as [NetKind, Map<string, Record<string, number>>][]) {
      const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
      const sorted = [...m.entries()].sort((a, b) => sum(b[1]) - sum(a[1]));
      const out: Record<string, Record<string, number>> = {};
      for (const [scope, ops] of sorted.slice(0, MAX_SCOPES)) out[scope] = ops;
      if (sorted.length > MAX_SCOPES) {
        const rest: Record<string, number> = {};
        for (const [, ops] of sorted.slice(MAX_SCOPES))
          for (const [op, n] of Object.entries(ops)) rest[op] = (rest[op] ?? 0) + n;
        out[`others (${sorted.length - MAX_SCOPES})`] = rest;
      }
      scopes[kind] = out;
    }
    const windowMs = this.now() - this.since;
    if (reset) {
      this.counts = new Map();
      this.since = this.now();
    }
    return { windowMs, totals, scopes };
  }

  /** Logs the summary every `everyMs` (nothing when nothing was counted) and starts a new window. */
  start(log: Pick<Logger, 'info'>, everyMs: number): void {
    if (this.timer || everyMs <= 0) return;
    this.since = this.now();
    this.timer = setInterval(() => {
      if (this.counts.size === 0) {
        this.since = this.now();
        return;
      }
      log.info({ net: this.summary(true) }, 'network calls to remote servers');
    }, everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** The process-wide meter: the IMAP connector, the SMTP transport and the HTTP fetches count here. */
export const netMeter = new NetMeter();
