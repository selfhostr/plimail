// Pure helpers of the API soak: trend of a series, UID and flag diffs, health tallies. Unit tested.

/** UIDs, \Seen and \Flagged of one folder, from the server or from the database. */
export type FolderState = { uids: number[]; seen: number[]; flagged: number[] };

export type FolderDiff = {
  folder: string;
  missingInDb: number[];
  extraInDb: number[];
  seenDiff: number[];
  flaggedDiff: number[];
};

const sorted = (xs: Iterable<number>) => [...xs].sort((a, b) => a - b);

/** Per folder, what the database has wrong against the server. Folders equal on both sides are left out. */
export function diffAccount(server: Map<string, FolderState>, db: Map<string, FolderState>): FolderDiff[] {
  const out: FolderDiff[] = [];
  for (const folder of sorted2([...new Set([...server.keys(), ...db.keys()])])) {
    const s = server.get(folder) ?? { uids: [], seen: [], flagged: [] };
    const d = db.get(folder) ?? { uids: [], seen: [], flagged: [] };
    const sUids = new Set(s.uids);
    const dUids = new Set(d.uids);
    const both = s.uids.filter((u) => dUids.has(u));
    const sSeen = new Set(s.seen);
    const dSeen = new Set(d.seen);
    const sFlag = new Set(s.flagged);
    const dFlag = new Set(d.flagged);
    const diff: FolderDiff = {
      folder,
      missingInDb: sorted(s.uids.filter((u) => !dUids.has(u))),
      extraInDb: sorted(d.uids.filter((u) => !sUids.has(u))),
      seenDiff: sorted(both.filter((u) => sSeen.has(u) !== dSeen.has(u))),
      flaggedDiff: sorted(both.filter((u) => sFlag.has(u) !== dFlag.has(u))),
    };
    if (diffSize(diff) > 0) out.push(diff);
  }
  return out;
}

function sorted2(xs: string[]): string[] {
  return [...xs].sort();
}

export function diffSize(d: FolderDiff): number {
  return d.missingInDb.length + d.extraInDb.length + d.seenDiff.length + d.flaggedDiff.length;
}

/**
 * What two diffs taken some time apart have in common: a UID still wrong the second time is persistent,
 * one that cleared was a message in flight (appended, moved or flagged between the two reads).
 */
export function persistentDiff(first: FolderDiff[], second: FolderDiff[]): FolderDiff[] {
  const out: FolderDiff[] = [];
  for (const b of second) {
    const a = first.find((f) => f.folder === b.folder);
    if (!a) continue;
    const keep = (x: number[], y: number[]) => {
      const set = new Set(x);
      return y.filter((u) => set.has(u));
    };
    const d: FolderDiff = {
      folder: b.folder,
      missingInDb: keep(a.missingInDb, b.missingInDb),
      extraInDb: keep(a.extraInDb, b.extraInDb),
      seenDiff: keep(a.seenDiff, b.seenDiff),
      flaggedDiff: keep(a.flaggedDiff, b.flaggedDiff),
    };
    if (diffSize(d) > 0) out.push(d);
  }
  return out;
}

/** Least-squares slope of y over x, or null with fewer than two distinct x. */
export function slope(points: ReadonlyArray<readonly [number, number]>): number | null {
  if (points.length < 2) return null;
  const n = points.length;
  const mx = points.reduce((s, [x]) => s + x, 0) / n;
  const my = points.reduce((s, [, y]) => s + y, 0) / n;
  let num = 0;
  let den = 0;
  for (const [x, y] of points) {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  }
  return den === 0 ? null : num / den;
}

/** Value at percentile p (0..100) of a list, nearest rank; null when empty. */
export function percentile(xs: readonly number[], p: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const rank = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[rank] ?? null;
}

/** One account in one `GET /api/health` answer, the fields the soak reads. */
export type HealthAccount = {
  accountId: string;
  connected: boolean;
  idling: boolean;
  mode: 'idle' | 'poll' | null;
  lastError: string | null;
  problem?: string;
};

export type HealthTally = { samples: number; idling: number; poll: number; problems: Map<string, number> };

/** Adds one health answer to the per-account tallies, skipping accounts under a fault right now. */
export function tallyHealth(
  tallies: Map<string, HealthTally>,
  accounts: readonly HealthAccount[],
  underFault: ReadonlySet<string> = new Set(),
): void {
  for (const a of accounts) {
    if (underFault.has(a.accountId)) continue;
    const t = tallies.get(a.accountId) ?? { samples: 0, idling: 0, poll: 0, problems: new Map() };
    tallies.set(a.accountId, t);
    t.samples++;
    if (a.idling) t.idling++;
    if (a.mode === 'poll') t.poll++;
    if (a.problem) t.problems.set(a.problem, (t.problems.get(a.problem) ?? 0) + 1);
  }
}

/** `--name=value` flags. */
export function parseFlags(argv: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of argv) {
    const m = /^--([a-z0-9-]+)(?:=(.*))?$/.exec(a);
    if (m?.[1]) out.set(m[1], m[2] ?? 'true');
  }
  return out;
}

/** A seeded pseudo-random generator (mulberry32), so a run can be replayed. */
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

/** Lines of a pg_dump schema that psql runs itself (`\restrict` and the like): pg cannot. */
export function stripPsqlMeta(sql: string): string {
  return sql
    .split('\n')
    .filter((l) => !l.startsWith('\\'))
    .join('\n');
}

/** Time after which no new fault may start: leaves room for the quiet phase and the final UID comparison. */
export function faultCutoff(started: number, deadline: number): number {
  return deadline - Math.min(8 * 60_000, (deadline - started) * 0.3);
}

export type FaultLoopEnv = {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  stopping: () => boolean;
  started: number;
  deadline: number;
  /** First fault delay and spacing between the end of one fault and the start of the next. */
  firstAfterMs: number;
  everyMs: number;
};

/**
 * Runs `runOne(index)` on schedule until the cutoff, the deadline or a stop request, whichever comes first.
 * The wait for the next fault is bounded by the cutoff, so the loop ends even when the next fault would
 * fall after the end of the run.
 */
export async function faultLoop(env: FaultLoopEnv, runOne: (index: number) => Promise<void>): Promise<void> {
  const cutoff = faultCutoff(env.started, env.deadline);
  let k = 0;
  let next = env.started + env.firstAfterMs;
  while (!env.stopping() && env.now() < cutoff) {
    if (env.now() < next) {
      await env.sleep(Math.max(0, Math.min(1_000, next - env.now(), cutoff - env.now())));
      continue;
    }
    await runOne(k++);
    next = env.now() + env.everyMs;
  }
}
