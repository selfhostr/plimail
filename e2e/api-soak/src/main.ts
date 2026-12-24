// API soak: the new backend (apps/api with the real IMAP engine) for a long run against the soak lab,
// with two users, their WebSockets open, mail arriving all the time, reads and actions through the API
// and Toxiproxy faults. A preview of the G3 gate: memory stable, IDLE running, same UIDs. See README.md.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpClient, type HttpResponse } from '@plimail/e2e-contract/http';
import pg from 'pg';
import {
  diffAccount,
  diffSize,
  type FolderDiff,
  type FolderState,
  faultLoop,
  type HealthAccount,
  type HealthTally,
  parseFlags,
  percentile,
  persistentDiff,
  rng,
  slope,
  stripPsqlMeta,
  tallyHealth,
} from './checks.ts';
import {
  type ImapTarget,
  type OtherOp,
  otherClientOp,
  serverState,
  soakMessage,
  withClient,
} from './mail.ts';
import { freePorts, Inspector, type LoopDelay, rssBytes, socketsByRemotePort } from './probe.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const flags = parseFlags(process.argv.slice(2));
const str = (name: string, fallback: string) => flags.get(name) ?? fallback;
const num = (name: string, fallback: number) => {
  const v = Number(flags.get(name) ?? fallback);
  if (!Number.isFinite(v) || v < 0) throw new Error(`--${name} must be a non-negative number`);
  return v;
};

const opt = {
  minutes: num('minutes', 90),
  accounts: Math.min(num('accounts', 10), 10),
  users: Math.max(1, num('users', 2)),
  seed: num('seed', Math.floor(Math.random() * 1e9)),
  seedMessages: num('seed-messages', 100),
  apiEntry: resolve(str('api-entry', join(repo, 'apps/api/src/main.ts'))),
  // 0: a free port picked at start, so soaks running side by side do not collide
  apiPort: num('api-port', 0),
  inspectPort: num('inspect-port', 0),
  pgAdminUrl: str('pg-admin-url', 'postgres://plimail:plimail@127.0.0.1:5433/plimail'),
  schema: resolve(str('schema', join(repo, 'packages/core/test/schema.sql'))),
  keepDb: flags.has('keep-db'),
  imapHost: str('imap-host', '127.0.0.1'),
  imapPort: num('imap-port', 1153),
  toxiproxy: str('toxiproxy', 'http://127.0.0.1:8484'),
  proxyBase: num('proxy-base-port', 11601),
  smtpPort: num('smtp-port', 1025),
  injectMs: num('inject-ms', 6000),
  actionMs: num('action-ms', 12000),
  sampleMs: num('sample-seconds', 60) * 1000,
  uidCheckMs: num('uid-check-minutes', 10) * 60_000,
  faultEveryMs: num('fault-every-minutes', 15) * 60_000,
  faults: !flags.has('no-faults'),
  warmupMs: num('warmup-minutes', 10) * 60_000,
  maxHeapSlope: num('max-heap-mb-per-hour', 10),
  // Search load, SMTP to the lab Mailpit, a SIGTERM and a restart under load (all off by default).
  searchMs: num('search-ms', 0),
  smtp: flags.has('smtp'),
  mailpit: str('mailpit', 'http://127.0.0.1:8025'),
  restartAtMs: num('restart-at-minutes', 0) * 60_000,
  heldSends: num('held-sends', 4),
  // Bulk flag and move rounds through the API, with the change feed's write cost measured (off by default).
  bulkEveryMs: num('bulk-every-minutes', 0) * 60_000,
  bulkSettleMs: num('bulk-settle-seconds', 15) * 1000,
  out: resolve(
    str('out', join(tmpdir(), 'plimail-api-soak', new Date().toISOString().replace(/[:.]/g, '-'))),
  ),
};

{
  const [apiFree, inspectFree] = await freePorts(2);
  if (opt.apiPort === 0) opt.apiPort = apiFree as number;
  if (opt.inspectPort === 0) opt.inspectPort = inspectFree as number;
}

const random = rng(opt.seed);
const pick = (n: number) => Math.floor(random() * n);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const runId = Date.now().toString(36);
const started = Date.now();
const deadline = started + opt.minutes * 60_000;
const target: ImapTarget = { host: opt.imapHost, port: opt.imapPort, password: 'test' };
const user = (i: number) => `soak${String(i + 1).padStart(2, '0')}`;
const proxyPort = (i: number) => opt.proxyBase + i;
const mins = (t = Date.now()) => ((t - started) / 60_000).toFixed(1);

mkdirSync(opt.out, { recursive: true });
const samplesOut = createWriteStream(join(opt.out, 'samples.jsonl'));
const eventsOut = createWriteStream(join(opt.out, 'events.jsonl'));
function note(kind: string, data: Record<string, unknown> = {}): void {
  const line = { t: new Date().toISOString(), min: Number(mins()), event: kind, ...data };
  eventsOut.write(`${JSON.stringify(line)}\n`);
  console.log(`[${mins()} min] ${kind} ${JSON.stringify(data)}`);
}

// ---------- the throwaway database ----------
const dbName = `api_soak_${runId}`;
const adminPool = new pg.Pool({ connectionString: opt.pgAdminUrl, max: 1 });
const dbUrl = (() => {
  const u = new URL(opt.pgAdminUrl);
  u.pathname = `/${dbName}`;
  return u.toString();
})();
let readPool: pg.Pool | null = null;

async function createDatabase(): Promise<void> {
  await adminPool.query(`CREATE DATABASE ${dbName}`);
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  try {
    await c.query(stripPsqlMeta(readFileSync(opt.schema, 'utf8')));
  } finally {
    await c.end();
  }
  readPool = new pg.Pool({ connectionString: dbUrl, max: 2, options: '-c default_transaction_read_only=on' });
}

// ---------- the API process ----------
const healthToken = randomBytes(24).toString('hex');
// Kept for a restart: same sessions, same encrypted account passwords.
const sessionSecret = randomBytes(32).toString('hex');
const encryptionKey = randomBytes(32).toString('hex');
let apiStarts = 0;
let restarting = false;
let lastExit: { code: number | null; signal: string | null; at: number } | null = null;
const baseUrl = `http://127.0.0.1:${opt.apiPort}`;
let api: ChildProcess | null = null;
const apiLog = { error: 0, warn: 0, fatal: 0, byMsg: new Map<string, number>() };

/** pino levels, written as numbers or as labels depending on the logger's formatter. */
const LEVELS: Record<string, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };

/** The first account's (specs/api/auth.md#authregister). */
const SETUP_CODE = 'soak-setup-code';

