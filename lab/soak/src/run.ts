// Soak test of the real IMAP engine (createMailEngine) against the soak stack (compose.yml in this folder).
//
//   pnpm lab:soak --minutes=20 [--accounts=10] [--seed=N] [--chaos-seconds=180] [--converge-seconds=300]
//                 [--max-persistent=8] [--sync-interval=60] [--op-ms=400] [--database-url=...] [--out=dir]
//
// Rounds of chaos (another client appending, flagging, moving and expunging on every mailbox, plus
// Toxiproxy cuts, latency and hangs on a few accounts) followed by a quiet phase in which every folder's
// UIDs and flags in Postgres must match Dovecot within --converge-seconds. Every minute: each account is
// idling, polling on time (poll-only) or in a documented backoff; no unhandled rejection; heap and
// sockets are sampled and must stay flat; incomplete INBOX syncs, "server answers disagree" warnings and
// account_error events are held to rates. Prints a summary and exits 1 on any violation.
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb, createLogger, encrypt } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { Actor, FaultDriver, resetMailbox } from './chaos.ts';
import {
  diffFolder,
  extendExcuse,
  type FolderDiff,
  isConverged,
  isExplainedError,
  judgeIdle,
  judgeRates,
  parseFlags,
  rng,
  type Sample,
  trend,
} from './checks.ts';
import { createHarness } from './harness.ts';
import { cacheState, directClient, heal, serverState, soak, socketCounts } from './lab.ts';

const flags = parseFlags(process.argv.slice(2));
const num = (name: string, fallback: number) => {
  const v = Number(flags.get(name) ?? fallback);
  if (!Number.isFinite(v) || v < 0) throw new Error(`--${name} must be a number`);
  return v;
};
const minutes = num('minutes', 20);
const nAccounts = Math.min(num('accounts', 10), soak.maxAccounts);
const seed = num('seed', Math.floor(Math.random() * 1e9));
const chaosMs = num('chaos-seconds', 180) * 1000;
const convergeBoundMs = num('converge-seconds', 300) * 1000;
const maxPersistent = num('max-persistent', 8);
const syncIntervalMs = num('sync-interval', 60) * 1000;
const opMs = num('op-ms', 400);
const dbUrl = flags.get('database-url') ?? process.env.PLIMAIL_SOAK_DATABASE_URL ?? soak.postgresUrl;
/** The soak's own key: it only encrypts the throwaway account passwords. */
const ENCRYPTION_KEY = '5'.repeat(64);
const outDir = flags.get('out') ?? join(tmpdir(), 'plimail-soak');

/** After a fault is healed: health check (90 s) + tick wall clock (55 s) + slack. */
const RECOVERY_GRACE_MS = 180_000;
/** A connected account must have synced within two intervals plus a tick's wall clock. */
const MAX_SYNC_AGE_MS = 2 * syncIntervalMs + 60_000;
/** Persistent + pool (4) + one fresh login for a poll tick + one spare. */
const MAX_ENGINE_SOCKETS_PER_ACCOUNT = 7;
const HEAP_WARMUP_MS = 3 * 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const random = rng(seed);
const started = Date.now();
const deadline = started + minutes * 60_000;
const elapsed = (t = Date.now()) => `${((t - started) / 60_000).toFixed(1)}m`;

type Violation = { at: string; kind: string; detail: string };
const violations: Violation[] = [];
const violate = (kind: string, detail: string) => {
  violations.push({ at: elapsed(), kind, detail });
  console.log(`  VIOLATION [${elapsed()}] ${kind}: ${detail}`);
};

const rejections: string[] = [];
process.on('unhandledRejection', (reason) => {
  rejections.push(reason instanceof Error ? (reason.stack ?? reason.message) : String(reason));
});
process.on('uncaughtException', (err) => {
  rejections.push(`uncaughtException: ${err.stack ?? err.message}`);
});

