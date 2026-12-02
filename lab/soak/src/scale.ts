// What the scale profile measures on top of the soak's checks: a timeline of memory, sockets, Postgres
// connections and event-loop delay; the latency of the user's actions (fetchBody, flags, move) while the
// engine works; and Postgres's slowest statements (pg_stat_statements), the engine's own only.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { ImapMailEngine } from '@plimail/imap';
import type pg from 'pg';

/** Folder layout of account `i` (0-based) for a profile. */
export type Layout = (i: number) => Record<string, number>;

const SMALL = { INBOX: 40, Archive: 15, Work: 10, Trash: 5 };
/** The scale profile also fills Sent, so the first header of a folder other than INBOX can be timed. */
const SCALE_SMALL = { ...SMALL, Sent: 10 };

export type Profile = {
  accounts: number;
  maxPersistent: number;
  layout: Layout;
  /** Bound on the first sync of every folder (the default profile's is the round bound). */
  initialConvergeSeconds: number | null;
  /** One user action every this many ms (0: none). */
  probeMs: number;
  stack: 'default' | 'scale';
};

/**
 * scale: 50 accounts, the last 10 poll-only; soak01..soak03 have a 50 000-message INBOX, and five folders
 * of 10 000 ("Big") sit on soak04..soak07 and on soak50, which is poll-only.
 */
export const PROFILES: Record<'default' | 'scale', Profile> = {
  default: {
    accounts: 10,
    maxPersistent: 8,
    layout: () => SMALL,
    initialConvergeSeconds: null,
    probeMs: 0,
    stack: 'default',
  },
  scale: {
    accounts: 50,
    maxPersistent: 40,
    layout: (i) =>
      i < 3
        ? { ...SCALE_SMALL, INBOX: 50_000 }
        : (i >= 3 && i < 7) || i === 49
          ? { ...SCALE_SMALL, Big: 10_000 }
          : SCALE_SMALL,
    initialConvergeSeconds: 3600,
    probeMs: 1000,
    stack: 'scale',
  },
};

// ---- percentiles

export function percentiles(xs: number[]): { n: number; p50: number; p95: number; p99: number; max: number } {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) =>
    s.length === 0 ? 0 : (s[Math.min(s.length - 1, Math.floor(q * s.length))] as number);
  return { n: s.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: s.at(-1) ?? 0 };
}

// ---- timeline

export type TimelineSample = {
  t: number;
  heapMB: number;
  rssMB: number;
  /** IMAP sockets of the engine (to the soak proxies). */
  imapSockets: number;
  /** Engine's pg.Pool: open, idle, and queries waiting for a connection. */
  poolTotal: number;
  poolIdle: number;
  poolWaiting: number;
  /** Server side: backends of the engine's role. */
  pgBackends: number;
  rows: number;
  /** Event-loop delay over the sample interval, in ms. */
  eldP99: number;
  eldMax: number;
};

export class Timeline {
  readonly samples: TimelineSample[] = [];
  private readonly eld = monitorEventLoopDelay({ resolution: 20 });
  private timer: NodeJS.Timeout | null = null;
  private readonly opts: {
    everyMs: number;
    enginePool: pg.Pool;
    probePool: pg.Pool;
    engineRole: string;
    imapSockets: () => number;
  };

  constructor(opts: Timeline['opts']) {
    this.opts = opts;
  }

