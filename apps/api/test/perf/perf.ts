// Read-query benchmark of the mail API on a realistic volume (about 50 000 messages), see README.md.
//   pnpm --filter @plimail/api perf [--only <substring>] [--runs <n>] [--explain <dir>] [--json] [--sql <file>]
// Needs the lab Postgres (`pnpm lab:up`). Creates a throwaway database through createTestDb(), loads
// seed.sql, times every read query the mail and search routes run, and drops the database at the end.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { listMessages } from '../../src/mail/lists.ts';
import { getMessage, getThread, listFolders, resolveMessage, unreadCounts } from '../../src/mail/reads.ts';
import { searchMessages, suggestContacts } from '../../src/mail/search.ts';
import { createTestDb, testDatabaseUrl } from '../../src/testing/db.ts';

const { values: args } = parseArgs({
  options: {
    only: { type: 'string' },
    runs: { type: 'string', default: '15' },
    explain: { type: 'string' },
    json: { type: 'boolean', default: false },
    sql: { type: 'string' },
  },
});
const RUNS = Number(args.runs);

if (!testDatabaseUrl()) {
  process.env.PLIMAIL_TEST_DATABASE_URL = 'postgres://plimail:plimail@localhost:5433/plimail';
}

const USER = '00000000-0000-4000-8000-000000000001';
const WORK = '00000000-0000-4000-8000-0000000000a1';
const SEED = readFileSync(new URL('./seed.sql', import.meta.url), 'utf8');

// Record the SQL the code under test sends, so EXPLAIN runs on exactly that text.
let captured: { text: string; values: unknown[] }[] | null = null;
const originalQuery = pg.Client.prototype.query as (...a: unknown[]) => unknown;
(pg.Client.prototype as unknown as { query: unknown }).query = function (this: unknown, ...a: unknown[]) {
  if (captured && typeof a[0] === 'string') captured.push({ text: a[0], values: (a[1] as unknown[]) ?? [] });
  return originalQuery.apply(this, a);
};

