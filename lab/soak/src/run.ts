// Soak test of the real IMAP engine (createMailEngine) against the soak stack (compose.yml in this folder).
//
//   pnpm lab:soak --minutes=20 [--accounts=10] [--seed=N] [--chaos-seconds=180] [--converge-seconds=300]
//                 [--max-persistent=8] [--sync-interval=60] [--op-ms=400] [--database-url=...] [--out=dir]
//                 [--profile=scale] [--initial-converge-seconds=N] [--probe-ms=N]
//
// --profile=scale runs against compose.scale.yml: 50 accounts (10 poll-only), three 50 000-message INBOXes
// and five 10 000-message folders, a timeline of memory, sockets and Postgres, user-action latency and
// pg_stat_statements (see scale.ts and SCALE.md).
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
import { applyCoreMigrations, createDb, createLogger, encrypt } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { Actor, BIG_FOLDER, FaultDriver, resetMailbox } from './chaos.ts';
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
import { FillWatch } from './fill.ts';
import { createHarness } from './harness.ts';
import {
  cacheState,
  directClient,
  ensureProxy,
  heal,
  STACKS,
  serverState,
  soak,
  socketCounts,
  useStack,
} from './lab.ts';
import {
  createProbeRole,
  PROFILES,
  Prober,
  resetStatements,
  type StatementStat,
  Timeline,
  topStatements,
} from './scale.ts';

const flags = parseFlags(process.argv.slice(2));
const num = (name: string, fallback: number) => {
  const v = Number(flags.get(name) ?? fallback);
  if (!Number.isFinite(v) || v < 0) throw new Error(`--${name} must be a number`);
  return v;
};
const profileName = flags.get('profile') ?? 'default';
if (profileName !== 'default' && profileName !== 'scale')
  throw new Error('--profile must be default or scale');
const profile = PROFILES[profileName];
useStack(STACKS[profile.stack]);
const minutes = num('minutes', 20);
const nAccounts = Math.min(num('accounts', profile.accounts), soak.maxAccounts);
const seed = num('seed', Math.floor(Math.random() * 1e9));
const chaosMs = num('chaos-seconds', 180) * 1000;
const convergeBoundMs = num('converge-seconds', 300) * 1000;
const maxPersistent = num('max-persistent', profile.maxPersistent);
const initialBoundMs =
  num('initial-converge-seconds', profile.initialConvergeSeconds ?? convergeBoundMs / 1000) * 1000;
const probeMs = num('probe-ms', profile.probeMs);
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
/**
 * The host's budget: each persistent account's IDLE session and pool (4), the background slots (2) and the
 * staleness probe's fresh login (one at a time).
 */
const HOST_SOCKET_BUDGET = Math.min(nAccounts, maxPersistent) * 5 + 2 + 1;
/** The soak's own Postgres role (cache reads, probes, timeline), kept out of the engine's statistics. */
const PROBE_ROLE = 'soak_probe';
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
  `soak (${profileName}): ${minutes} min, ${nAccounts} accounts (max ${maxPersistent} persistent), seed ${seed}, ` +
    `chaos ${chaosMs / 1000}s rounds, convergence bound ${convergeBoundMs / 1000}s`,
);

// ---- setup: database rows, mailboxes, proxies

const { db, pool } = createDb({ databaseUrl: dbUrl }, silent);
// the tables the new backend adds to the production schema (pending_flag_pushes)
await applyCoreMigrations(db);
await createProbeRole(pool, PROBE_ROLE);
const probeUrl = new URL(dbUrl);
probeUrl.username = PROBE_ROLE;
probeUrl.password = PROBE_ROLE;
const engineRole = decodeURIComponent(new URL(dbUrl).username);
const probe = createDb({ databaseUrl: probeUrl.toString() }, silent);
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
  await ensureProxy(i);
  await heal(soak.proxy(i).name);
}

const actorClients: ImapFlow[] = [];
const checkers: ImapFlow[] = [];
const actors: Actor[] = [];
// ten mailboxes at a time: the big ones take minutes of APPEND
const SETUP_LANES = 10;
await Promise.all(
  Array.from({ length: SETUP_LANES }, async (_, lane) => {
    for (let i = lane; i < nAccounts; i += SETUP_LANES) {
      const name = soak.user(i);
      const c = await directClient(name);
      await resetMailbox(c, name, profile.layout(i), () => directClient(name));
      actorClients[i] = c;
      checkers[i] = await directClient(name);
    }
  }),
);
for (let i = 0; i < nAccounts; i++) actors.push(new Actor(actorClients[i] as ImapFlow, soak.user(i), random));
const statements = await resetStatements(pool);
console.log(`setup done in ${elapsed()}${statements ? ', pg_stat_statements on' : ''}`);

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
const timeline = new Timeline({
  everyMs: 10_000,
  enginePool: pool,
  probePool: probe.pool,
  engineRole,
  imapSockets: () => socketCounts(nAccounts)?.engine.reduce((a, b) => a + b, 0) ?? 0,
});
const engineStarted = Date.now();
timeline.start();
// new mail into each big INBOX while it fills (90 s in, then a minute apart), and every folder's first header
const fills = profile.stack === 'scale' ? new FillWatch(harness.engine, probe.pool, engineStarted) : null;
fills?.watch(accountIds);
let bigInboxes = 0;
for (let i = 0; i < nAccounts && fills; i++) {
  if ((profile.layout(i).INBOX ?? 0) < BIG_FOLDER) continue;
  const name = soak.user(i);
  fills.scheduleNewMail(
    engineStarted + 90_000 + bigInboxes++ * 60_000,
    accountIds[i] as string,
    name,
    () => directClient(name),
    30 * 60_000,
  );
}
await harness.start(accountIds);
const prober = new Prober(harness.engine, probe.pool, accountIds, profile.layout, random);
let probing = probeMs > 0;
/** Off while the soak waits for convergence: an action in flight would always leave one folder behind. */
let probePaused = false;
const probeLoop = (async () => {
  while (probing) {
    if (!probePaused) await prober.step();
    await sleep(probeMs);
  }
})();