mkdirSync(outDir, { recursive: true });
const stamp = new Date(started).toISOString().replace(/[:.]/g, '-');
const logFile = createWriteStream(join(outDir, `soak-${stamp}.log`));
const logTally = new Map<string, number>();
const INCOMPLETE_MSG = 'sync: incomplete, no checkpoint recorded';
const DISAGREE_MSG = 'sync: server answers disagree with each other';
let incompleteInbox = 0;
let incompleteInboxUnexplained = 0;
let disagree = 0;
/** Set once the accounts exist: is the account inside an injected fault or its recovery grace? */
let excused: (accountId: string, at: number) => boolean = () => false;
const log = createLogger(
  { logLevel: 'info' },
  {
    write(s: string) {
      logFile.write(s);
      try {
        const o = JSON.parse(s) as { level?: string; msg?: string; folder?: string; accountId?: string };
        if (o.msg === INCOMPLETE_MSG && o.folder === 'INBOX') {
          incompleteInbox++;
          if (!excused(o.accountId ?? '', Date.now())) incompleteInboxUnexplained++;
        }
        if (o.msg === DISAGREE_MSG) disagree++;
        if (o.level === 'warn' || o.level === 'error' || o.level === 'fatal') {
          const key = `${o.level}: ${o.msg}`;
          logTally.set(key, (logTally.get(key) ?? 0) + 1);
        }
      } catch {
        // not JSON
      }
    },
  },
);
const silent = createLogger({ logLevel: 'silent' });

console.log(
  `soak: ${minutes} min, ${nAccounts} accounts (max ${maxPersistent} persistent), seed ${seed}, ` +
    `chaos ${chaosMs / 1000}s rounds, convergence bound ${convergeBoundMs / 1000}s`,
);

// ---- setup: database rows, mailboxes, proxies

const { db, pool } = createDb({ databaseUrl: dbUrl }, silent);
await pool.query(`DELETE FROM users WHERE username LIKE 'soak-run-%'`).catch(() => {});
const user = await pool.query(
  `INSERT INTO users (username, password_hash, preferences)
   VALUES ('soak-run-' || gen_random_uuid(), 'x', $1::jsonb) RETURNING id`,
  [JSON.stringify({ syncInterval: syncIntervalMs / 1000 })],
);
const accountIds: string[] = [];
for (let i = 0; i < nAccounts; i++) {
  const name = soak.user(i);
  const r = await pool.query(
    `INSERT INTO email_accounts
       (user_id, name, email_address, protocol, imap_host, imap_port, imap_tls, auth_user, auth_pass, created_at)
     VALUES ($1, $2, $3, 'imap', $4, $5, false, $6, $7, $8) RETURNING id`,
    [
      user.rows[0].id,
      name,
      `${name}@soak.test`,
      soak.host,
      soak.proxy(i).port,
      name,
      encrypt(soak.password, ENCRYPTION_KEY),
      new Date(started + i * 1000),
    ],
  );
  const id = r.rows[0].id as string;
  accountIds.push(id);
  await heal(soak.proxy(i).name);
}

const actorClients: ImapFlow[] = [];
const checkers: ImapFlow[] = [];
const actors: Actor[] = [];
for (let i = 0; i < nAccounts; i++) {
  const name = soak.user(i);
  const c = await directClient(name);
  await resetMailbox(c, name, { INBOX: 40, Archive: 15, Work: 10, Trash: 5 });
  actorClients.push(c);
  actors.push(new Actor(c, name, random));
  checkers.push(await directClient(name));
}
console.log(`setup done in ${elapsed()}`);

// ---- the engine

const harness = createHarness({
  db,
  log,
  encryptionKey: ENCRYPTION_KEY,
  maxPersistentPerHost: maxPersistent,
});
const faults = new FaultDriver(nAccounts, random);
const excusedUntil = accountIds.map(() => 0);
excused = (accountId, at) => isExplainedError(at, excusedUntil[accountIds.indexOf(accountId)] ?? 0);
await harness.start(accountIds);

// ---- convergence

type Divergence = { account: string; folder: string; diff: FolderDiff };
async function divergences(): Promise<Divergence[]> {
  const out: Divergence[] = [];
  for (let i = 0; i < nAccounts; i++) {
    const checker = checkers[i] as ImapFlow;
    if (!checker.usable) checkers[i] = await directClient(soak.user(i));
    const server = await serverState(checkers[i] as ImapFlow);
    const cache = await cacheState(db, accountIds[i] as string);
    // an account over the per-host budget runs poll-only, which syncs INBOX and nothing else (as the old backend)
    const pollOnly = i >= maxPersistent;
    for (const [folder, s] of server) {
      if (pollOnly && folder !== 'INBOX') continue;
      const diff = diffFolder(s, cache.get(folder) ?? { uids: [], seen: [], flagged: [] });
      if (!isConverged(diff)) out.push({ account: soak.user(i), folder, diff });
    }
    for (const folder of cache.keys())
      if (!server.has(folder) && !pollOnly)
        out.push({
          account: soak.user(i),
          folder,
          diff: diffFolder(
            { uids: [], seen: [], flagged: [] },
            cache.get(folder) ?? { uids: [], seen: [], flagged: [] },
          ),
        });
  }
  return out;
}

