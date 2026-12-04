// Network load of a maildev-like instance on the lab, for measuring IMAP connections and commands before and
// after a change (not a test: run by hand, needs the lab up). Nine accounts: seven on one host (five mailboxes,
// two of them held by two users each, one with 24 folders), two on another, with maildev's settings:
// IMAP_MAX_PERSISTENT_PER_HOST=2, IMAP_SYNC_INTERVAL_FLOOR_SECONDS=300, syncInterval 120 s.
// Nothing is done to the mailboxes once the engine runs, as on maildev.
//
//   node packages/imap/test/netLoad.ts [steady minutes, default 15] [sync-button seconds, default 0]
//
// The second argument, when set, then presses "sync now" on every account every 5 s for that long and
// measures it apart.
import { createDb, encrypt, netMeter } from '@plimail/core';
import { connect, createTestDatabase, lab, uniqueName } from '@plimail/lab';
import { createMailEngine } from '../src/index.ts';

const KEY = '0123456789abcdef'.repeat(4);
const steadyMin = Number(process.argv[2] ?? 15);
const buttonSec = Number(process.argv[3] ?? 0);
const HOST_A = lab.host; // "mail.example.org"
const HOST_B = '127.0.0.2'; // "mail.infomaniak.com": another host, so another per-host budget

type Box = { user: string; host: string; folders: number };
const box = (prefix: string, host: string, folders: number): Box => ({
  user: uniqueName(`net-${prefix}`),
  host,
  folders,
});
const m1 = box('m1', HOST_A, 6);
const m2 = box('m2', HOST_A, 8);
const m3 = box('m3', HOST_A, 24);
const m4 = box('m4', HOST_A, 9);
const m5 = box('m5', HOST_A, 8);
const i1 = box('i1', HOST_B, 6);
const i2 = box('i2', HOST_B, 8);
// [plimail user, mailbox], oldest first: the first two of HOST_A hold its persistent connections, as on maildev
const accounts: Array<[string, Box]> = [
  ['noe', m1],
  ['noe', m2],
  ['noe', m3],
  ['mathieu', m4],
  ['mathieu', m2],
  ['mathieu', m3],
  ['mathieu', m5],
  ['mathieu', i1],
  ['noe', i2],
];

const out = (...a: unknown[]) => process.stdout.write(`${a.map(String).join(' ')}\n`);
const log = {
  level: 'warn',
  debug() {},
  info() {},
  trace() {},
  warn(o: unknown, m?: string) {
    process.stderr.write(`WARN ${m ?? ''} ${JSON.stringify(o)}\n`);
  },
  error(o: unknown, m?: string) {
    process.stderr.write(`ERROR ${m ?? ''} ${JSON.stringify(o)}\n`);
  },
  fatal() {},
  child() {
    return log;
  },
} as never;

const mail = (n: number, user: string) =>
  [
    `Message-ID: <net-${n}-${Math.random().toString(36).slice(2)}@lab.test>`,
    `From: Sender ${n % 7} <s${n % 7}@lab.test>`,
    `To: ${user}@lab.test`,
    `Subject: load ${n}`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    `body ${n}`,
    '',
  ].join('\r\n');

async function seed(b: Box): Promise<void> {
  const c = await connect({ user: b.user });
  try {
    for (let i = 0; i < 60; i++) await c.append('INBOX', mail(i, b.user), i % 3 ? ['\\Seen'] : []);
    const existing = new Set((await c.list()).map((f) => f.path));
    let made = existing.size;
    for (let f = 0; made < b.folders; f++) {
      const path = `F${f}`;
      if (existing.has(path)) continue;
      await c.mailboxCreate(path);
      for (let i = 0; i < 5; i++) await c.append(path, mail(1000 + i, b.user), ['\\Seen']);
      made++;
    }
  } finally {
    await c.logout().catch(() => {});
  }
}

const database = await createTestDatabase('netload');
const { db, pool } = createDb({ databaseUrl: database.url }, log);
try {
  for (const b of [m1, m2, m3, m4, m5, i1, i2]) await seed(b);
  const users = new Map<string, string>();
  for (const name of ['noe', 'mathieu']) {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, preferences) VALUES ($1, 'x', '{"syncInterval":120}') RETURNING id`,
      [`${name}-${process.pid}`],
    );
    users.set(name, u.rows[0].id);
  }
  const ids: string[] = [];
  for (const [i, [owner, b]] of accounts.entries()) {
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass, created_at)
       VALUES ($1, $2, $3, $4, $5, false, $2, $6, now() - make_interval(days => $7)) RETURNING id`,
      [
        users.get(owner),
        b.user,
        `${b.user}@lab.test`,
        b.host,
        lab.imap.port,
        encrypt(lab.password, KEY),
        100 - i,
      ],
    );
    ids.push(a.rows[0].id);
  }

  const engine = createMailEngine({
    db,
    config: { encryptionKey: KEY },
    log,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    env: { IMAP_MAX_PERSISTENT_PER_HOST: '2', IMAP_SYNC_INTERVAL_FLOOR_SECONDS: '300' },
  });
  netMeter.summary(true);
  const t0 = Date.now();
  for (const id of ids) await engine.start(id);
  // warm-up: every account synced once, then two minutes for the walk of the other folders
  for (;;) {
    if (ids.every((id) => engine.health(id).lastSyncAt !== null)) break;
    if (Date.now() - t0 > 15 * 60_000) throw new Error('accounts never synced');
    await new Promise((r) => setTimeout(r, 1000));
  }
  await new Promise((r) => setTimeout(r, 120_000));
  const warm = netMeter.summary(true);
  out('WARMUP', Math.round(warm.windowMs / 1000), 's', JSON.stringify(warm.totals.imap));
  out('MODES', JSON.stringify(ids.map((id) => engine.health(id).mode)));

  await new Promise((r) => setTimeout(r, steadyMin * 60_000));
  const steady = netMeter.summary(true);
  out('STEADY', JSON.stringify(steady));
  out(
    'HEALTH',
    JSON.stringify(
      ids.map((id) => {
        const h = engine.health(id);
        return { mode: h.mode, idling: h.idling, err: h.lastError, staleness: h.staleness.lastError };
      }),
    ),
  );
  if (buttonSec > 0) {
    const end = Date.now() + buttonSec * 1000;
    while (Date.now() < end) {
      await Promise.all(ids.map((id) => engine.syncNow(id).catch(() => {})));
      await new Promise((r) => setTimeout(r, 5_000));
    }
    out('BUTTON', JSON.stringify(netMeter.summary(true)));
  }
  await engine.shutdown();
} finally {
  await pool.end();
  await database.drop();
}
process.exit(0);