  start(): void {
    this.eld.enable();
    this.timer = setInterval(() => void this.sample().catch(() => {}), this.opts.everyMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.eld.disable();
  }

  async sample(): Promise<TimelineSample> {
    const mem = process.memoryUsage();
    const p = this.opts.enginePool;
    const [conns, rows] = await Promise.all([
      this.opts.probePool.query<{ n: string }>(
        'SELECT count(*) AS n FROM pg_stat_activity WHERE usename = $1',
        [this.opts.engineRole],
      ),
      this.opts.probePool.query<{ n: string }>('SELECT count(*) AS n FROM messages'),
    ]);
    const s: TimelineSample = {
      t: Date.now(),
      heapMB: mem.heapUsed / 2 ** 20,
      rssMB: mem.rss / 2 ** 20,
      imapSockets: this.opts.imapSockets(),
      poolTotal: p.totalCount,
      poolIdle: p.idleCount,
      poolWaiting: p.waitingCount,
      pgBackends: Number(conns.rows[0]?.n ?? 0),
      rows: Number(rows.rows[0]?.n ?? 0),
      eldP99: this.eld.percentile(99) / 1e6,
      eldMax: this.eld.max / 1e6,
    };
    this.eld.reset();
    this.samples.push(s);
    return s;
  }

  /** Peaks over the whole run (and over samples from `from` on). */
  peaks(from = 0) {
    const xs = this.samples.filter((s) => s.t >= from);
    const max = (k: keyof TimelineSample) => xs.reduce((m, s) => Math.max(m, s[k]), 0);
    return {
      heapMB: max('heapMB'),
      rssMB: max('rssMB'),
      imapSockets: max('imapSockets'),
      poolTotal: max('poolTotal'),
      poolWaiting: max('poolWaiting'),
      pgBackends: max('pgBackends'),
      eldP99: max('eldP99'),
      eldMax: max('eldMax'),
      samplesWithWaiters: xs.filter((s) => s.poolWaiting > 0).length,
      samples: xs.length,
    };
  }
}

// ---- user actions under load

export type ProbeKind = 'fetchBody' | 'flag' | 'move';

type Row = { folder: string; uid: string; message_id: string | null; is_starred: boolean };

/**
 * One user action at a time on a random account, through the engine as the API calls it: open a message
 * (the newest page, or anywhere in a big folder), star or unstar one, move one between Archive and Work.
 * Latency is recorded per phase; failures are counted, not judged (a fault the soak injected explains them).
 */
export class Prober {
  readonly latency = new Map<string, number[]>();
  readonly errors = new Map<string, number>();
  phase = 'initial';
  private readonly engine: ImapMailEngine;
  private readonly pool: pg.Pool;
  private readonly accountIds: string[];
  private readonly layout: Layout;
  private readonly random: () => number;

  constructor(
    engine: ImapMailEngine,
    pool: pg.Pool,
    accountIds: string[],
    layout: Layout,
    random: () => number,
  ) {
    this.engine = engine;
    this.pool = pool;
    this.accountIds = accountIds;
    this.layout = layout;
    this.random = random;
  }

  private async pickRow(accountId: string, folder: string): Promise<Row | null> {
    // half the time the newest page (what a user opens), otherwise anywhere in the folder
    const deep = this.random() < 0.5;
    const r = await this.pool.query<Row>(
      `SELECT folder, uid, message_id, is_starred FROM messages
        WHERE account_id = $1 AND folder = $2 AND is_deleted = false
        ORDER BY date DESC LIMIT 1 OFFSET $3`,
      [accountId, folder, deep ? Math.floor(this.random() * 2000) : Math.floor(this.random() * 30)],
    );
    return r.rows[0] ?? null;
  }