const describeDiv = (ds: Divergence[]) =>
  ds
    .slice(0, 8)
    .map(
      (d) =>
        `${d.account}/${d.folder}: missing ${d.diff.missing.length}, extra ${d.diff.extra.length}, flags ${d.diff.flagMismatch.length}`,
    )
    .join('; ') + (ds.length > 8 ? `; +${ds.length - 8} more` : '');

/** Waits until every folder matches; returns the time it took, or null past the bound. */
async function awaitConvergence(label: string): Promise<{ ms: number | null; last: Divergence[] }> {
  const from = Date.now();
  let last: Divergence[] = [];
  while (Date.now() - from <= convergeBoundMs) {
    try {
      last = await divergences();
      if (last.length === 0) return { ms: Date.now() - from, last };
    } catch (err) {
      log.warn({ err }, 'soak: convergence probe failed');
    }
    await sleep(5_000);
  }
  violate('convergence', `${label}: not converged after ${convergeBoundMs / 1000}s: ${describeDiv(last)}`);
  return { ms: null, last };
}

// ---- the minute check

const heap: Sample[] = [];
const rss: Sample[] = [];
const sockets: Sample[] = [];
const idleStates: Record<string, number> = {};
let rejectionsSeen = 0;
let errorsSeen = 0;

async function minuteCheck(): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < nAccounts; i++) {
    const id = accountIds[i] as string;
    let verdict = judgeIdle(harness.health(id), now, excusedUntil[i] as number, {
      maxSyncAgeMs: MAX_SYNC_AGE_MS,
    });
    // a tick in progress leaves IDLE for a moment: look again for up to 20 s before calling it
    for (let k = 0; k < 10 && !verdict.ok; k++) {
      await sleep(2_000);
      const h = harness.health(id);
      excusedUntil[i] = extendExcuse(excusedUntil[i] as number, h, Date.now(), RECOVERY_GRACE_MS);
      verdict = judgeIdle(h, Date.now(), excusedUntil[i] as number, { maxSyncAgeMs: MAX_SYNC_AGE_MS });
    }
    const h = harness.health(id);
    excusedUntil[i] = extendExcuse(excusedUntil[i] as number, h, Date.now(), RECOVERY_GRACE_MS);
    if (verdict.ok) idleStates[verdict.state] = (idleStates[verdict.state] ?? 0) + 1;
    else {
      idleStates.violation = (idleStates.violation ?? 0) + 1;
      violate('idle', `${soak.user(i)} (${h.mode}): ${verdict.reason}`);
    }
  }
  (globalThis as { gc?: () => void }).gc?.();
  const mem = process.memoryUsage();
  heap.push({ t: now, value: mem.heapUsed });
  rss.push({ t: now, value: mem.rss });
  const s = socketCounts(nAccounts);
  if (s) {
    sockets.push({ t: now, value: s.total });
    s.engine.forEach((n, i) => {
      if (n > MAX_ENGINE_SOCKETS_PER_ACCOUNT) violate('sockets', `${soak.user(i)} holds ${n} IMAP sockets`);
    });
  }
  if (rejections.length > rejectionsSeen) {
    for (const r of rejections.slice(rejectionsSeen))
      violate('unhandled', r.split('\n').slice(0, 3).join(' | '));
    rejectionsSeen = rejections.length;
  }
  reportAccountErrors();
  const states = accountIds.map((id) => {
    const h = harness.health(id);
    return h.mode === 'poll-only' ? 'P' : h.idling ? 'I' : h.connected ? 'c' : '-';
  });
  console.log(
    `[${elapsed()}] heap ${(mem.heapUsed / 2 ** 20).toFixed(1)} MB, rss ${(mem.rss / 2 ** 20).toFixed(0)} MB, ` +
      `sockets ${s?.total ?? '?'} (engine ${s?.engine.join(',') ?? '?'}), accounts ${states.join('')}, ` +
      `events ${Object.values(harness.stats.events).reduce((a, b) => a + b, 0)}`,
  );
}

