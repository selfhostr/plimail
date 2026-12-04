// Database calls per API request, on a realistic volume (10 accounts, 300 folders, 50 000 messages).
//   pnpm --filter @plimail/api perf:dbcalls [--json] [--explain]
// Needs a Postgres in PLIMAIL_TEST_DATABASE_URL (a throwaway database is created and dropped). With
// pg_stat_statements preloaded the script also prints the statements that took the most total time.
// For every route it prints the number of queries, their total time in the database and the wall time of the
// request (HTTP layer included). Rows read by `--explain`: every SELECT of a route whose plan has a Seq Scan
// on a table of more than 1 000 rows is listed.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { buildConcurrentIndexes } from '@plimail/core';
import pg from 'pg';
import { createTestDb } from '../../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../../src/testing.ts';

const { values: args } = parseArgs({
  options: {
    json: { type: 'boolean', default: false },
    explain: { type: 'boolean', default: false },
    sql: { type: 'string' },
    only: { type: 'string' },
    plans: { type: 'boolean', default: false },
  },
});
const USER = '00000000-0000-4000-8000-000000000001';
const A1 = '00000000-0000-4000-8000-000000000101';

type Captured = { text: string; values: unknown[]; ms: number };
let captured: Captured[] | null = null;
const originalQuery = pg.Client.prototype.query as (...a: unknown[]) => unknown;
(pg.Client.prototype as unknown as { query: unknown }).query = function (this: unknown, ...a: unknown[]) {
  const start = performance.now();
  const res = originalQuery.apply(this, a);
  if (captured && typeof a[0] === 'string' && res && typeof (res as Promise<unknown>).then === 'function') {
    const entry: Captured = { text: a[0], values: (a[1] as unknown[]) ?? [], ms: 0 };
    captured.push(entry);
    (res as Promise<unknown>).then(
      () => {
        entry.ms = performance.now() - start;
      },
      () => {
        entry.ms = performance.now() - start;
      },
    );
  }
  return res;
};

const t = await createTestDb({ backend: 'postgres' });
try {
  await t.pool.query(readFileSync(new URL('./seed-dbcalls.sql', import.meta.url), 'utf8'));
  // The search indexes the app builds in the background after startup (steady state).
  await buildConcurrentIndexes(t.db);
  if (args.sql) await t.pool.query(readFileSync(args.sql, 'utf8')); // a schema proposal to measure
  // A server in steady state has been vacuumed: the visibility map is what index-only scans read.
  await t.pool.query('VACUUM ANALYZE');
  const deps = createTestDeps();
  deps.db = t.db;
  deps.users.add(USER);
  const cookie = await loginCookie(deps, { userId: USER });
  const { app } = createTestApp(deps);
  const get = (path: string) => app.request(path, { headers: { cookie } });

  const from = new Date(Date.now() - 3 * 86400_000).toISOString();
  const to = new Date(Date.now() + 4 * 86400_000).toISOString();
  const one = (
    await t.pool.query(
      `SELECT id, thread_key FROM messages WHERE account_id = $1 AND folder = 'INBOX' AND thread_id IS NOT NULL ORDER BY date LIMIT 1 OFFSET 500`,
      [A1],
    )
  ).rows[0];

  const scenarios: [string, () => Response | Promise<Response>][] = [
    ['unread counts', () => get('/api/mail/unread-counts')],
    ['folders of one account (30 folders)', () => get(`/api/accounts/${A1}/folders`)],
    ['message list: unified INBOX, 50', () => get('/api/mail/messages?folder=INBOX&limit=50')],
    [
      'message list: one account Archive, 50',
      () => get(`/api/mail/messages?accountId=${A1}&folder=Archive&limit=50`),
    ],
    ['category counts', () => get('/api/mail/category-counts')],
    ['open a message', () => get(`/api/mail/messages/${one.id}`)],
    ['open a thread', () => get(`/api/mail/thread/${encodeURIComponent(one.thread_key)}`)],
    ['search "budget"', () => get('/api/search?q=budget&limit=50')],
    ['contact suggestions', () => get('/api/search/contacts?q=sender12')],
    ['calendar list', () => get('/api/calendar/calendars')],
    ['calendar week', () => get(`/api/calendar/events?from=${from}&to=${to}`)],
    ['contacts list (50 of 3000)', () => get('/api/contacts?limit=50')],
    ['contacts search', () => get('/api/contacts?q=sender12&limit=50')],
    ['notifications', () => get('/api/notifications')],
  ];

  const out: Record<string, unknown>[] = [];
  const seq: string[] = [];
  for (const [name, call] of scenarios) {
    if (args.only && !name.includes(args.only)) continue;
    await call(); // warm the cache and plans
    captured = [];
    const s = performance.now();
    const res = await call();
    const wall = performance.now() - s;
    const queries = captured;
    captured = null;
    await new Promise((r) => setTimeout(r, 20));
    const dbMs = queries.reduce((n, q) => n + q.ms, 0);
    const distinct = new Set(queries.map((q) => q.text)).size;
    out.push({ name, status: res.status, queries: queries.length, distinct, dbMs, wall });
    if (args.explain || args.plans) {
      for (const q of queries) {
        if (!/^\s*(select|with)/i.test(q.text)) continue;
        try {
          const { rows } = await t.pool.query(`EXPLAIN (ANALYZE, FORMAT TEXT) ${q.text}`, q.values);
          const plan = rows.map((r: Record<string, string>) => r['QUERY PLAN']).join('\n');
          if (args.plans) console.log(`-- ${name}\n${q.text.replace(/\s+/g, ' ').slice(0, 300)}\n${plan}\n`);
          for (const m of plan.matchAll(/Seq Scan on (\w+).*rows=(\d+)\b.*loops=(\d+)/g)) {
            if (Number(m[2]) * Number(m[3]) > 1000 || /Rows Removed by Filter: \d{4,}/.test(plan))
              seq.push(`${name}: Seq Scan on ${m[1]}: ${q.text.replace(/\s+/g, ' ').slice(0, 160)}`);
          }
        } catch {
          // a statement that cannot be explained out of its transaction
        }
      }
    }
  }
  if (args.json) console.log(JSON.stringify({ routes: out, seqScans: seq }, null, 2));
  else {
    console.log('| route | status | queries | distinct | db ms | wall ms |\n|---|---:|---:|---:|---:|---:|');
    for (const r of out)
      console.log(
        `| ${r.name} | ${r.status} | ${r.queries} | ${r.distinct} | ${(r.dbMs as number).toFixed(1)} | ${(r.wall as number).toFixed(1)} |`,
      );
    if (seq.length) console.log(`\nSeq scans:\n${[...new Set(seq)].join('\n')}`);
  }
} finally {
  await t.close();
}