// ---- convergence

type Divergence = { account: string; folder: string; diff: FolderDiff };
async function divergences(): Promise<Divergence[]> {
  const out: Divergence[] = [];
  for (let i = 0; i < nAccounts; i++) {
    const checker = checkers[i] as ImapFlow;
    if (!checker.usable) checkers[i] = await directClient(soak.user(i));
    const server = await serverState(checkers[i] as ImapFlow);
    const cache = await cacheState(probe.db, accountIds[i] as string);
    // every folder, poll-only accounts included: their STATUS cycle rides the poll tick and syncs what changed
    for (const [folder, s] of server) {
      const diff = diffFolder(s, cache.get(folder) ?? { uids: [], seen: [], flagged: [] });
      if (!isConverged(diff)) out.push({ account: soak.user(i), folder, diff });
    }
    for (const folder of cache.keys())
      if (!server.has(folder))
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

/** When each account first had every folder in step, in ms from the engine start (initial sync only). */
const firstSyncMs: (number | null)[] = Array.from({ length: nAccounts }, () => null);

/** Waits until every folder matches; returns the time it took, or null past the bound. */
async function awaitConvergence(
  label: string,
  boundMs = convergeBoundMs,
  onProbe?: (ds: Divergence[]) => void,
): Promise<{ ms: number | null; last: Divergence[] }> {
  const from = Date.now();
  let last: Divergence[] = [];
  let lastReport = from;
  while (Date.now() - from <= boundMs) {
    try {
      last = await divergences();
      onProbe?.(last);
      if (last.length === 0) return { ms: Date.now() - from, last };
      if (Date.now() - lastReport >= 60_000) {
        lastReport = Date.now();
        console.log(`[${elapsed()}]   ${label}: ${last.length} folder(s) behind: ${describeDiv(last)}`);
      }
    } catch (err) {
      log.warn({ err }, 'soak: convergence probe failed');
    }
    await sleep(5_000);
  }
  violate('convergence', `${label}: not converged after ${boundMs / 1000}s: ${describeDiv(last)}`);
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
  // every account at once: one by one, 50 accounts each looked at again for up to 20 s took minutes
  const verdicts = await Promise.all(
    accountIds.map(async (id, i) => {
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
      return { verdict, mode: h.mode };
    }),
  );
  verdicts.forEach(({ verdict, mode }, i) => {
    if (verdict.ok) idleStates[verdict.state] = (idleStates[verdict.state] ?? 0) + 1;
    else {
      idleStates.violation = (idleStates.violation ?? 0) + 1;
      violate('idle', `${soak.user(i)} (${mode}): ${verdict.reason}`);
    }
  });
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
    const engineTotal = s.engine.reduce((a, b) => a + b, 0);
    if (engineTotal > HOST_SOCKET_BUDGET)
      violate(
        'sockets',
        `the engine holds ${engineTotal} IMAP sockets to the host, budget ${HOST_SOCKET_BUDGET}`,
      );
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
const warm = await awaitConvergence('initial sync', initialBoundMs, (ds) => {
  const behind = new Set(ds.map((d) => d.account));
  for (let i = 0; i < nAccounts; i++)
    if (firstSyncMs[i] === null && !behind.has(soak.user(i))) firstSyncMs[i] = Date.now() - engineStarted;
  // the big fills are in: from here the user's actions would only hide the end of the initial sync
  if (ds.every((d) => d.diff.missing.length < BIG_FOLDER / 10)) probePaused = true;
});
console.log(`initial sync converged: ${warm.ms === null ? 'NO' : `${(warm.ms / 1000).toFixed(0)}s`}`);
const initialPeaks = timeline.peaks();
const initialEnd = Date.now();
prober.phase = 'chaos';
probePaused = false;

for (let round = 1; Date.now() + chaosMs < deadline || round === 1; round++) {
  // the first round runs in full even when the initial sync took the whole run
  const chaosEnd = round === 1 ? Date.now() + chaosMs : Math.min(Date.now() + chaosMs, deadline);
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
  probePaused = true;
  for (const f of await faults.healDue(quietAt, true)) excusedUntil[f.account] = quietAt + RECOVERY_GRACE_MS;
  console.log(`[${elapsed()}] round ${round}: ${ops} ops, quiet; waiting for convergence`);
  const c = await awaitConvergence(`round ${round}`);
  console.log(
    `[${elapsed()}] round ${round}: converged ${c.ms === null ? 'NO' : `in ${(c.ms / 1000).toFixed(0)}s`}`,
  );
  rounds.push({ round, ops, faults: roundFaults, convergedMs: c.ms });
  probePaused = false;
}

// one last minute check on a quiet system, then shut down and look for leftovers
clearInterval(minuteTimer);
probing = false;
await probeLoop;
await checking;
await minuteCheck();
reportAccountErrors();
timeline.stop();
const pgTop = statements ? await topStatements(pool, engineRole) : null;
await fills?.stop();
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
await probe.pool.end();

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
  profile: profileName,
  hostSocketBudget: HOST_SOCKET_BUDGET,
  firstSyncSeconds: firstSyncMs.map((ms) => (ms === null ? null : Math.round(ms / 1000))),
  peaksInitialSync: initialPeaks,
  peaksAfterInitialSync: timeline.peaks(initialEnd),
  timeline: timeline.samples.map((x) => ({
    ...x,
    t: Math.round((x.t - started) / 1000),
    heapMB: Math.round(x.heapMB),
    rssMB: Math.round(x.rssMB),
    eldP99: Math.round(x.eldP99),
    eldMax: Math.round(x.eldMax),
  })),
  actions: prober.summary(),
  newMailDuringFill: fills?.newMail ?? null,
  firstHeaderSeconds: fills
    ? Object.fromEntries(
        ['INBOX', 'Sent', 'Archive', 'Big'].map((f) => [f, fills.firstHeaderSeconds(accountIds, f)]),
      )
    : null,
  pgStatements: pgTop,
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
const secs = (ms: number | null) => (ms === null ? 'never' : `${Math.round(ms / 1000)}s`);
console.log(
  `first sync per account: ${firstSyncMs.map((ms, i) => `${soak.user(i)} ${secs(ms)}`).join(', ')}`,
);
const pk = (p: ReturnType<Timeline['peaks']>) =>
  `heap ${p.heapMB.toFixed(0)} MB, rss ${p.rssMB.toFixed(0)} MB, IMAP sockets ${p.imapSockets} (budget ${HOST_SOCKET_BUDGET}), ` +
  `pg pool ${p.poolTotal} (waiting max ${p.poolWaiting}, ${p.samplesWithWaiters}/${p.samples} samples with waiters), ` +
  `pg backends ${p.pgBackends}, event-loop delay p99 ${p.eldP99.toFixed(0)} ms max ${p.eldMax.toFixed(0)} ms`;
console.log(`peaks during the initial sync: ${pk(initialPeaks)}`);
console.log(`peaks afterwards: ${pk(timeline.peaks(initialEnd))}`);
for (const s of summary.newMailDuringFill ?? [])
  console.log(
    `new mail during the ${s.account} INBOX fill: in Postgres after ${secs(s.visibleMs)}, new_messages after ${secs(s.announcedMs)}, ` +
      `refresh returned after ${secs(s.refreshMs)}${s.refreshError ? ` (${s.refreshError})` : ''}`,
  );
if (summary.firstHeaderSeconds)
  for (const [f, xs] of Object.entries(summary.firstHeaderSeconds))
    console.log(
      `first header in ${f}: ${xs.flatMap((x, i) => (x === null && f === 'Big' ? [] : [`${soak.user(i)} ${x === null ? 'never' : `${x}s`}`])).join(', ')}`,
    );
for (const [k, v] of Object.entries(summary.actions))
  console.log(
    `action ${k}: n ${v.n}, p50 ${v.p50.toFixed(0)} ms, p95 ${v.p95.toFixed(0)} ms, p99 ${v.p99.toFixed(0)} ms, max ${v.max.toFixed(0)} ms, errors ${v.errors}`,
  );
if (pgTop) {
  console.log(
    `postgres: ${pgTop.calls} statements, ${(pgTop.totalMs / 1000).toFixed(1)} s in all; top by total time:`,
  );
  const line = (q: StatementStat) =>
    `  ${q.totalMs} ms total, ${q.calls} calls, mean ${q.meanMs} ms, max ${q.maxMs} ms: ${q.query}`;
  for (const q of pgTop.byTotal.slice(0, 8)) console.log(line(q));
  console.log('top by slowest call:');
  for (const q of pgTop.byMax.slice(0, 5)) console.log(line(q));
}
console.log(violations.length === 0 ? 'PASS: no violation' : `FAIL: ${violations.length} violation(s)`);
for (const v of violations) console.log(`  [${v.at}] ${v.kind}: ${v.detail}`);
console.log(
  `details: ${join(outDir, `soak-${stamp}.json`)}, engine log: ${join(outDir, `soak-${stamp}.log`)}`,
);
logFile.end();
process.exit(violations.length === 0 ? 0 : 1);