  async step(): Promise<void> {
    const i = Math.floor(this.random() * this.accountIds.length);
    const accountId = this.accountIds[i] as string;
    const r = this.random();
    const kind: ProbeKind = r < 0.6 ? 'fetchBody' : r < 0.85 ? 'flag' : 'move';
    const folders = Object.keys(this.layout(i));
    const folder =
      kind === 'move'
        ? this.random() < 0.5
          ? 'Archive'
          : 'Work'
        : (folders[Math.floor(this.random() * folders.length)] as string);
    let row: Row | null;
    try {
      row = await this.pickRow(accountId, folder);
    } catch {
      return;
    }
    if (!row) return;
    const ref = { accountId, folder: row.folder, uid: Number(row.uid), messageId: row.message_id };
    const key = `${this.phase}:${kind}`;
    const t0 = performance.now();
    try {
      if (kind === 'fetchBody') await this.engine.fetchBody(ref);
      else if (kind === 'flag')
        await this.engine.setFlags([ref], ['\\Flagged'], row.is_starred ? 'remove' : 'add');
      else {
        const out = await this.engine.move([ref], folder === 'Archive' ? 'Work' : 'Archive');
        if (out.failed.length > 0) throw new Error(out.failed[0]?.reason ?? 'not moved');
      }
      const ms = performance.now() - t0;
      const xs = this.latency.get(key) ?? [];
      xs.push(ms);
      this.latency.set(key, xs);
    } catch {
      this.errors.set(key, (this.errors.get(key) ?? 0) + 1);
    }
  }

  summary(): Record<string, ReturnType<typeof percentiles> & { errors: number }> {
    const keys = new Set([...this.latency.keys(), ...this.errors.keys()]);
    const out: Record<string, ReturnType<typeof percentiles> & { errors: number }> = {};
    for (const k of [...keys].sort())
      out[k] = { ...percentiles(this.latency.get(k) ?? []), errors: this.errors.get(k) ?? 0 };
    return out;
  }
}

// ---- Postgres

/** A role for the soak's own queries, so pg_stat_statements and pg_stat_activity can leave them out. */
export async function createProbeRole(admin: pg.Pool, role: string): Promise<void> {
  await admin.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
      CREATE ROLE ${role} LOGIN PASSWORD '${role}';
    END IF; END $$`);
  await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
  await admin.query(`GRANT pg_read_all_stats TO ${role}`);
}

export type StatementStat = {
  query: string;
  calls: number;
  totalMs: number;
  meanMs: number;
  maxMs: number;
  rows: number;
};

/** True when pg_stat_statements is loaded (the scale stack preloads it). */
export async function resetStatements(admin: pg.Pool): Promise<boolean> {
  try {
    await admin.query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
    await admin.query('SELECT pg_stat_statements_reset()');
    return true;
  } catch {
    return false;
  }
}

/** The engine role's statements, by total time and by worst single call. */
export async function topStatements(
  admin: pg.Pool,
  role: string,
  limit = 12,
): Promise<{ byTotal: StatementStat[]; byMax: StatementStat[]; calls: number; totalMs: number }> {
  const q = (order: string) =>
    admin.query<{ query: string; calls: string; total: number; mean: number; max: number; rows: string }>(
      `SELECT left(regexp_replace(query, '\\s+', ' ', 'g'), 220) AS query, calls, total_exec_time AS total,
              mean_exec_time AS mean, max_exec_time AS max, rows
         FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid
        WHERE r.rolname = $1 ORDER BY ${order} DESC LIMIT $2`,
      [role, limit],
    );
  const map = (r: {
    query: string;
    calls: string;
    total: number;
    mean: number;
    max: number;
    rows: string;
  }) => ({
    query: r.query,
    calls: Number(r.calls),
    totalMs: Math.round(r.total),
    meanMs: Number(r.mean.toFixed(2)),
    maxMs: Math.round(r.max),
    rows: Number(r.rows),
  });
  const [byTotal, byMax, sum] = await Promise.all([
    q('total_exec_time'),
    q('max_exec_time'),
    admin.query<{ calls: string; total: number }>(
      `SELECT coalesce(sum(calls), 0) AS calls, coalesce(sum(total_exec_time), 0) AS total
         FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid WHERE r.rolname = $1`,
      [role],
    ),
  ]);
  return {
    byTotal: byTotal.rows.map(map),
    byMax: byMax.rows.map(map),
    calls: Number(sum.rows[0]?.calls ?? 0),
    totalMs: Math.round(Number(sum.rows[0]?.total ?? 0)),
  };
}