function startApi(): ChildProcess {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: dbUrl,
    SESSION_SECRET: sessionSecret,
    ENCRYPTION_KEY: encryptionKey,
    PORT: String(opt.apiPort),
    APP_URL: baseUrl,
    TRUST_PROXY_HOPS: '0',
    SETUP_CODE,
    HEALTH_TOKEN: healthToken,
    ALLOW_PRIVATE_IMAP_HOSTS: 'true',
    // The shadow safeguards, except IMAP_READ_ONLY: the soak writes to the lab mailboxes on purpose.
    SMTP_DISABLED: '1',
    CALDAV_READ_ONLY: '1',
    CARDDAV_READ_ONLY: '1',
    PUSH_DISABLED: '1',
    OAUTH_REFRESH_DISABLED: '1',
    SIEVE_READ_ONLY: '1',
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
  };
  delete env.IMAP_READ_ONLY;
  if (opt.smtp) delete env.SMTP_DISABLED;
  delete env.VAPID_PUBLIC_KEY;
  delete env.VAPID_PRIVATE_KEY;
  const child = spawn(process.execPath, [`--inspect=127.0.0.1:${opt.inspectPort}`, opt.apiEntry], {
    env,
    cwd: dirname(opt.apiEntry),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logFile = createWriteStream(join(opt.out, 'api.log'), { flags: apiStarts++ ? 'a' : 'w' });
  let rest = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    logFile.write(chunk);
    rest += chunk.toString('utf8');
    const lines = rest.split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      try {
        const j = JSON.parse(line) as { level?: number | string; msg?: string; ms?: number };
        if (j.msg?.startsWith('search indexes')) {
          indexBuilding = false;
          note('search-indexes', { msg: j.msg, ms: j.ms, level: j.level });
        }
        const level = typeof j.level === 'string' ? (LEVELS[j.level] ?? 0) : (j.level ?? 0);
        if (level < 40) continue;
        if (level >= 60) apiLog.fatal++;
        else if (level >= 50) apiLog.error++;
        else apiLog.warn++;
        const key = `${level >= 50 ? 'error' : 'warn'}: ${j.msg ?? '?'}`;
        apiLog.byMsg.set(key, (apiLog.byMsg.get(key) ?? 0) + 1);
      } catch {
        // not JSON
      }
    }
  });
  child.stderr?.on('data', (chunk: Buffer) => logFile.write(chunk));
  child.on('exit', (code, signal) => {
    lastExit = { code, signal, at: Date.now() };
    if (!stopping && !restarting) note('api-exit', { code, signal });
    apiExited = true;
  });
  return child;
}
let apiExited = false;

async function waitForApi(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (apiExited) throw new Error('the API exited at boot, see api.log');
    try {
      if ((await fetch(`${baseUrl}/api/health`)).ok) return;
    } catch {
      // not yet
    }
    await sleep(500);
  }
  throw new Error('the API did not answer /api/health in 60 s');
}

// ---------- users, accounts, WebSockets ----------
type Account = { index: number; user: string; id: string; owner: number };
type Session = {
  index: number;
  http: HttpClient;
  accounts: Account[];
  ws: WebSocket | null;
  wsOpens: number;
  wsCloses: string[];
  frames: Map<string, number>;
};
const sessions: Session[] = [];
const accounts: Account[] = [];

