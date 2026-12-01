// Load test of apps/api, see README.md.
//   pnpm --filter @plimail/api load [--scenario ws|reads|login|pool|all] [--json] [--users 200] ...
// Creates a throwaway database on the lab Postgres (createTestDb), loads the perf seed plus 200 users with a
// session each, starts the real src/main.ts (fake mail engine) with probe.ts preloaded, runs the scenarios
// against it and drops the database. Nothing else is touched.
import { type ChildProcess, fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { parseArgs } from 'node:util';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import WebSocket from 'ws';
import { signSessionId } from '../../src/session.ts';
import { createTestDb, testDatabaseUrl } from '../../src/testing/db.ts';
import { byLabel, Http, type Req, type Sample, summarize, summarizeSamples, table } from './lib.ts';

const { values: a } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'all' },
    json: { type: 'boolean', default: false },
    users: { type: 'string', default: '200' },
    seconds: { type: 'string', default: '15' },
    rate: { type: 'string', default: '10' }, // WebSocket events per user per second
    logins: { type: 'string', default: '50' }, // size of the login burst
    port: { type: 'string' },
  },
});
const USERS = Number(a.users);
const SECONDS = Number(a.seconds);
const SECRET = 'load-test-secret-that-is-at-least-32-characters';
const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const PASSWORD = 'load-test-password';
const PERF_USER = '00000000-0000-4000-8000-000000000001';
const WORK = '00000000-0000-4000-8000-0000000000a1';

if (!testDatabaseUrl())
  process.env.PLIMAIL_TEST_DATABASE_URL = 'postgres://plimail:plimail@localhost:5433/plimail';
const log = (...m: unknown[]) => console.error(...m);
const out: Record<string, unknown> = {};
const show = (title: string, rows: Record<string, Record<string, unknown>>, first = '') => {
  log(`\n${title}\n${table(rows, first)}`);
};

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });

