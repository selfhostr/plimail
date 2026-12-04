// Database calls of a folder sync, on a scripted IMAP server (no network), see dbcalls.ts for the set-up.
//   node test/perf/synccycle.ts [--json]
// Scenarios, each on an INBOX that already holds 5 000 messages: nothing changed, 30 new messages (a third
// replies to mail of the folder, a third replies with no header chain, a third fresh subjects), 40 flag changes,
// 40 messages deleted on the server; and the first sync of an empty 2 000-message folder.
import { parseArgs } from 'node:util';
import pg from 'pg';
import type { WsEvent } from '../../../../packages/imap/src/events/index.ts';
import { FakeImap } from '../../../../packages/imap/src/sync/exec/fakeImap.testkit.ts';
import { syncFolder } from '../../../../packages/imap/src/sync/exec/folderSync.ts';
import type { SyncDeps } from '../../../../packages/imap/src/sync/exec/types.ts';
import { createTestDb } from '../../src/testing/db.ts';

const { values: args } = parseArgs({ options: { json: { type: 'boolean', default: false } } });
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

type Captured = { text: string; ms: number };
let captured: Captured[] | null = null;
const originalQuery = pg.Client.prototype.query as (...a: unknown[]) => unknown;
(pg.Client.prototype as unknown as { query: unknown }).query = function (this: unknown, ...a: unknown[]) {
  const start = performance.now();
  const res = originalQuery.apply(this, a);
  const text = typeof a[0] === 'string' ? a[0] : (a[0] as { text?: string } | undefined)?.text;
  if (captured && text && res && typeof (res as Promise<unknown>).then === 'function') {
    const entry: Captured = { text, ms: 0 };
    captured.push(entry);
    const done = () => {
      entry.ms = performance.now() - start;
    };
    (res as Promise<unknown>).then(done, done);
  }
  return res;
};

const t = await createTestDb({ backend: 'postgres' });
try {
  const u = await t.pool.query(
    `INSERT INTO users (username, password_hash) VALUES ('sync', 'x') RETURNING id`,
  );
  const a = await t.pool.query(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 'me@e.test') RETURNING id`,
    [u.rows[0].id],
  );
  const accountId = a.rows[0].id as string;
  const box = new FakeImap();
  const events: WsEvent[] = [];
  const deps: SyncDeps = {
    db: t.db,
    log: silent,
    emit: (_a, e) => events.push(e),
    withClient: async (_a, fn) => fn(box.client()),
    sleep: async () => {},
  };
  const opts = { backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 } };
  const people = Array.from({ length: 200 }, (_, i) => `person${i}@example.org`);
  const addMail = (i: number, flags: string[] = [], subject = `Topic ${i % 400}`) =>
    box.add(subject, flags, { from: people[i % people.length], messageId: `<m${i}@example.org>` });

  const out: {
    name: string;
    queries: number;
    distinct: number;
    dbMs: number;
    wall: number;
    top: string[];
  }[] = [];
  const run = async (name: string, folder = 'INBOX') => {
    captured = [];
    const s = performance.now();
    await syncFolder(deps, accountId, folder, opts);
    const wall = performance.now() - s;
    const q = captured;
    captured = null;
    await new Promise((r) => setTimeout(r, 20));
    const byText = new Map<string, number>();
    for (const c of q) {
      const k = c.text.replace(/\s+/g, ' ').replace(/\$\d+/g, '$').slice(0, 110);
      byText.set(k, (byText.get(k) ?? 0) + 1);
    }
    const top = [...byText]
      .sort((x, y) => y[1] - x[1])
      .slice(0, 25)
      .map(([k, n]) => `${n}x ${k}`);
    out.push({
      name,
      queries: q.length,
      distinct: byText.size,
      dbMs: q.reduce((n, c) => n + c.ms, 0),
      wall,
      top,
    });
  };

  // First sync of 2 000 messages into an empty folder
  for (let i = 0; i < 2000; i++) addMail(i, i % 3 ? ['\\Seen'] : []);
  await run('first sync, 2000 messages');
  // Grow the folder to 5 000, synced
  for (let i = 2000; i < 5000; i++) addMail(i, i % 3 ? ['\\Seen'] : []);
  await syncFolder(deps, accountId, 'INBOX', opts);
  await t.pool.query('ANALYZE');

  await run('incremental: nothing changed');
  // 30 new messages: replies to folder mail (no References in the fake headers, so by subject), fresh subjects
  for (let i = 0; i < 10; i++) addMail(5000 + i, [], `Re: Topic ${(i * 37) % 400}`);
  for (let i = 10; i < 20; i++) addMail(5000 + i, [], `Re: Topic ${(i * 11) % 400}`);
  for (let i = 20; i < 30; i++) addMail(5000 + i, [], `Brand new subject ${i}`);
  await run('incremental: 30 new messages');
  for (let uid = 100; uid < 140; uid++)
    (box.msgs.get(uid) as { flags: string[] }).flags = ['\\Seen', '\\Flagged'];
  await run('incremental: 40 flag changes');
  for (let uid = 200; uid < 240; uid++) box.msgs.delete(uid);
  await run('incremental: 40 deleted on the server');

  if (args.json) console.log(JSON.stringify(out, null, 2));
  else {
    console.log('| sync | queries | distinct | db ms | wall ms |\n|---|---:|---:|---:|---:|');
    for (const r of out)
      console.log(
        `| ${r.name} | ${r.queries} | ${r.distinct} | ${r.dbMs.toFixed(0)} | ${r.wall.toFixed(0)} |`,
      );
    for (const r of out) console.log(`\n${r.name}\n  ${r.top.join('\n  ')}`);
  }
} finally {
  await t.close();
}