/** An account_error with no injected fault (or its recovery grace) behind it is a violation. */
function reportAccountErrors(): void {
  for (const e of harness.errors.slice(errorsSeen)) {
    const i = accountIds.indexOf(e.accountId);
    if (!isExplainedError(e.at, excusedUntil[i] ?? 0))
      violate('account_error', `${soak.user(i)}: ${e.code}: ${e.error}`);
  }
  errorsSeen = harness.errors.length;
}

let checking = Promise.resolve();
const minuteTimer = setInterval(() => {
  checking = checking
    .then(minuteCheck)
    .catch((err) => violate('soak', `minute check crashed: ${String(err)}`));
}, 60_000);

// ---- rounds

const rounds: { round: number; ops: number; faults: string[]; convergedMs: number | null }[] = [];
const warm = await awaitConvergence('initial sync');
console.log(`initial sync converged: ${warm.ms === null ? 'NO' : `${(warm.ms / 1000).toFixed(0)}s`}`);

for (let round = 1; Date.now() + chaosMs < deadline || round === 1; round++) {
  const chaosEnd = Math.min(Date.now() + chaosMs, deadline);
  let ops = 0;
  let nextFault = Date.now() + 15_000 + random() * 30_000;
  const roundFaults: string[] = [];
  console.log(`[${elapsed()}] round ${round}: chaos for ${Math.round((chaosEnd - Date.now()) / 1000)}s`);
  while (Date.now() < chaosEnd) {
    const now = Date.now();
    for (const f of await faults.healDue(now)) excusedUntil[f.account] = now + RECOVERY_GRACE_MS;
    if (now >= nextFault) {
      for (const f of await faults.injectRandom(now)) {
        excusedUntil[f.account] = Number.POSITIVE_INFINITY;
        const what = `${f.kind}${f.kind === 'latency' ? ` ${f.latencyMs}ms` : ''} on ${soak.user(f.account)} for ${Math.round((f.end - f.start) / 1000)}s`;
        roundFaults.push(what);
        console.log(`[${elapsed()}]   fault: ${what}`);
      }
      nextFault = now + 45_000 + random() * 60_000;
    }
    await (actors[Math.floor(random() * nAccounts)] as Actor).step();
    ops++;
    await sleep(opMs);
  }
  const quietAt = Date.now();
  for (const f of await faults.healDue(quietAt, true)) excusedUntil[f.account] = quietAt + RECOVERY_GRACE_MS;
  console.log(`[${elapsed()}] round ${round}: ${ops} ops, quiet; waiting for convergence`);
  const c = await awaitConvergence(`round ${round}`);
  console.log(
    `[${elapsed()}] round ${round}: converged ${c.ms === null ? 'NO' : `in ${(c.ms / 1000).toFixed(0)}s`}`,
  );
  rounds.push({ round, ops, faults: roundFaults, convergedMs: c.ms });
}

// one last minute check on a quiet system, then shut down and look for leftovers
clearInterval(minuteTimer);
await checking;
await minuteCheck();
reportAccountErrors();
await harness.stop();
let leftover: number[] = [];
for (let k = 0; k < 10; k++) {
  await sleep(500);
  leftover = socketCounts(nAccounts)?.engine ?? [];
  if (leftover.every((n) => n === 0)) break;
}
if (leftover.some((n) => n > 0))
  violate('sockets', `IMAP sockets still open after shutdown: ${leftover.join(',')}`);
for (const c of [...actorClients, ...checkers]) await c.logout().catch(() => {});
await pool.end();

const mb = (n: number) => `${(n / 2 ** 20).toFixed(1)} MB`;
const heapTrend = trend(heap, { warmupMs: HEAP_WARMUP_MS, maxGrowth: 10 * 2 ** 20, maxRatio: 0.2 });
const sockTrend = trend(sockets, { warmupMs: HEAP_WARMUP_MS, maxGrowth: 10, maxRatio: 0.25 });
if (heapTrend && !heapTrend.ok)
  violate('heap', `heap grew ${mb(heapTrend.growth)} (${mb(heapTrend.baseline)} -> ${mb(heapTrend.last)})`);