const t = await createTestDb({ backend: 'postgres' });
let child: ChildProcess | null = null;
try {
  // ---- fixtures -------------------------------------------------------------------------------------------
  const t0 = performance.now();
  await t.pool.query(readFileSync(new URL('../perf/seed.sql', import.meta.url), 'utf8'));
  const hash = bcrypt.hashSync(PASSWORD, 12);
  const users = Array.from({ length: USERS }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(0x1000 + i).padStart(12, '0')}`,
    name: `load${i}`,
    session: randomBytes(16).toString('hex'),
  }));
  await t.pool.query(
    `INSERT INTO users (id, username, password_hash) SELECT (u->>'id')::uuid, u->>'name', $2 FROM jsonb_array_elements($1::jsonb) u`,
    [JSON.stringify(users.map((u) => ({ id: u.id, name: u.name }))), hash],
  );
  const perfSession = randomBytes(16).toString('hex');
  await t.pool.query(
    `INSERT INTO sessions (id, user_id, data, expires_at)
     SELECT s->>'sid', (s->>'uid')::uuid, jsonb_build_object('userId', s->>'uid', 'username', s->>'name'), now() + interval '1 day'
     FROM jsonb_array_elements($1::jsonb) s`,
    [
      JSON.stringify([
        ...users.map((u) => ({ sid: u.session, uid: u.id, name: u.name })),
        { sid: perfSession, uid: PERF_USER, name: 'perf' },
      ]),
    ],
  );
  // Readers: users with a small copy of one account each. Search is limited to 60 a minute per user, so the
  // search traffic is spread over them while the lists and threads hit the big mailbox of the perf user.
  const READERS = 12;
  await t.pool.query(`
    CREATE TEMP TABLE readers AS SELECT k,
      ('00000000-0000-4000-8000-' || lpad(to_hex(8192 + k), 12, '0'))::uuid AS uid,
      ('00000000-0000-4000-8000-' || lpad(to_hex(36864 + k), 12, '0'))::uuid AS acct,
      md5('reader' || k) AS sid
    FROM generate_series(1, ${READERS}) k;
    INSERT INTO users (id, username) SELECT uid, 'reader' || k FROM readers;
    INSERT INTO email_accounts (id, user_id, name, email_address) SELECT acct, uid, 'Reader', 'reader' || k || '@example.org' FROM readers;
    INSERT INTO folders (account_id, path, name, delimiter, special_use)
      SELECT r.acct, f.path, f.name, f.delimiter, f.special_use FROM folders f, readers r WHERE f.account_id = '00000000-0000-4000-8000-0000000000a3';
    INSERT INTO messages (account_id, uid, folder, message_id, subject, from_name, from_email, to_addresses, date, snippet, body_text,
                          is_read, is_starred, is_deleted, has_attachments, flags, thread_id, in_reply_to, is_bulk, list_unsubscribe)
      SELECT r.acct, m.uid, m.folder, m.message_id, m.subject, m.from_name, m.from_email, m.to_addresses, m.date, m.snippet, m.body_text,
             m.is_read, m.is_starred, m.is_deleted, m.has_attachments, m.flags, m.thread_id, m.in_reply_to, m.is_bulk, m.list_unsubscribe
      FROM messages m, readers r WHERE m.account_id = '00000000-0000-4000-8000-0000000000a3' AND m.uid <= 2500;
    INSERT INTO sessions (id, user_id, data, expires_at)
      SELECT sid, uid, jsonb_build_object('userId', uid::text, 'username', 'reader' || k), now() + interval '1 day' FROM readers;
    -- A sign-in burst from one address: the default budget (10 per 15 minutes) would answer 429.
    INSERT INTO system_settings (key, value) VALUES ('auth_max_attempts', '100') ON CONFLICT (key) DO UPDATE SET value = '100';
    SELECT gin_clean_pending_list(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_am am ON am.oid = (SELECT relam FROM pg_class WHERE oid = i.indexrelid)
      WHERE c.relname = 'messages' AND am.amname = 'gin';
    ANALYZE;`);
  const readerSessions = Array.from(
    { length: READERS },
    (_, i) =>
      `${createHash('md5')
        .update(`reader${i + 1}`)
        .digest('hex')}`,
  );
  const cookieOf = (sid: string) => `connect.sid=${encodeURIComponent(signSessionId(sid, SECRET))}`;
  const { rows: th } = await t.pool.query(
    `SELECT thread_id FROM messages WHERE thread_id IS NOT NULL AND account_id = $1 GROUP BY 1 HAVING count(*) = 4 LIMIT 1`,
    [WORK],
  );
  log(`fixtures: ${USERS} users, seed loaded in ${Math.round(performance.now() - t0)} ms`);

  // ---- the API --------------------------------------------------------------------------------------------
  const dbName = (await t.pool.query('SELECT current_database() AS n')).rows[0].n as string;
  const dbUrl = new URL(testDatabaseUrl() as string);
  dbUrl.pathname = `/${dbName}`;
  const port = a.port ? Number(a.port) : await freePort();
  child = fork(new URL('../../src/main.ts', import.meta.url), [], {
    execArgv: ['--expose-gc', '--import', new URL('./probe.ts', import.meta.url).href],
    env: {
      ...process.env,
      DATABASE_URL: dbUrl.toString(),
      SESSION_SECRET: SECRET,
      ENCRYPTION_KEY: KEY,
      PORT: String(port),
      LOG_LEVEL: 'error',
      TRUST_PROXY_HOPS: '0',
      NODE_ENV: 'development',
    },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  let exited = false;
  child.on('exit', (code) => {
    exited = true;
    if (code) log(`API exited with code ${code}`);
  });
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  child.on('message', (m: Record<string, unknown>) => waiting.get(m.id as number)?.(m));
  let ids = 0;
  const ask = (msg: Record<string, unknown>) =>
    new Promise<Record<string, any>>((resolve) => {
      const id = ++ids;
      waiting.set(id, resolve);
      child?.send({ id, ...msg });
    });
  const stats = async (gc = false) => (await ask({ cmd: 'stats', gc })).stats as Record<string, any>;
  const http = new Http(port);
  for (let i = 0; ; i++) {
    if (exited) throw new Error('API did not start');
    try {
      if ((await http.one({ label: 'h', path: '/api/health' })).status) break;
    } catch {
      if (i > 300) throw new Error('API did not answer in 30 s');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const perf = { cookie: cookieOf(perfSession) };
  const get = (label: string, path: string): Req => ({ label, path, headers: { cookie: perf.cookie } });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const reader = (i: number) => cookieOf(readerSessions[i % READERS] as string);
  const READS: [number, string, string][] = [
    [3, 'list INBOX unified', '/api/mail/messages?folder=INBOX&limit=50'],
    [2, 'list INBOX one account', `/api/mail/messages?accountId=${WORK}&folder=INBOX&limit=50&offset=500`],
    [2, 'list threaded', '/api/mail/messages?folder=INBOX&limit=50&threaded=true'],
    [
      1,
      'list Archive offset 10000',
      `/api/mail/messages?accountId=${WORK}&folder=Archive&limit=50&offset=10000`,
    ],
    [2, 'thread', `/api/mail/thread?id=${encodeURIComponent(th[0]?.thread_id ?? 'x')}`],
    [1, 'search body', '/api/search?q=budget&limit=50'],
    [1, 'search operators', `/api/search?q=${encodeURIComponent('from:sender12@ is:unread')}&limit=50`],
    [3, 'unread counts', '/api/mail/unread-counts'],
    [1, 'category counts', '/api/mail/category-counts'],
    [2, 'folders', `/api/accounts/${WORK}/folders`],
  ];
  const wheel = READS.flatMap(([w, l, p]) => Array.from({ length: w }, () => get(l, p)));
  const readMix = (i: number): Req => {
    const r = wheel[(i * 7) % wheel.length] as Req;
    return r.label.startsWith('search') ? { ...r, headers: { cookie: reader(i) } } : r;
  };

  // ---- 1. WebSocket hub -----------------------------------------------------------------------------------
  async function wsScenario() {
    const res: Record<string, unknown> = {};
    const perTick = Math.max(1, Math.round(Number(a.rate) / 10));
    const memory: Record<string, Record<string, unknown>> = {};
    const mem = async (label: string, gc: boolean) => {
      const s = await stats(gc);
      memory[label] = {
        rssMb: s.rssMb,
        heapMb: s.heapMb,
        externalMb: s.externalMb,
        hubClients: s.hubClients,
        wssClients: s.wssClients,
        busListeners: s.busListeners,
        handles: s.handles,
      };
      return s;
    };
    await mem('start (after gc)', true);
    const cycles: Record<string, Record<string, unknown>> = {};
    for (let cycle = 1; cycle <= 3; cycle++) {
      const latencies: number[] = [];
      let received = 0;
      let connectErrors = 0;
      const tc = performance.now();
      const sockets = await Promise.all(
        users.map(
          (u) =>
            new Promise<WebSocket | null>((resolve) => {
              const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
                headers: { cookie: cookieOf(u.session) },
              });
              ws.on('message', (raw) => {
                const f = JSON.parse(raw.toString());
                if (f.type === 'connected') return resolve(ws);
                if (f.type === 'backfill_progress') {
                  received++;
                  latencies.push(performance.timeOrigin + performance.now() - f.synced);
                }
              });
              ws.on('error', () => {
                connectErrors++;
                resolve(null);
              });
              ws.on('close', () => resolve(null));
            }),
        ),
      );
      const open = sockets.filter((s): s is WebSocket => s !== null);
      const connectMs = Math.round(performance.now() - tc);
      await mem(`cycle ${cycle}: ${open.length} connected`, false);
      await ask({ cmd: 'reset' });
      const steady = (await ask({
        cmd: 'publish',
        users: users.map((u) => u.id),
        perTick,
        burst: 0,
        seconds: cycle === 1 ? SECONDS : 5,
      })) as { sent: number };
      await sleep(500);
      const afterSteady = { sent: steady.sent, received, lat: summarize([...latencies]) };
      latencies.length = 0;
      received = 0;
      const tb = performance.now();
      const burst = (await ask({ cmd: 'publish', users: users.map((u) => u.id), burst: 50 })) as {
        sent: number;
      };
      const want = burst.sent;
      while (received < want && performance.now() - tb < 30_000) await sleep(20);
      const drainMs = Math.round(performance.now() - tb);
      const loaded = await mem(`cycle ${cycle}: under load`, false);
      cycles[`cycle ${cycle}`] = {
        connected: open.length,
        connectErr: connectErrors,
        connectMs,
        steadyEvPerS: Math.round(afterSteady.sent / (cycle === 1 ? SECONDS : 5)),
        steadyLost: afterSteady.sent - afterSteady.received,
        'steady p50': afterSteady.lat.p50,
        'steady p95': afterSteady.lat.p95,
        'steady p99': afterSteady.lat.p99,
        burstEvents: want,
        burstLost: want - received,
        burstDrainMs: drainMs,
        'burst p50': summarize([...latencies]).p50,
        'burst p99': summarize([...latencies]).p99,
        loopMaxMs: loaded.loop.max,
        cpuMs: loaded.cpuMs,
      };
      // Half close politely, half drop the TCP connection.
      for (const [i, ws] of open.entries()) {
        if (i % 2) ws.close();
        else ws.terminate();
      }
      for (let i = 0; i < 100; i++) {
        if ((await stats()).hubClients === 0) break;
        await sleep(100);
      }
      await mem(`cycle ${cycle}: all closed (after gc)`, true);
    }
    show('WebSocket: delivery (latency in ms, sender clock = receiver clock)', cycles, 'run');
    show('WebSocket: process memory and leaks', memory, 'moment');
    res.delivery = cycles;
    res.memory = memory;
    return res;
  }

  // ---- 2. concurrent reads --------------------------------------------------------------------------------
  async function readsScenario() {
    const res: Record<string, unknown> = {};
    await http.openLoop(40, 10, readMix); // warm up the caches, the plans and the pool
    for (const rate of [50, 100]) {
      await ask({ cmd: 'reset' });
      const samples = await http.openLoop(rate, SECONDS, readMix);
      const s = await stats();
      const rows = byLabel(samples);
      const all = summarizeSamples(samples);
      show(
        `Reads at ${rate} req/s for ${SECONDS} s (ms; loop max ${s.loop.max}, pool peak ${s.pool?.peakTotal}/${s.pool?.peakWaiting} waiting)`,
        {
          ...rows,
          ALL: all,
        },
        'route',
      );
      res[`${rate}rps`] = { routes: rows, all, loop: s.loop, pool: s.pool };
    }
    return res;
  }

  // ---- 3. login burst -------------------------------------------------------------------------------------
  async function loginScenario() {
    const res: Record<string, unknown> = {};
    const B = Number(a.logins);
    const login = (i: number): Req => ({
      label: 'login',
      method: 'POST',
      path: '/api/auth/login',
      headers: { 'x-requested-with': 'load' },
      body: JSON.stringify({ username: users[i % USERS]?.name, password: PASSWORD }),
    });
    const single: number[] = [];
    for (let i = 0; i < 3; i++) single.push((await http.timed(login(i))).ms);
    log(`\nOne login on an idle server: ${single.map((x) => Math.round(x)).join(', ')} ms`);
    res.singleLoginMs = single;

    await http.openLoop(20, 2, readMix);
    await ask({ cmd: 'reset' });
    const base = await http.openLoop(50, 8, readMix);
    const baseStats = await stats();
    // Reads at 50/s for 20 s; B logins fire at once after 5 s (distinct users: no login rate limit).
    await ask({ cmd: 'reset' });
    const t0 = performance.now();
    const logins: Promise<Sample[]> = sleep(5000).then(() =>
      Promise.all(Array.from({ length: B }, (_, i) => http.timed(login(100 + i)))).then((r) => r),
    );
    const reads = await http.openLoop(50, 20, readMix);
    const lg = await logins;
    const s = await stats();
    const loginEnd = Math.max(...lg.map((x) => x.at + x.ms)) - t0;
    const during = reads.filter((x) => x.at - t0 >= 5000 && x.at - t0 <= loginEnd);
    const rows = {
      'reads, no logins': summarizeSamples(base),
      [`reads during the ${B}-login burst (${((loginEnd - 5000) / 1000) | 0} s)`]: summarizeSamples(during),
      [`${B} logins`]: summarizeSamples(lg),
    };
    show(
      `Login burst (ms; loop max ${baseStats.loop.max} idle vs ${s.loop.max} in the burst, p99 ${baseStats.loop.p99} vs ${s.loop.p99})`,
      rows,
      'traffic',
    );
    res.rows = rows;
    res.loop = { base: baseStats.loop, burst: s.loop };
    return res;
  }

  // ---- 4. Postgres pool -----------------------------------------------------------------------------------
  async function poolScenario() {
    const res: Record<string, unknown> = {};
    const heavy = (i: number): Req =>
      i % 2
        ? get('list Archive', `/api/mail/messages?accountId=${WORK}&folder=Archive&limit=50&offset=10000`)
        : get('list threaded', '/api/mail/messages?folder=INBOX&limit=50&threaded=true&offset=1000');
    const admin = new pg.Client({ connectionString: dbUrl.toString() });
    await admin.connect();
    const rows: Record<string, Record<string, unknown>> = {};
    for (const c of [5, 10, 20, 50, 100, 200]) {
      await ask({ cmd: 'reset' });
      const samples = await http.closedLoop(c, 8, heavy);
      const s = await stats();
      const conns = (
        await admin.query(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()',
        )
      ).rows[0].n;
      const sum = summarizeSamples(samples);
      rows[`${c} concurrent`] = {
        'req/s': Math.round(samples.length / 8),
        p50: sum.p50,
        p95: sum.p95,
        p99: sum.p99,
        max: sum.max,
        err: sum.err,
        pgConns: conns,
        poolPeak: s.pool?.peakTotal,
        waitingPeak: s.pool?.peakWaiting,
        loopMax: s.loop.max,
      };
    }
    show(
      'Pool: closed loop on a threaded list + a deep Archive page (8 s per level, pool max 10)',
      rows,
      'load',
    );
    res.levels = rows;

    // Saturation: every connection of the pool busy for 5 s (what ten slow queries do).
    const HOLD = 5000;
    await ask({ cmd: 'hogPool', n: 10, holdMs: HOLD });
    const t0 = performance.now();
    const [health, ...pending] = await Promise.all([
      http.timed({ label: 'health', path: '/api/health', ok: [200, 503] }),
      ...Array.from({ length: 20 }, (_, i) => http.timed(heavy(i))),
    ]);
    const waited = summarizeSamples(pending);
    const sat = {
      'reads while the pool is held': waited,
      'health while the pool is held': {
        ...summarize([(health as Sample).ms]),
        err: (health as Sample).ok ? 0 : 1,
      },
    };
    show(`Pool held ${HOLD} ms: answers wait for a free connection (no timeout)`, sat, 'request');
    res.saturation = {
      holdMs: HOLD,
      waited,
      healthMs: (health as Sample).ms,
      healthStatus: (health as Sample).status,
      totalMs: performance.now() - t0,
    };
    await admin.end();
    return res;
  }

  const which = a.scenario === 'all' ? ['ws', 'reads', 'login', 'pool'] : (a.scenario ?? '').split(',');
  for (const w of which) {
    log(`\n=== ${w} ===`);
    if (w === 'ws') out.ws = await wsScenario();
    else if (w === 'reads') out.reads = await readsScenario();
    else if (w === 'login') out.login = await loginScenario();
    else if (w === 'pool') out.pool = await poolScenario();
    else throw new Error(`unknown scenario ${w}`);
  }
  if (a.json) console.log(JSON.stringify(out, null, 2));
} finally {
  child?.kill('SIGKILL');
  await t.close();
  log('\nthrowaway database dropped');
}
process.exit(0);