const t = await createTestDb({ backend: 'postgres' });
try {
  const tSeed = performance.now();
  await t.pool.query(SEED);
  if (args.sql) {
    await t.pool.query(readFileSync(args.sql, 'utf8')); // a schema proposal to measure
    await t.pool.query('ANALYZE');
  }
  const { rows: n } = await t.pool.query('SELECT count(*)::int AS n FROM messages');
  console.error(`seeded ${n[0].n} messages in ${Math.round(performance.now() - tSeed)} ms`);

  const { rows: th } = await t.pool.query(
    `SELECT thread_key FROM messages WHERE thread_id IS NOT NULL AND account_id = $1 GROUP BY 1 HAVING count(*) = 4 LIMIT 1`,
    [WORK],
  );
  const { rows: one } = await t.pool.query(
    `SELECT id, message_id FROM messages WHERE account_id = $1 AND folder = 'Archive' ORDER BY date LIMIT 1 OFFSET 7000`,
    [WORK],
  );
  const db = t.db;
  const base = {
    userId: USER,
    limit: 50,
    offset: 0,
    unreadOnly: false,
    threaded: false,
    sort: 'date',
    dir: 'desc',
    starredFirst: false,
  } as const;
  const list = (o: Record<string, unknown>) => () =>
    listMessages(db, { ...base, folder: 'INBOX', ...o } as never);
  const search =
    (q: string, offset = 0, extra: Record<string, unknown> = {}) =>
    () =>
      searchMessages(db, { userId: USER, q, limit: 50, offset, ...extra });

  const scenarios: [string, () => Promise<unknown>][] = [];
  const pages = [0, 1000, 10000, 19900];
  for (const o of pages)
    scenarios.push([
      `list flat Archive (20000) offset ${o}`,
      list({ accountId: WORK, folder: 'Archive', offset: o }),
    ]);
  for (const o of [0, 1000, 8000])
    scenarios.push([`list flat INBOX of one account offset ${o}`, list({ accountId: WORK, offset: o })]);
  for (const o of [0, 1000, 10000, 20000])
    scenarios.push([`list unified INBOX offset ${o}`, list({ offset: o })]);
  scenarios.push(['list unified INBOX unread only', list({ unreadOnly: true })]);
  scenarios.push(['list unified INBOX unread only offset 5000', list({ unreadOnly: true, offset: 5000 })]);
  scenarios.push([
    'list Archive unread only offset 3000',
    list({ accountId: WORK, folder: 'Archive', unreadOnly: true, offset: 3000 }),
  ]);
  scenarios.push([
    'list Archive starredFirst',
    list({ accountId: WORK, folder: 'Archive', starredFirst: true }),
  ]);
  scenarios.push([
    'list Archive starred only',
    list({ accountId: WORK, folder: 'Archive', starredOnly: true }),
  ]);
  scenarios.push([
    'list Archive starred only offset 500',
    list({ accountId: WORK, folder: 'Archive', starredOnly: true, offset: 500 }),
  ]);
  scenarios.push(['list unified INBOX starred only', list({ starredOnly: true })]);
  scenarios.push(['list threaded unified INBOX starred only', list({ threaded: true, starredOnly: true })]);
  scenarios.push(['list Archive sort from', list({ accountId: WORK, folder: 'Archive', sort: 'from' })]);
  scenarios.push([
    'list Archive sort subject offset 5000',
    list({ accountId: WORK, folder: 'Archive', sort: 'subject', offset: 5000 }),
  ]);
  scenarios.push(['list unified INBOX sort from', list({ sort: 'from' })]);
  scenarios.push(['list Archive date asc', list({ accountId: WORK, folder: 'Archive', dir: 'asc' })]);
  for (const o of [0, 1000, 5000])
    scenarios.push([
      `list threaded Archive offset ${o}`,
      list({ accountId: WORK, folder: 'Archive', threaded: true, offset: o }),
    ]);
  for (const o of [0, 1000, 5000])
    scenarios.push([`list threaded unified INBOX offset ${o}`, list({ threaded: true, offset: o })]);
  scenarios.push(['list threaded INBOX unread only', list({ threaded: true, unreadOnly: true })]);
  scenarios.push(['list threaded INBOX sort subject', list({ threaded: true, sort: 'subject' })]);
  scenarios.push(['list threaded INBOX starredFirst', list({ threaded: true, starredFirst: true })]);
  scenarios.push(['list Snoozed unified', list({ folder: 'Snoozed' })]);
  scenarios.push(['list Snoozed one account', list({ folder: 'Snoozed', accountId: WORK })]);
  scenarios.push(['unread counts', () => unreadCounts(db, USER)]);
  scenarios.push(['list folders', () => listFolders(db, USER, WORK)]);
  scenarios.push(['thread (one account scope)', () => getThread(db, USER, th[0].thread_key, false)]);
  scenarios.push(['thread (unified)', () => getThread(db, USER, th[0].thread_key, true)]);
  scenarios.push(['get message by id', () => getMessage(db, USER, one[0].id)]);
  scenarios.push(['resolve by Message-ID', () => resolveMessage(db, USER, one[0].message_id)]);
  scenarios.push(['resolve by row id', () => resolveMessage(db, USER, one[0].id)]);
  scenarios.push(['search word in body (budget)', search('budget')]);
  scenarios.push(['search word in body offset 2000', search('budget', 2000)]);
  scenarios.push(['search rare token in body+meta (997)', search('Sender 997')]);
  scenarios.push(['search two words', search('invoice holiday')]);
  scenarios.push(['search no match', search('zzqxwv')]);
  scenarios.push(['search from: operator', search('from:sender12@')]);
  scenarios.push(['search subject: operator', search('subject:"Quarterly report"')]);
  scenarios.push(['search to: operator', search('to:work@')]);
  scenarios.push(['search is:unread has:attachment', search('is:unread has:attachment')]);
  scenarios.push(['search after: date range', search('after:2026-01-01 before:2026-06-01')]);
  scenarios.push(['search in:Archive word', search('in:archive roadmap')]);
  scenarios.push(['search folder=Archive word', search('roadmap', 0, { folder: 'Archive' })]);
  scenarios.push(['search one account', search('deploy', 0, { accountId: WORK })]);
  scenarios.push(['contact autocomplete', () => suggestContacts(db, USER, 'sender12')]);

  const pick = (s: number[], p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))] as number;
  const results: { name: string; p50: number; p95: number; rows: number }[] = [];
  if (args.explain) mkdirSync(args.explain, { recursive: true });
  for (const [name, fn] of scenarios) {
    if (args.only && !name.includes(args.only)) continue;
    let rows = 0;
    await fn(); // warm the cache and the plan
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const s = performance.now();
      const r = (await fn()) as { messages?: unknown[] } | unknown[] | undefined;
      times.push(performance.now() - s);
      rows = Array.isArray(r) ? r.length : (r?.messages?.length ?? 0);
    }
    times.sort((a, b) => a - b);
    results.push({ name, p50: pick(times, 0.5), p95: pick(times, 0.95), rows });
    if (args.explain) {
      captured = [];
      await fn();
      const queries = captured;
      captured = null;
      let out = '';
      for (const q of queries) {
        if (!/^\s*(select|with)/i.test(q.text)) continue;
        try {
          const { rows: plan } = await t.pool.query(`EXPLAIN (ANALYZE, BUFFERS) ${q.text}`, q.values);
          out += `${q.text.replace(/\s+/g, ' ').slice(0, 300)}\n${plan.map((p) => p['QUERY PLAN']).join('\n')}\n\n`;
        } catch (e) {
          out += `(explain failed: ${(e as Error).message})\n\n`;
        }
      }
      writeFileSync(join(args.explain, `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.txt`), out);
    }
  }
  if (args.json) console.log(JSON.stringify(results, null, 2));
  else {
    console.log(`| query | rows | p50 ms | p95 ms |\n|---|---:|---:|---:|`);
    for (const r of results)
      console.log(`| ${r.name} | ${r.rows} | ${r.p50.toFixed(1)} | ${r.p95.toFixed(1)} |`);
  }
} finally {
  await t.close();
}