if (sockTrend && !sockTrend.ok)
  violate('sockets', `open sockets grew by ${sockTrend.growth} (${sockTrend.baseline} -> ${sockTrend.last})`);
if (rejections.length > rejectionsSeen)
  for (const r of rejections.slice(rejectionsSeen))
    violate('unhandled', r.split('\n').slice(0, 3).join(' | '));

const durationMs = Date.now() - started;
for (const v of judgeRates({ incompleteInbox: incompleteInboxUnexplained, disagree }, durationMs))
  violate('rate', v);

const opsByKind = { append: 0, flag: 0, move: 0, expunge: 0 };
let opErrors = 0;
for (const a of actors) {
  for (const k of Object.keys(opsByKind) as (keyof typeof opsByKind)[]) opsByKind[k] += a.counts[k];
  opErrors += a.errors;
}
const faultsByKind: Record<string, number> = {};
for (const f of faults.history) faultsByKind[f.kind] = (faultsByKind[f.kind] ?? 0) + 1;

const summary = {
  seed,
  minutes: Number(((Date.now() - started) / 60_000).toFixed(1)),
  accounts: nAccounts,
  maxPersistent,
  initialConvergenceMs: warm.ms,
  rounds,
  ops: opsByKind,
  opErrors,
  faults: faultsByKind,
  idleChecks: idleStates,
  heap: heapTrend && {
    ...heapTrend,
    baselineMB: heapTrend.baseline / 2 ** 20,
    lastMB: heapTrend.last / 2 ** 20,
  },
  heapSamplesMB: heap.map((s) => Number((s.value / 2 ** 20).toFixed(1))),
  rssSamplesMB: rss.map((s) => Number((s.value / 2 ** 20).toFixed(0))),
  sockets: sockTrend,
  socketSamples: sockets.map((s) => s.value),
  engine: harness.stats,
  incompleteInbox,
  incompleteInboxUnexplained,
  disagree,
  accountErrors: harness.errors,
  warnings: Object.fromEntries([...logTally].sort((a, b) => b[1] - a[1])),
  unhandledRejections: rejections.length,
  violations,
};
writeFileSync(join(outDir, `soak-${stamp}.json`), `${JSON.stringify(summary, null, 2)}\n`);

console.log('\n==== soak summary ====');
console.log(`duration ${summary.minutes} min, seed ${seed}, ${nAccounts} accounts`);
console.log(`initial sync converged in ${warm.ms === null ? 'NEVER' : `${(warm.ms / 1000).toFixed(0)}s`}`);
for (const r of rounds)
  console.log(
    `round ${r.round}: ${r.ops} ops, faults [${r.faults.join('; ')}], converged ${r.convergedMs === null ? 'NEVER' : `in ${(r.convergedMs / 1000).toFixed(0)}s`}`,
  );
console.log(
  `ops ${JSON.stringify(opsByKind)}, op errors ${opErrors}, faults ${JSON.stringify(faultsByKind)}`,
);
console.log(`idle checks ${JSON.stringify(idleStates)}`);
if (heapTrend)
  console.log(
    `heap ${mb(heapTrend.baseline)} -> ${mb(heapTrend.last)} (${heapTrend.slopePerMin >= 0 ? '+' : ''}${mb(heapTrend.slopePerMin)}/min)`,
  );
if (sockTrend)
  console.log(`sockets ${sockTrend.baseline} -> ${sockTrend.last} (${sockTrend.slopePerMin.toFixed(2)}/min)`);
console.log(`engine events ${JSON.stringify(harness.stats.events)}`);
console.log(
  `incomplete INBOX syncs ${incompleteInbox} (${incompleteInboxUnexplained} outside a fault), disagree warnings ${disagree}, account errors ${harness.errors.length}`,
);
console.log(`warn/error logs ${JSON.stringify(summary.warnings)}`);
console.log(`unhandled rejections ${rejections.length}`);
console.log(violations.length === 0 ? 'PASS: no violation' : `FAIL: ${violations.length} violation(s)`);
for (const v of violations) console.log(`  [${v.at}] ${v.kind}: ${v.detail}`);
console.log(
  `details: ${join(outDir, `soak-${stamp}.json`)}, engine log: ${join(outDir, `soak-${stamp}.log`)}`,
);
logFile.end();
process.exit(violations.length === 0 ? 0 : 1);