function must(step: string, r: HttpResponse): HttpResponse {
  if (r.status !== 200) throw new Error(`${step}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r;
}

async function setUp(): Promise<void> {
  const password = `soak-${runId}-pw`;
  const admin = new HttpClient(baseUrl);
  must(
    'register admin',
    await admin.post('/api/auth/register', { username: 'soakadmin', password, setupCode: SETUP_CODE }),
  );
  must('confirm', await admin.post('/api/admin/backup/confirm', { password }));
  must(
    'admin settings',
    await admin.patch('/api/admin/settings', {
      allow_private_hosts: true,
      allow_insecure_tls: true,
      allow_nonstandard_ports: true,
      registration_open: true,
      auth_max_attempts: 100,
      auth_window_minutes: 1,
    }),
  );
  for (let u = 0; u < opt.users; u++) {
    const http = u === 0 ? admin : new HttpClient(baseUrl);
    if (u > 0)
      must(
        `register user ${u}`,
        await http.post('/api/auth/register', { username: `soakuser${u}`, password }),
      );
    sessions.push({ index: u, http, accounts: [], ws: null, wsOpens: 0, wsCloses: [], frames: new Map() });
  }
  for (let i = 0; i < opt.accounts; i++) {
    const s = sessions[i % sessions.length] as Session;
    const created = must(
      `account ${user(i)}`,
      await s.http.post('/api/accounts', {
        name: user(i),
        sender_name: `Soak ${i + 1}`,
        email_address: `${user(i)}@soak.lab`,
        imap_host: opt.imapHost,
        imap_port: opt.faults ? proxyPort(i) : opt.imapPort,
        smtp_host: opt.imapHost,
        smtp_port: opt.smtpPort,
        smtp_tls: 'none',
        auth_user: user(i),
        auth_pass: target.password,
      }),
    );
    const a: Account = {
      index: i,
      user: user(i),
      id: String((created.body as { id: unknown }).id),
      owner: s.index,
    };
    accounts.push(a);
    s.accounts.push(a);
  }
  for (const s of sessions) openWs(s);
}

function openWs(s: Session): void {
  if (stopping) return;
  const Ctor = WebSocket as unknown as new (
    url: string,
    init: { headers: Record<string, string> },
  ) => WebSocket;
  const cookie = s.http.jar.header();
  const socket = new Ctor(`${baseUrl.replace(/^http/, 'ws')}/ws`, {
    headers: { ...(cookie ? { cookie } : {}), origin: baseUrl },
  });
  s.ws = socket;
  socket.addEventListener('open', () => {
    s.wsOpens++;
    if (s.wsOpens > 1) note('ws-reopened', { user: s.index });
  });
  socket.addEventListener('message', (event) => {
    let type = '?';
    try {
      type = String((JSON.parse(String(event.data)) as { type?: unknown }).type ?? '?');
    } catch {
      // not JSON
    }
    s.frames.set(type, (s.frames.get(type) ?? 0) + 1);
  });
  socket.addEventListener('close', (event) => {
    if (stopping) return;
    s.wsCloses.push(`${event.code} ${event.reason}`);
    note('ws-closed', { user: s.index, code: event.code, reason: event.reason });
    setTimeout(() => openWs(s), 5_000);
  });
  socket.addEventListener('error', () => {});
}

// ---------- per-account lock: one extra IMAP session per account at most ----------
const locks = new Map<string, Promise<unknown>>();
function locked<T>(u: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(u) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(
    u,
    next.catch(() => {}),
  );
  return next;
}

// ---------- corpus ----------
let msgCounter = 0;
async function seedCorpus(): Promise<void> {
  for (let i = 0; i < opt.accounts; i++) {
    await withClient(target, user(i), async (c) => {
      for (let k = 0; k < opt.seedMessages; k++) {
        const n = ++msgCounter;
        const date = new Date(Date.now() - (opt.seedMessages - k) * 3_600_000);
        const archive = k % 5 === 4;
        await c.append(
          archive ? 'Archive' : 'INBOX',
          soakMessage({ runId, n, to: `${user(i)}@soak.lab`, kind: pick(100), date }),
          archive || k % 3 === 0 ? ['\\Seen'] : [],
          date,
        );
      }
    });
  }
}

// ---------- the other device: new mail and changes all the time ----------
const otherOps = { done: new Map<string, number>(), failed: 0 };
async function injector(): Promise<void> {
  while (Date.now() < deadline && !stopping) {
    const i = pick(opt.accounts);
    const r = random() * 100;
    const op: OtherOp =
      r < 65
        ? 'append'
        : r < 75
          ? 'append-archive'
          : r < 83
            ? 'seen'
            : r < 89
              ? 'flag'
              : r < 95
                ? 'move'
                : 'expunge';
    const raw = soakMessage({ runId, n: ++msgCounter, to: `${user(i)}@soak.lab`, kind: pick(100) });
    try {
      const did = await locked(user(i), () =>
        withClient(target, user(i), (c) => otherClientOp(c, op, raw, pick)),
      );
      if (did) otherOps.done.set(did, (otherOps.done.get(did) ?? 0) + 1);
    } catch (err) {
      otherOps.failed++;
      note('inject-failed', { account: user(i), op, err: String(err) });
    }
    await sleep(opt.injectMs * (0.5 + random()));
  }
}

// ---------- the users: reads and actions through the API ----------
const calls = new Map<string, { n: number; statuses: Map<number, number>; ms: number[] }>();
async function call(s: Session, id: string, fn: () => Promise<HttpResponse>): Promise<HttpResponse | null> {
  const t0 = Date.now();
  let r: HttpResponse | null = null;
  let status = 0;
  try {
    r = await fn();
    status = r.status;
  } catch (err) {
    note('api-call-threw', { user: s.index, id, err: String(err) });
  }
  const c = calls.get(id) ?? { n: 0, statuses: new Map<number, number>(), ms: [] as number[] };
  calls.set(id, c);
  c.n++;
  c.statuses.set(status, (c.statuses.get(status) ?? 0) + 1);
  c.ms.push(Date.now() - t0);
  if (restarting && (status >= 500 || status === 0)) restartWindowErrors++;
  else if (status >= 500 || status === 0) note('api-error', { user: s.index, id, status, body: r?.body });
  return r;
}

let restartWindowErrors = 0;

// ---------- search load (2-letter words, stop words, negations, operators) ----------
const SEARCHES: [cls: string, q: string][] = [
  ['two-letter', 'of'],
  ['two-letter', 'ça'],
  ['two-letter', 'du'],
  ['two-letter', 'to'],
  ['stop-word', 'the'],
  ['stop-word', 'and'],
  ['stop-word', 'a'],
  ['stop-word', 'of the'],
  ['negation', '-soak'],
  ['negation', 'soak -marche'],
  ['negation', 'message -html -résumé'],
  ['negation', '-the -of'],
  ['word', 'grüsse'],
  ['word', 'resume'],
  ['phrase', '"ça marche"'],
  ['operator', 'from:sender3'],
  ['operator', 'subject:invitation'],
  ['operator', 'has:attachment soak'],
  ['operator', 'is:unread -from:sender1'],
];
let indexBuilding = false;
const searchLog = createWriteStream(join(opt.out, 'searches.jsonl'));
const searchStats = new Map<string, { ms: number[]; statuses: Map<number, number>; building: number[] }>();
async function searchOnce(s: Session, cls: string, q: string, tag = ''): Promise<void> {
  const building = indexBuilding;
  const t0 = Date.now();
  const r = await call(s, `search.${cls}${tag}`, () =>
    s.http.get('/api/search', { query: { q, limit: 50 } }),
  );
  const ms = Date.now() - t0;
  const status = r?.status ?? 0;
  const n = (r?.body as { messages?: unknown[] } | undefined)?.messages?.length ?? null;
  searchLog.write(
    `${JSON.stringify({ t: t0, min: Number(mins(t0)), cls, q, status, ms, n, building, restarting })}\n`,
  );
  const st = searchStats.get(cls) ?? { ms: [], statuses: new Map<number, number>(), building: [] };
  searchStats.set(cls, st);
  st.statuses.set(status, (st.statuses.get(status) ?? 0) + 1);
  if (status === 200) (building ? st.building : st.ms).push(ms);
}
async function searcher(s: Session): Promise<void> {
  if (!opt.searchMs) return;
  while (Date.now() < deadline && !stopping) {
    const [cls, q] = SEARCHES[pick(SEARCHES.length)] as [string, string];
    if (!restarting) await searchOnce(s, cls, q);
    await sleep(opt.searchMs * (0.5 + random()));
  }
}

// ---------- SIGTERM under load, then a restart ----------
type RestartResult = {
  min: number;
  held: { subject: string; status: number | null; pending: boolean }[];
  exitCode: number | null;
  exitSignal: string | null;
  exitMs: number | null;
  killed: boolean;
  messagesInDb: number | null;
  droppedIndexes: string[];
  bootMs: number | null;
  healthyMs: number | null;
  heldDelivered: number;
  heldMissing: string[];
  sentCopies: number | null;
  sessionKept: boolean;
};
let restartResult: RestartResult | null = null;
async function restartDriver(): Promise<void> {
  if (!opt.restartAtMs) return;
  while (Date.now() < started + opt.restartAtMs && !stopping) await sleep(1_000);
  if (stopping || Date.now() >= deadline) return;
  const res: RestartResult = {
    min: Number(mins()),
    held: [],
    exitCode: null,
    exitSignal: null,
    exitMs: null,
    killed: false,
    messagesInDb: null,
    droppedIndexes: [],
    bootMs: null,
    healthyMs: null,
    heldDelivered: 0,
    heldMissing: [],
    sentCopies: null,
    sessionKept: false,
  };
  restartResult = res;
  for (let k = 0; k < opt.heldSends; k++) {
    const s = sessions[k % sessions.length] as Session;
    const a = s.accounts[k % s.accounts.length] as Account;
    const subject = `held ${runId} ${k}`;
    const r = await call(s, 'mailSend.send(held)', () =>
      s.http.post('/api/mail/send', {
        accountId: a.id,
        to: ['held-sink@soak.lab'],
        subject,
        body: `Held send ${k} made just before the SIGTERM.`,
        undoSeconds: 30,
      }),
    );
    res.held.push({
      subject,
      status: r?.status ?? null,
      pending: (r?.body as { pending?: unknown })?.pending === true,
    });
  }
  note('restart-sigterm', { held: res.held });
  restarting = true;
  // An attached inspector makes node wait at exit ("Waiting for the debugger to disconnect"): close it first.
  inspector?.close();
  inspector = null;
  await sleep(200);
  const t0 = Date.now();
  api?.kill('SIGTERM');
  for (let i = 0; i < 400 && !apiExited; i++) await sleep(100);
  if (!apiExited) {
    res.killed = true;
    api?.kill('SIGKILL');
    for (let i = 0; i < 50 && !apiExited; i++) await sleep(100);
  }
  const exit = lastExit as { code: number | null; signal: string | null; at: number } | null;
  res.exitCode = exit?.code ?? null;
  res.exitSignal = exit?.signal ?? null;
  res.exitMs = exit ? exit.at - t0 : null;
  // Drop the search indexes: the restart builds them again over every synced message, under search load.
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  try {
    res.messagesInDb =
      (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM messages')).rows[0]?.n ?? null;
    // the boot builds these (SEARCH_INDEXES); idx_messages_search_vector comes from the schema and stays
    const ix = await c.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'messages' AND indexname LIKE 'idx_messages_search%' AND indexname <> 'idx_messages_search_vector'",
    );
    for (const r of ix.rows) {
      await c.query(`DROP INDEX IF EXISTS ${r.indexname}`);
      res.droppedIndexes.push(r.indexname);
    }
  } finally {
    await c.end();
  }
  note('restart-stopped', {
    exitCode: res.exitCode,
    exitSignal: res.exitSignal,
    exitMs: res.exitMs,
    killed: res.killed,
    dropped: res.droppedIndexes,
  });
  apiExited = false;
  indexBuilding = true;
  const tBoot = Date.now();
  api = startApi();
  const ins = new Inspector();
  await ins.connect(opt.inspectPort);
  await ins.startLoopDelay();
  inspector = ins;
  await waitForApi();
  res.bootMs = Date.now() - tBoot;
  restarting = false;
  // A burst of searches straight away, while the indexes are being built.
  await Promise.all(
    sessions.map(async (s) => {
      for (const [cls, q] of SEARCHES.slice(0, 12)) await searchOnce(s, cls, q, '@boot');
    }),
  );
  const who = await sessions[0]?.http.get('/api/auth/me');
  res.sessionKept = who?.status === 200;
  res.healthyMs = await waitHealthy(
    accounts.map((a) => a.id),
    5 * 60_000,
  );
  // Held sends: each one in the Mailpit sink, and its Sent copy.
  for (let i = 0; i < 30; i++) {
    res.heldMissing = [];
    res.heldDelivered = 0;
    for (const h of res.held) {
      const q = encodeURIComponent(`subject:"${h.subject}"`);
      const j = (await fetch(`${opt.mailpit}/api/v1/search?query=${q}`).then((r) => r.json())) as {
        messages_count?: number;
      };
      if ((j.messages_count ?? 0) > 0) res.heldDelivered++;
      else res.heldMissing.push(h.subject);
    }
    if (res.heldMissing.length === 0) break;
    await sleep(2_000);
  }
  res.sentCopies = await (readPool as pg.Pool)
    .query<{ n: number }>('SELECT count(*)::int AS n FROM messages WHERE subject LIKE $1', [
      `held ${runId} %`,
    ])
    .then((r) => r.rows[0]?.n ?? null)
    .catch(() => null);
  note('restart-done', { ...res, held: undefined });
}

type ListedMessage = { id: string | number; is_read?: boolean; is_starred?: boolean };
async function actor(s: Session): Promise<void> {
  while (Date.now() < deadline && !stopping) {
    await sleep(opt.actionMs * (0.5 + random()));
    if (stopping || s.accounts.length === 0) break;
    const a = s.accounts[pick(s.accounts.length)] as Account;
    if (random() < 0.3) await call(s, 'mail.unreadCounts', () => s.http.get('/api/mail/unread-counts'));
    if (random() < 0.1) await call(s, 'accounts.folders', () => s.http.get(`/api/accounts/${a.id}/folders`));
    const folder = random() < 0.8 ? 'INBOX' : 'Archive';
    const list = await call(s, 'mail.listMessages', () =>
      s.http.get('/api/mail/messages', { query: { accountId: a.id, folder, limit: 50 } }),
    );
    const msgs = ((list?.body as { messages?: ListedMessage[] } | undefined)?.messages ??
      []) as ListedMessage[];
    if (msgs.length === 0) continue;
    const m = msgs[pick(msgs.length)] as ListedMessage;
    const id = String(m.id);
    await call(s, 'mail.getMessage', () => s.http.get(`/api/mail/messages/${id}`));
    if (random() < 0.5) await call(s, 'mail.getBody', () => s.http.get(`/api/mail/messages/${id}/body`));
    const r = random() * 100;
    if (r < 30) {
      await call(s, 'mail.setRead', () =>
        s.http.patch(`/api/mail/messages/${id}/read`, { read: !m.is_read }),
      );
    } else if (r < 50) {
      await call(s, 'mail.setStar', () =>
        s.http.patch(`/api/mail/messages/${id}/star`, { starred: !m.is_starred }),
      );
    } else if (r < 58 && folder === 'INBOX') {
      await call(s, 'mail.bulkMove', () =>
        s.http.post('/api/mail/messages/bulk-move', { ids: [id], folder: 'Archive' }),
      );
    } else if (r < 62) {
      await call(s, 'mail.deleteMessage', () => s.http.request('DELETE', `/api/mail/messages/${id}`));
    }
  }
}

// ---------- bulk rounds and the change feed's write cost ----------
type FeedStats = {
  rows: number;
  live: number;
  dead: number;
  bytes: number;
  vacuums: number;
  lastVacuum: string | null;
};
async function feedStats(): Promise<FeedStats | null> {
  if (!readPool) return null;
  try {
    const r = await readPool.query<FeedStats>(
      `SELECT (SELECT count(*) FROM sync_changes)::int AS rows, n_live_tup::int AS live, n_dead_tup::int AS dead,
              pg_total_relation_size('sync_changes')::bigint::float8 AS bytes,
              (vacuum_count + autovacuum_count)::int AS vacuums,
              greatest(last_vacuum, last_autovacuum)::text AS "lastVacuum"
       FROM pg_stat_user_tables WHERE relname = 'sync_changes'`,
    );
    return r.rows[0] ?? null;
  } catch {
    return null;
  }
}

type Tuples = { ins: number; upd: number; del: number };
type WriteCounters = { messages: Tuples; folders: Tuples; feedSeq: number; wal: string };
async function writeCounters(): Promise<WriteCounters | null> {
  if (!readPool) return null;
  try {
    const r = await readPool.query<{ relname: string; ins: number; upd: number; del: number }>(
      `SELECT relname, n_tup_ins::int AS ins, n_tup_upd::int AS upd, n_tup_del::int AS del
       FROM pg_stat_user_tables WHERE relname IN ('messages', 'folders')`,
    );
    // Every feed write (a new row or an upsert of one) takes a number of the sequence: an exact count, with
    // no stats flush delay.
    const q = await readPool.query<{ seq: string; wal: string }>(
      `SELECT last_value::text AS seq, pg_current_wal_lsn()::text AS wal FROM plimail_sync_seq`,
    );
    const row = (n: string): Tuples => {
      const x = r.rows.find((y) => y.relname === n);
      return { ins: x?.ins ?? 0, upd: x?.upd ?? 0, del: x?.del ?? 0 };
    };
    return {
      messages: row('messages'),
      folders: row('folders'),
      feedSeq: Number(q.rows[0]?.seq ?? 0),
      wal: q.rows[0]?.wal ?? '0/0',
    };
  } catch {
    return null;
  }
}
const lsn = (v: string) => {
  const [hi, lo] = v.split('/');
  return Number.parseInt(hi ?? '0', 16) * 2 ** 32 + Number.parseInt(lo ?? '0', 16);
};

type BulkStep = {
  min: number;
  step: string;
  ids: number;
  status: number;
  ms: number;
  /** Tuple counters of pg_stat_user_tables over the step and its settle window (flushed by then). */
  messages: Tuples;
  folders: Tuples;
  /** Feed rows written (inserted or upserted), from the feed's sequence. */
  feedWrites: number;
  /** Cluster-wide WAL written over the step and its settle window (other databases included). */
  walBytes: number;
};
const bulkSteps: BulkStep[] = [];
async function bulkStep(
  s: Session,
  step: string,
  path: string,
  body: { ids: string[]; [k: string]: unknown },
) {
  const before = await writeCounters();
  const t0 = Date.now();
  const r = await call(s, `bulk.${step}`, () => s.http.post(path, body));
  const ms = Date.now() - t0;
  // The engine's follow-up (the moved rows synced in their new folder) and the stats flush of the pool.
  await sleep(opt.bulkSettleMs);
  const after = await writeCounters();
  if (!before || !after) return r;
  const d = (k: 'messages' | 'folders'): Tuples => ({
    ins: after[k].ins - before[k].ins,
    upd: after[k].upd - before[k].upd,
    del: after[k].del - before[k].del,
  });
  const res: BulkStep = {
    min: Number(mins()),
    step,
    ids: body.ids.length,
    status: r?.status ?? 0,
    ms,
    messages: d('messages'),
    folders: d('folders'),
    feedWrites: after.feedSeq - before.feedSeq,
    walBytes: lsn(after.wal) - lsn(before.wal),
  };
  bulkSteps.push(res);
  note('bulk-step', res);
  return r;
}

async function listIds(s: Session, a: Account, folder: string): Promise<string[]> {
  const r = await call(s, 'mail.listMessages', () =>
    s.http.get('/api/mail/messages', { query: { accountId: a.id, folder, limit: 500 } }),
  );
  return (((r?.body as { messages?: ListedMessage[] } | undefined)?.messages ?? []) as ListedMessage[]).map(
    (m) => String(m.id),
  );
}

async function bulkDriver(): Promise<void> {
  if (!opt.bulkEveryMs) return;
  for (let k = 1; !stopping; k++) {
    const at = started + opt.bulkEveryMs * k;
    while (Date.now() < at && !stopping) await sleep(1_000);
    if (stopping || Date.now() + 4 * opt.bulkSettleMs + 30_000 > deadline) return;
    const s = sessions[0] as Session;
    const a = s.accounts[pick(s.accounts.length)] as Account;
    await locked(a.user, async () => {
      const ids = (await listIds(s, a, 'INBOX')).slice(0, 500);
      if (ids.length === 0) return;
      await bulkStep(s, 'read', '/api/mail/messages/bulk-read', { ids, read: true });
      await bulkStep(s, 'unread', '/api/mail/messages/bulk-read', { ids, read: false });
      await bulkStep(s, 'star', '/api/mail/messages/bulk-star', { ids, starred: true });
      await bulkStep(s, 'unstar', '/api/mail/messages/bulk-star', { ids, starred: false });
      await bulkStep(s, 'move', '/api/mail/messages/bulk-move', { ids, folder: 'Archive' });
      const back = (await listIds(s, a, 'Archive')).slice(0, ids.length);
      if (back.length)
        await bulkStep(s, 'move-back', '/api/mail/messages/bulk-move', { ids: back, folder: 'INBOX' });
    });
  }
}

// ---------- health ----------
type Health = { status: string; accounts: HealthAccount[] };
async function health(): Promise<Health | null> {
  try {
    const r = await fetch(`${baseUrl}/api/health`, { headers: { authorization: `Bearer ${healthToken}` } });
    return (await r.json()) as Health;
  } catch {
    return null;
  }
}
const accountName = (id: string) => accounts.find((a) => a.id === id)?.user ?? id;

async function waitHealthy(ids: readonly string[], timeoutMs: number): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs && !stopping) {
    const h = await health();
    const ok = ids.every((id) => {
      const a = h?.accounts.find((x) => x.accountId === id);
      return a && !a.problem && a.connected && (a.mode !== 'idle' || a.idling);
    });
    if (ok) return Date.now() - t0;
    await sleep(2_000);
  }
  return null;
}

// ---------- faults through Toxiproxy ----------
async function toxi(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(opt.toxiproxy + path, { ...init, headers: { 'content-type': 'application/json' } });
  if (!res.ok)
    throw new Error(`toxiproxy ${init?.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? undefined : res.json();
}
async function heal(proxy: string): Promise<void> {
  const toxics = (await toxi(`/proxies/${proxy}/toxics`)) as { name: string }[];
  for (const t of toxics) await toxi(`/proxies/${proxy}/toxics/${t.name}`, { method: 'DELETE' });
  await toxi(`/proxies/${proxy}`, { method: 'POST', body: JSON.stringify({ enabled: true }) });
}
async function addToxic(proxy: string, type: 'latency' | 'timeout', attributes: Record<string, number>) {
  for (const stream of ['downstream', 'upstream'])
    await toxi(`/proxies/${proxy}/toxics`, {
      method: 'POST',
      body: JSON.stringify({ name: `${type}_${stream}`, type, stream, attributes }),
    });
}

const underFault = new Set<string>();
const faults: {
  min: number;
  kind: string;
  accounts: string[];
  seconds: number;
  recoveredMs: number | null;
}[] = [];
type FaultKind = 'cut' | 'latency' | 'hang' | 'cut-all';
const FAULT_ROTATION: FaultKind[] = ['cut', 'latency', 'hang', 'cut', 'cut-all'];

async function faultDriver(): Promise<void> {
  if (!opt.faults) return;
  await faultLoop(
    {
      now: Date.now,
      sleep: async (ms) => void (await sleep(ms)),
      stopping: () => stopping,
      started,
      deadline,
      firstAfterMs: Math.min(opt.faultEveryMs, 12 * 60_000),
      everyMs: opt.faultEveryMs,
    },
    runFault,
  );
}

async function runFault(k: number): Promise<void> {
  const kind = FAULT_ROTATION[k % FAULT_ROTATION.length] as FaultKind;
  const victims = kind === 'cut-all' ? accounts : [accounts[k % accounts.length] as Account];
  const holdS =
    kind === 'cut' ? (k % 2 === 0 ? 60 : 180) : kind === 'hang' ? 90 : kind === 'latency' ? 120 : 45;
  for (const v of victims) underFault.add(v.id);
  note('fault-start', { kind, accounts: victims.map((v) => v.user), seconds: holdS });
  try {
    for (const v of victims) {
      if (kind === 'cut' || kind === 'cut-all')
        await toxi(`/proxies/${v.user}`, { method: 'POST', body: JSON.stringify({ enabled: false }) });
      else if (kind === 'latency') await addToxic(v.user, 'latency', { latency: 2500, jitter: 500 });
      else await addToxic(v.user, 'timeout', { timeout: 0 });
    }
    await sleep(holdS * 1000);
  } finally {
    for (const v of victims) await heal(v.user).catch((err) => note('heal-failed', { err: String(err) }));
  }
  const recoveredMs = await waitHealthy(
    victims.map((v) => v.id),
    5 * 60_000,
  );
  for (const v of victims) underFault.delete(v.id);
  faults.push({
    min: Number(mins()),
    kind,
    accounts: victims.map((v) => v.user),
    seconds: holdS,
    recoveredMs,
  });
  note('fault-healed', { kind, recoveredSeconds: recoveredMs === null ? null : recoveredMs / 1000 });
}

// ---------- UIDs: database against server ----------
async function dbState(accountId: string): Promise<Map<string, FolderState>> {
  const rows = await (readPool as pg.Pool).query<{
    folder: string;
    uid: string;
    is_read: boolean | null;
    is_starred: boolean | null;
  }>('SELECT folder, uid, is_read, is_starred FROM messages WHERE account_id = $1 AND is_deleted = false', [
    accountId,
  ]);
  const out = new Map<string, FolderState>();
  for (const r of rows.rows) {
    const f = out.get(r.folder) ?? { uids: [], seen: [], flagged: [] };
    out.set(r.folder, f);
    const uid = Number(r.uid);
    f.uids.push(uid);
    if (r.is_read) f.seen.push(uid);
    if (r.is_starred) f.flagged.push(uid);
  }
  return out;
}

async function diffNow(a: Account): Promise<{ diffs: FolderDiff[]; total: number }> {
  return locked(a.user, async () => {
    const server = await withClient(target, a.user, serverState);
    const total = [...server.values()].reduce((s, f) => s + f.uids.length, 0);
    return { diffs: diffAccount(server, await dbState(a.id)), total };
  });
}

type UidCheck = {
  min: number;
  serverMessages: number;
  transient: number;
  persistent: { account: string; diffs: FolderDiff[] }[];
};
const uidChecks: UidCheck[] = [];
async function uidCheck(recheckMs = 60_000): Promise<void> {
  const first = new Map<string, FolderDiff[]>();
  let serverMessages = 0;
  for (const a of accounts) {
    if (underFault.has(a.id)) continue;
    try {
      const { diffs, total } = await diffNow(a);
      first.set(a.id, diffs);
      serverMessages += total;
    } catch (err) {
      note('uid-check-failed', { account: a.user, err: String(err) });
    }
  }
  const suspects = [...first].filter(([, d]) => d.length > 0);
  let transient = 0;
  const persistent: UidCheck['persistent'] = [];
  if (suspects.length > 0) {
    await sleep(recheckMs);
    for (const [id, d1] of suspects) {
      const a = accounts.find((x) => x.id === id) as Account;
      const d2 = await diffNow(a).then(
        (r) => r.diffs,
        () => d1,
      );
      const p = persistentDiff(d1, d2);
      const total1 = d1.reduce((s, d) => s + diffSize(d), 0);
      const totalP = p.reduce((s, d) => s + diffSize(d), 0);
      transient += total1 - totalP;
      if (p.length > 0) persistent.push({ account: a.user, diffs: p });
    }
  }
  uidChecks.push({ min: Number(mins()), serverMessages, transient, persistent });
  note('uid-check', {
    serverMessages,
    transient,
    persistent: persistent.map((p) => ({
      account: p.account,
      diffs: p.diffs.map((d) => ({
        folder: d.folder,
        missingInDb: d.missingInDb.slice(0, 10),
        extraInDb: d.extraInDb.slice(0, 10),
        seenDiff: d.seenDiff.slice(0, 10),
        flaggedDiff: d.flaggedDiff.slice(0, 10),
        sizes: [d.missingInDb.length, d.extraInDb.length, d.seenDiff.length, d.flaggedDiff.length],
      })),
    })),
  });
}

async function uidChecker(): Promise<void> {
  let next = started + opt.uidCheckMs;
  while (!stopping && Date.now() < deadline) {
    while (Date.now() < next && Date.now() < deadline && !stopping) await sleep(1_000);
    if (stopping || Date.now() >= deadline) return;
    await uidCheck();
    next += opt.uidCheckMs;
  }
}

// ---------- the sampler ----------
type Sample = {
  t: number;
  min: number;
  rss: number | null;
  heapUsed: number | null;
  external: number | null;
  arrayBuffers: number | null;
  imapSockets: number | null;
  imapByAccount: Record<string, number>;
  sockets: number | null;
  status: string | null;
  /** Event loop lag of the API since the previous sample (ms). */
  loop: LoopDelay | null;
  /** Server connections to the soak database (pg_stat_activity), the API's pool and the soak's reader. */
  dbConnections: number | null;
  /** The change feed table (`sync_changes`): rows, dead tuples, size, vacuums. */
  syncChanges: FeedStats | null;
  notIdling: string[];
  problems: Record<string, string>;
  underFault: string[];
  wsOpen: number;
};
const samples: Sample[] = [];
const tallies = new Map<string, HealthTally>();
let inspector: Inspector | null = null;

async function sampleOnce(): Promise<void> {
  const pid = api?.pid ?? 0;
  let heap: Awaited<ReturnType<Inspector['heapAfterGc']>> | null = null;
  try {
    heap = inspector ? await inspector.heapAfterGc() : null;
  } catch (err) {
    note('heap-sample-failed', { err: String(err) });
  }
  const ports = accounts.map((a) => (opt.faults ? proxyPort(a.index) : opt.imapPort));
  const socks = socketsByRemotePort(pid, [...new Set(ports)]);
  const h = await health();
  if (h) tallyHealth(tallies, h.accounts, underFault);
  let loop: LoopDelay | null = null;
  try {
    loop = inspector ? await inspector.loopDelay() : null;
  } catch (err) {
    note('loop-sample-failed', { err: String(err) });
  }
  const dbConnections = await adminPool
    .query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [dbName])
    .then((r) => r.rows[0]?.n ?? null)
    .catch(() => null);
  const syncChanges = await feedStats();
  const byAccount: Record<string, number> = {};
  if (socks && opt.faults)
    for (const a of accounts) byAccount[a.user] = socks.byPort.get(proxyPort(a.index)) ?? 0;
  const s: Sample = {
    t: Date.now(),
    min: Number(mins()),
    rss: rssBytes(pid),
    heapUsed: heap?.heapUsed ?? null,
    external: heap?.external ?? null,
    arrayBuffers: heap?.arrayBuffers ?? null,
    imapSockets: socks ? [...socks.byPort.values()].reduce((x, y) => x + y, 0) : null,
    imapByAccount: byAccount,
    sockets: socks?.total ?? null,
    status: h?.status ?? null,
    loop,
    dbConnections,
    syncChanges,
    notIdling: (h?.accounts ?? []).filter((a) => !a.idling).map((a) => accountName(a.accountId)),
    problems: Object.fromEntries(
      (h?.accounts ?? [])
        .filter((a) => a.problem)
        .map((a) => [accountName(a.accountId), a.problem as string]),
    ),
    underFault: [...underFault].map(accountName),
    wsOpen: sessions.filter((x) => x.ws?.readyState === WebSocket.OPEN).length,
  };
  samples.push(s);
  samplesOut.write(`${JSON.stringify(s)}\n`);
  const mb = (v: number | null) => (v === null ? '?' : (v / 1048576).toFixed(1));
  console.log(
    `[${s.min} min] rss=${mb(s.rss)}MB heap=${mb(s.heapUsed)}MB imap=${s.imapSockets} status=${s.status}` +
      ` lag p99/max=${s.loop?.p99 ?? '?'}/${s.loop?.max ?? '?'}ms db=${s.dbConnections ?? '?'}` +
      (s.syncChanges
        ? ` feed=${s.syncChanges.rows}/${s.syncChanges.dead}dead/${(s.syncChanges.bytes / 1024).toFixed(0)}KB`
        : '') +
      ` notIdling=[${s.notIdling.join(',')}] ws=${s.wsOpen}/${sessions.length}` +
      (Object.keys(s.problems).length ? ` problems=${JSON.stringify(s.problems)}` : ''),
  );
}

async function sampler(): Promise<void> {
  while (!stopping && Date.now() < deadline) {
    const t0 = Date.now();
    await sampleOnce();
    await sleep(Math.max(0, opt.sampleMs - (Date.now() - t0)));
  }
}

// ---------- summary ----------
function summarize(): { text: string; ok: boolean; json: unknown } {
  const MB = 1048576;
  const warm = samples.filter((s) => s.t - started >= opt.warmupMs);
  const series = (key: 'rss' | 'heapUsed') =>
    warm
      .filter((s) => s[key] !== null)
      .map((s) => [(s.t - started) / 3_600_000, (s[key] as number) / MB] as const);
  const heapSlope = slope(series('heapUsed'));
  const rssSlope = slope(series('rss'));
  const at = (s: Sample | undefined, key: 'rss' | 'heapUsed') =>
    s?.[key] == null ? '?' : ((s[key] as number) / MB).toFixed(1);
  const first = samples[0];
  const firstWarm = warm[0];
  const last = samples.at(-1);
  const persistent = uidChecks.flatMap((c) => c.persistent);
  const finalNotIdle = last?.notIdling ?? [];
  const lines: string[] = [];
  lines.push(
    `API soak ${runId}: ${mins()} min, ${accounts.length} accounts, ${sessions.length} users, seed ${opt.seed}`,
  );
  lines.push(
    `Memory: RSS ${at(first, 'rss')} -> ${at(firstWarm, 'rss')} (after warm-up) -> ${at(last, 'rss')} MB, slope ${rssSlope?.toFixed(2) ?? '?'} MB/h`,
  );
  lines.push(
    `        heap after GC ${at(first, 'heapUsed')} -> ${at(firstWarm, 'heapUsed')} -> ${at(last, 'heapUsed')} MB, slope ${heapSlope?.toFixed(2) ?? '?'} MB/h (limit ${opt.maxHeapSlope})`,
  );
  const imap = samples.map((s) => s.imapSockets).filter((x): x is number => x !== null);
  lines.push(`IMAP sockets: min ${Math.min(...imap)}, max ${Math.max(...imap)}, last ${imap.at(-1)}`);
  const loops = samples.map((s) => s.loop).filter((x): x is LoopDelay => x !== null);
  if (loops.length)
    lines.push(
      `Event loop lag (ms, per sample window): p50 median ${percentile(
        loops.map((l) => l.p50),
        50,
      )}, p99 worst ${Math.max(...loops.map((l) => l.p99))}, max worst ${Math.max(...loops.map((l) => l.max))}`,
    );
  const db = samples.map((s) => s.dbConnections).filter((x): x is number => x !== null);
  if (db.length)
    lines.push(
      `DB connections: min ${Math.min(...db)}, median ${percentile(db, 50)}, max ${Math.max(...db)}, last ${db.at(-1)}`,
    );
  lines.push('Health per account (samples outside faults): idling / samples, poll, problems');
  for (const a of accounts) {
    const t = tallies.get(a.id);
    if (!t) continue;
    const probs = [...t.problems].map(([p, n]) => `${p} x${n}`).join('; ');
    lines.push(
      `  ${a.user}: ${t.idling}/${t.samples}${t.poll ? `, poll ${t.poll}` : ''}${probs ? `, ${probs}` : ''}`,
    );
  }
  lines.push(`Faults: ${faults.length}`);
  for (const f of faults)
    lines.push(
      `  min ${f.min} ${f.kind} ${f.seconds}s on ${f.accounts.length > 3 ? `${f.accounts.length} accounts` : f.accounts.join(',')}: healthy again ${f.recoveredMs === null ? 'NEVER (5 min)' : `${(f.recoveredMs / 1000).toFixed(0)} s`} after heal`,
    );
  lines.push(`UID checks: ${uidChecks.length}, persistent diffs ${persistent.length}`);
  for (const c of uidChecks)
    lines.push(
      `  min ${c.min}: ${c.serverMessages} messages on the server, ${c.transient} transient, ${c.persistent.length} accounts with persistent diffs`,
    );
  for (const p of persistent)
    for (const d of p.diffs)
      lines.push(
        `    ${p.account} ${d.folder}: missing_in_db ${d.missingInDb.length} extra_in_db ${d.extraInDb.length} seen ${d.seenDiff.length} flagged ${d.flaggedDiff.length}`,
      );
  lines.push(
    `Other client: ${[...otherOps.done].map(([k, v]) => `${k} ${v}`).join(', ')}, failed ${otherOps.failed}`,
  );
  lines.push('API calls: id n statuses p50/p95 ms');
  for (const [id, c] of [...calls].sort())
    lines.push(
      `  ${id} ${c.n} ${[...c.statuses].map(([s, n]) => `${s}:${n}`).join(' ')} ${percentile(c.ms, 50)}/${percentile(c.ms, 95)}`,
    );
  for (const s of sessions)
    lines.push(
      `WS user ${s.index}: opened ${s.wsOpens}x, closes [${s.wsCloses.join(', ')}], frames ${[...s.frames].map(([k, v]) => `${k}:${v}`).join(' ')}`,
    );
  if (searchStats.size) {
    lines.push('Search: class statuses p50/p95/max ms (indexes built) | p50/max ms while building (n)');
    for (const [cls, st] of [...searchStats].sort())
      lines.push(
        `  ${cls}: ${[...st.statuses].map(([k, v]) => `${k}:${v}`).join(' ')} ${percentile(st.ms, 50)}/${percentile(st.ms, 95)}/${st.ms.length ? Math.max(...st.ms) : '?'} | ${st.building.length ? `${percentile(st.building, 50)}/${Math.max(...st.building)} (${st.building.length})` : '-'}`,
      );
  }
  if (restartResult) {
    const r = restartResult as RestartResult;
    lines.push(
      `Restart at min ${r.min}: SIGTERM exit code ${r.exitCode} signal ${r.exitSignal} in ${r.exitMs} ms${r.killed ? ' (SIGKILLED)' : ''}; boot ${r.bootMs} ms; healthy ${r.healthyMs} ms; session kept ${r.sessionKept}`,
    );
    lines.push(
      `  held sends ${r.held.length} (${r.held.map((h) => `${h.status}${h.pending ? ' pending' : ''}`).join(', ')}): delivered ${r.heldDelivered}, missing [${r.heldMissing.join(', ')}], Sent rows ${r.sentCopies}`,
    );
    lines.push(
      `  ${r.messagesInDb} messages in DB, dropped ${r.droppedIndexes.join(',')}; errors in the restart window ${restartWindowErrors}`,
    );
  }
  const feed = samples.map((s) => s.syncChanges).filter((x): x is FeedStats => x !== null);
  if (feed.length) {
    const f0 = feed[0] as FeedStats;
    const f1 = feed.at(-1) as FeedStats;
    lines.push(
      `Change feed (sync_changes): rows ${f0.rows} -> ${f1.rows}, max dead ${Math.max(...feed.map((f) => f.dead))}, last dead ${f1.dead}, size ${(f0.bytes / 1024).toFixed(0)} -> ${(f1.bytes / 1024).toFixed(0)} KB (max ${(Math.max(...feed.map((f) => f.bytes)) / 1024).toFixed(0)}), vacuums ${f1.vacuums}`,
    );
  }
  if (bulkSteps.length) {
    lines.push(
      'Bulk steps: step n ids status p50/max ms | messages ins/upd/del | folders upd | feed writes | per id: messages writes, feed writes, WAL KB',
    );
    const by = new Map<string, BulkStep[]>();
    for (const b of bulkSteps) by.set(b.step, [...(by.get(b.step) ?? []), b]);
    const sum = (xs: BulkStep[], f: (b: BulkStep) => number) => xs.reduce((x, b) => x + f(b), 0);
    for (const [step, xs] of by) {
      const ids = Math.max(
        sum(xs, (b) => b.ids),
        1,
      );
      const mw = sum(xs, (b) => b.messages.ins + b.messages.upd + b.messages.del);
      const fw = sum(xs, (b) => b.feedWrites);
      lines.push(
        `  ${step} ${xs.length} ${ids} ${[...new Set(xs.map((b) => b.status))].join(',')} ${percentile(
          xs.map((b) => b.ms),
          50,
        )}/${Math.max(...xs.map((b) => b.ms))} | ${sum(xs, (b) => b.messages.ins)}/${sum(xs, (b) => b.messages.upd)}/${sum(xs, (b) => b.messages.del)} | ${sum(xs, (b) => b.folders.upd)} | ${fw} | ${(mw / ids).toFixed(2)}, ${(fw / ids).toFixed(2)}, ${(sum(xs, (b) => b.walBytes) / 1024 / ids).toFixed(1)}`,
      );
    }
  }
  lines.push(`API log: ${apiLog.fatal} fatal, ${apiLog.error} error, ${apiLog.warn} warn`);
  for (const [m, n] of [...apiLog.byMsg].sort((a, b) => b[1] - a[1]).slice(0, 15))
    lines.push(`  ${n} x ${m}`);
  const violations: string[] = [];
  if (heapSlope !== null && heapSlope > opt.maxHeapSlope)
    violations.push(`heap grows ${heapSlope.toFixed(1)} MB/h`);
  if (persistent.length > 0) violations.push('persistent UID or flag differences');
  if (finalNotIdle.length > 0) violations.push(`not idling at the end: ${finalNotIdle.join(',')}`);
  if (faults.some((f) => f.recoveredMs === null)) violations.push('an account did not recover after a fault');
  if (apiExited) violations.push('the API process died');
  if (restartResult) {
    const r = restartResult as RestartResult;
    if (r.exitCode !== 0 || r.killed) violations.push(`SIGTERM exit ${r.exitCode}/${r.exitSignal}`);
    if (r.heldMissing.length) violations.push(`held sends lost: ${r.heldMissing.length}`);
    if (r.bootMs === null || r.healthyMs === null) violations.push('restart blocked');
    if (!r.sessionKept) violations.push('session lost on restart');
  }
  lines.push(violations.length ? `VERDICT: FAIL (${violations.join('; ')})` : 'VERDICT: PASS');
  return {
    text: lines.join('\n'),
    ok: violations.length === 0,
    json: {
      runId,
      options: opt,
      heapSlope,
      rssSlope,
      faults,
      uidChecks,
      bulkSteps,
      violations,
      apiLog: { ...apiLog, byMsg: Object.fromEntries(apiLog.byMsg) },
      tallies: Object.fromEntries(
        [...tallies].map(([id, t]) => [accountName(id), { ...t, problems: Object.fromEntries(t.problems) }]),
      ),
    },
  };
}

// ---------- run ----------
let stopping = false;
async function cleanUp(): Promise<void> {
  stopping = true;
  for (const s of sessions) s.ws?.close(1000);
  inspector?.close();
  if (opt.faults) for (const a of accounts) await heal(a.user).catch(() => {});
  if (api && !apiExited) {
    api.kill('SIGTERM');
    for (let i = 0; i < 60 && !apiExited; i++) await sleep(500);
    if (!apiExited) api.kill('SIGKILL');
  }
  await readPool?.end().catch(() => {});
  if (!opt.keepDb) await adminPool.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {});
  await adminPool.end().catch(() => {});
}

