import { createDb, encrypt } from '@plimail/core';
import { connect, lab, labUser, toxiproxy } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailEngine, folderAllowanceMs, type ImapMailEngine } from '../src/index.ts';

// #49: a poll-only account with 24 folders, behind a slow link (Toxiproxy latency) and on a 90 s tick (the
// IMAP_SYNC_INTERVAL floor of #411), rotates its STATUS over minutes, not over the 60 s cycle the fixed
// allowances assume. With the cadence the scheduler measures, no folder may look stale while the rotation
// goes on, and every one must once the link is cut and the rotation stalls. The leader holds the one
// persistent connection of IMAP_MAX_PERSISTENT_PER_HOST=1, so the measured account polls. Runs ~8 minutes.
const KEY = '0123456789abcdef'.repeat(4);
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const leader = labUser('cadence-lead');
const polled = labUser('cadence-poll');
// 23 of its own, on top of the lab user's default folders
const FOLDERS = Array.from({ length: 23 }, (_, i) => `Cad${String(i).padStart(2, '0')}`);
const TICK_S = 90;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(get: () => Promise<T> | T, ms: number, what: string): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(1_000);
  }
}

describe.skipIf(!url)('STATUS cadence of a poll-only account with 24 folders, through Toxiproxy', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let proxy: toxiproxy.LabProxy;
  let engine: ImapMailEngine | undefined;
  let accountId = '';

  async function addAccount(user: string, port: number): Promise<string> {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash, preferences)
       VALUES ('cadence-lab-' || gen_random_uuid(), 'x', '{"syncInterval":15}') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, imap_tls, auth_user, auth_pass)
       VALUES ($1, $2, $3, $4, $5, false, $2, $6) RETURNING id`,
      [u.rows[0].id, user, `${user}@lab.test`, lab.host, port, encrypt(lab.password, KEY)],
    );
    return a.rows[0].id;
  }

  /** The folders whose counts the API would serve as stale right now (reads.ts, rule 76). */
  async function staleFolders(): Promise<string[]> {
    const { rows } = await pool.query(
      `SELECT path, server_counts_at, server_total_count, status_error FROM folders
       WHERE account_id = $1 AND NOT no_select ORDER BY path`,
      [accountId],
    );
    const now = Date.now();
    const cadence = engine?.statusCadence(accountId) ?? null;
    return rows
      .filter((r) => {
        if (r.server_counts_at === null || r.server_total_count === null || r.status_error !== null)
          return true;
        const age = now - new Date(r.server_counts_at).getTime();
        return age > folderAllowanceMs(r.path, rows.length, cadence, now);
      })
      .map((r) => r.path);
  }

  beforeAll(async () => {
    const c = await connect({ user: polled.user });
    try {
      for (const f of FOLDERS) await c.mailboxCreate(f).catch(() => {});
    } finally {
      await c.logout();
    }
    proxy = await toxiproxy.createProxy('cadence');
    await proxy.latency(300);
    await addAccount(leader.user, lab.imap.port);
    accountId = await addAccount(polled.user, proxy.port);
  }, 120_000);

  afterAll(async () => {
    await engine?.shutdown();
    await proxy?.remove();
    await leader.dispose();
    await polled.dispose();
    await pool.end();
  }, 120_000);

  it(
    'flags no folder while the rotation is healthy, and all of them once it stalls',
    async () => {
      engine = createMailEngine({
        db,
        config: { encryptionKey: KEY },
        log: silent,
        policy: { allowInsecureTls: true, allowPrivateHosts: true },
        env: { IMAP_MAX_PERSISTENT_PER_HOST: '1', IMAP_SYNC_INTERVAL_FLOOR_SECONDS: String(TICK_S) },
        timings: { maxTickJitterMs: 1_000 },
      });
      const { rows: accounts } = await pool.query('SELECT id FROM email_accounts ORDER BY created_at');
      for (const a of accounts) await engine.start(a.id);
      expect(engine.health(accountId)).toMatchObject({ mode: 'poll' });

      // the first cycle takes the widest share, the second one the rest: every folder known, a cadence measured
      const cadence = await until(
        async () => (await staleFolders()).length === 0 && engine?.statusCadence(accountId),
        4 * TICK_S * 1000,
        'every folder observed and a measured cadence',
      );
      if (!cadence) throw new Error('no measured cadence');
      expect(cadence.cycleMs).toBeGreaterThan((TICK_S - 15) * 1000);

      // Two more cycles: checked every 5 s, nothing may look stale.
      const healthyUntil = Date.now() + 2 * TICK_S * 1000 + 10_000;
      while (Date.now() < healthyUntil) {
        expect(await staleFolders()).toEqual([]);
        await sleep(5_000);
      }
      const before = engine.statusCadence(accountId);
      expect(before?.rotationMs).toBeGreaterThanOrEqual(before?.cycleMs ?? Number.POSITIVE_INFINITY);

      // The link goes: the ticks fail, nothing is observed any more. Within three measured cycles and one
      // more, every folder is stale, INBOX included.
      await proxy.cut();
      const stalled = engine.statusCadence(accountId);
      if (!stalled) throw new Error('no cadence');
      const all = await until(
        async () => {
          const s = await staleFolders();
          const { rows } = await pool.query(
            'SELECT count(*)::int AS n FROM folders WHERE account_id = $1 AND NOT no_select',
            [accountId],
          );
          return s.length === rows[0].n && s;
        },
        4 * stalled.cycleMs + 30_000,
        'every folder stale after the cut',
      );
      expect(all).toContain('INBOX');
      // the rotation really stopped: the cadence did not move on
      expect(engine.statusCadence(accountId)?.lastCycleAt).toBe(stalled.lastCycleAt);
    },
    15 * 60_000,
  );
});