process.once('SIGINT', () => {
  console.log('interrupted: cleaning up');
  stopping = true;
});

async function main(): Promise<number> {
  console.log(`api soak ${runId}: ${opt.minutes} min, out ${opt.out}`);
  if (opt.faults) {
    try {
      for (let i = 0; i < opt.accounts; i++) await heal(user(i));
    } catch (err) {
      console.error(`Toxiproxy at ${opt.toxiproxy} has no soak proxies (${String(err)}). Use --no-faults.`);
      return 2;
    }
  }
  await createDatabase();
  note('database', { name: dbName });
  await seedCorpus();
  note('seeded', { perAccount: opt.seedMessages });
  indexBuilding = true;
  api = startApi();
  inspector = new Inspector();
  await inspector.connect(opt.inspectPort);
  await inspector.startLoopDelay();
  note('ports', { api: opt.apiPort, inspect: opt.inspectPort });
  await waitForApi();
  await setUp();
  note('accounts-created', { accounts: accounts.map((a) => `${a.user}=${a.id}`) });
  const ready = await waitHealthy(
    accounts.map((a) => a.id),
    10 * 60_000,
  );
  note('first-sync', { seconds: ready === null ? null : ready / 1000 });
  await Promise.all([
    sampler(),
    injector(),
    ...sessions.map(actor),
    ...sessions.map(searcher),
    faultDriver(),
    uidChecker(),
    restartDriver(),
    bulkDriver(),
  ]);
  if (!stopping) {
    // Quiet phase: the last mail settles, then the final comparison.
    note('quiet-phase');
    await sleep(90_000);
    await uidCheck(90_000);
    await sampleOnce();
  }
  const { text, ok, json } = summarize();
  writeFileSync(join(opt.out, 'summary.txt'), `${text}\n`);
  writeFileSync(join(opt.out, 'summary.json'), `${JSON.stringify(json, null, 2)}\n`);
  console.log(`\n${text}\nfiles in ${opt.out}`);
  return ok ? 0 : 1;
}

let code = 2;
try {
  code = await main();
} catch (err) {
  console.error(err);
} finally {
  await cleanUp();
  samplesOut.end();
  eventsOut.end();
  searchLog.end();
}
process.exit(code);
