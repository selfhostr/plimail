// The out-of-office reply end to end on the lab (specs/api/autoreply.md): the real engine syncs a lab Dovecot
// mailbox, mail is delivered over LMTP, Plimail's responder sends through Mailpit; and the Sieve side writes the
// vacation into Plimail's script on the lab's ManageSieve. Needs `pnpm lab:up`; runs with
// PLIMAIL_TEST_DATABASE_URL set. Mailpit is shared with other runs: replies are found by a sender address of
// this run, never by clearing it.
import { randomUUID } from 'node:crypto';
import { createLogger, encrypt } from '@plimail/core';
import { createMailEngine } from '@plimail/imap';
import { deliver, lab, labUser } from '@plimail/lab';
import { withManageSieve as withSieve } from '@plimail/sieve';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../src/accounts/pgStore.ts';
import { AutoreplyResponder } from '../src/autoreply/responder.ts';
import { applyAutoreply } from '../src/autoreply/service.ts';
import { DEFAULT_SETTINGS } from '../src/autoreply/store.ts';
import { engineMailbox } from '../src/send/engineMailbox.ts';
import { PgSendStore } from '../src/send/pgStore.ts';
import { smtpConnector } from '../src/send/sending.ts';
import { accountsOf, sendStore } from '../src/send/store.ts';
import { createAccountSieve, pgAccountLock } from '../src/sieve/accountSieve.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
const run = randomUUID().slice(0, 8);

/** A ManageSieve session as `user` on the lab (no TLS there). */
const withManageSieve = <T>(user: string, fn: Parameters<typeof withSieve<T>>[1]) =>
  withSieve<T>(
    {
      host: lab.host,
      port: lab.managesieve.port,
      user,
      pass: lab.password,
      policy: { allowPrivateHosts: true, allowInsecureTls: true },
      timeoutMs: 5000,
    },
    fn,
  );

async function until<T>(get: () => Promise<T | undefined | null | false> | T, ms: number, what: string) {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

type Found = { ID: string; Subject: string };

/** Mailpit messages sent to `to`. */
async function sentTo(to: string): Promise<Found[]> {
  const q = encodeURIComponent(`to:"${to}"`);
  const res = await fetch(`${lab.mailpitApi}/api/v1/search?query=${q}`);
  return ((await res.json()) as { messages: Found[] }).messages;
}

async function headersOf(id: string): Promise<Record<string, string[]>> {
  return (await (await fetch(`${lab.mailpitApi}/api/v1/message/${id}/headers`)).json()) as Record<
    string,
    string[]
  >;
}

const mail = (from: string, to: string, subject: string, extra: string[] = []) =>
  [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Message-ID: <${randomUUID()}@lab.test>`,
    `Date: ${new Date().toUTCString()}`,
    ...extra,
    '',
    'Hello.',
    '',
  ].join('\r\n');

describe.skipIf(!url)('out-of-office reply (lab)', () => {
  const log = createLogger({ logLevel: 'silent' });
  const { db, pool, close } = testDb;
  const box = labUser('autoreply');
  const address = `${box.user}@lab.test`;
  const engine = createMailEngine({
    db,
    config: { encryptionKey: TEST_ENCRYPTION_KEY },
    log,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    timings: { poolSize: 2 },
  });
  const accounts = new PgAccountStore(db);
  const store = sendStore(accountsOf(accounts), new PgSendStore(db));
  const responder = new AutoreplyResponder({
    db,
    mailbox: engineMailbox(engine),
    store,
    smtp: smtpConnector(store, TEST_ENCRYPTION_KEY, {}, log),
    log,
    env: {},
  });
  const sieve = createAccountSieve({
    encryptionKey: TEST_ENCRYPTION_KEY,
    log,
    settings: async () => ({ allowPrivateHosts: true, allowInsecureTls: true, allowNonstandardPorts: true }),
    resolveHost: async () => ['127.0.0.1'],
    connect: { port: lab.managesieve.port, timeoutMs: 5000 },
  });
  let userId = '';
  let accountId = '';

  const settings = (over: Partial<typeof DEFAULT_SETTINGS> = {}) => ({
    ...DEFAULT_SETTINGS,
    enabled: true,
    subject: `Away ${run}`,
    bodyText: 'I am away until Monday.',
    intervalDays: 3,
    ...over,
  });
  const apply = async (over: Partial<typeof DEFAULT_SETTINGS>) => {
    const account = await accounts.find(userId, accountId);
    if (!account) throw new Error('no account');
    return applyAutoreply(
      { db, sieve, log, trashFolder: async () => 'Trash' },
      account,
      userId,
      settings(over),
    );
  };
  /** Delivers over LMTP and waits until the engine synced the row. */
  /** Delivers over LMTP with the From address as envelope sender (Dovecot writes it as Return-Path). */
  const arrive = async (raw: string, subject: string) => {
    const from = /^From:.*?<?([^<>\s]+@[^<>\s]+)>?\s*$/m.exec(raw)?.[1];
    await deliver(box.user, raw, from ? { from } : {});
    await until(
      async () =>
        (
          await pool.query('SELECT 1 FROM messages WHERE account_id = $1 AND subject = $2', [
            accountId,
            subject,
          ])
        ).rows.length,
      30_000,
      `the row of ${subject}`,
    );
  };

  beforeAll(async () => {
    const u = await pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `autoreply-${run}`,
    ]);
    userId = u.rows[0].id;
    for (const key of ['allow_private_hosts', 'allow_insecure_tls', 'allow_nonstandard_ports']) {
      await pool.query(
        `INSERT INTO system_settings (key, value) VALUES ($1, 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'`,
        [key],
      );
    }
    const acc = await accounts.insert(userId, {
      name: 'Lab',
      sender_name: 'Lab Away',
      email_address: address,
      color: '#000000',
      icon: null,
      protocol: 'imap',
      imap_host: lab.host,
      imap_port: lab.imap.port,
      imap_tls: false,
      imap_skip_tls_verify: false,
      smtp_host: lab.host,
      smtp_port: lab.smtp.port,
      smtp_tls: 'none',
      auth_user: box.user,
      auth_pass: encrypt(lab.password, TEST_ENCRYPTION_KEY) as string,
      smtp_auth_user: null,
      smtp_auth_pass: null,
      signature: null,
      signature_enabled: false,
    });
    accountId = acc.id;
    await engine.start(accountId);
    await until(() => engine.health(accountId).idling, 60_000, 'IDLE after the first sync');
  }, 90_000);

  afterAll(async () => {
    await responder.stop();
    await engine.stop(accountId).catch(() => {});
    await engine.shutdown().catch(() => {});
    await withManageSieve(box.user, async (s) => {
      await s.setActive(null);
      for (const { name } of await s.listScripts()) await s.deleteScript(name);
    }).catch(() => {});
    await box.dispose();
    await close?.();
  });

  it('the Sieve session lock keeps two holders of one account apart, across connections', async () => {
    const lock = pgAccountLock(db);
    const log: string[] = [];
    const hold = (id: string, tag: string) =>
      lock(id, async () => {
        log.push(`${tag}+`);
        await new Promise((r) => setTimeout(r, 150));
        log.push(`${tag}-`);
      });
    await Promise.all([hold(accountId, 'a'), hold(accountId, 'b')]);
    expect(log.join('')).toMatch(/^(a\+a-b\+b-|b\+b-a\+a-)$/);
  });

  it('Plimail answers a personal mail once per sender, never a list mail', async () => {
    const saved = await apply({ mode: 'plimail' });
    expect(saved).toMatchObject({ engine: 'plimail', enabled: true });

    const bob = `bob-${run}@lab.test`;
    await arrive(mail(`Bob <${bob}>`, address, `First ${run}`), `First ${run}`);
    expect(await responder.tick()).toMatchObject({ sent: 1 });
    const replies = await until(
      async () => {
        const found = await sentTo(bob);
        return found.length ? found : null;
      },
      10_000,
      'the reply in Mailpit',
    );
    expect(replies).toHaveLength(1);
    const h = await headersOf((replies[0] as Found).ID);
    expect(h['Auto-Submitted']).toEqual(['auto-replied']);
    expect(h.Subject).toEqual([`Away ${run}`]);
    expect(h['In-Reply-To']?.[0]).toMatch(/@lab\.test>$/);

    // the same sender again within the window: no second reply
    await arrive(mail(`Bob <${bob}>`, address, `Second ${run}`), `Second ${run}`);
    expect(await responder.tick()).toMatchObject({ sent: 0 });

    // a list mail from another sender: no reply
    const list = `list-${run}@lab.test`;
    await arrive(
      mail(`List <${list}>`, address, `List ${run}`, [
        `List-Id: <users-${run}.lab.test>`,
        'Precedence: list',
      ]),
      `List ${run}`,
    );
    expect(await responder.tick()).toMatchObject({ sent: 0 });

    await new Promise((r) => setTimeout(r, 1500));
    expect(await sentTo(bob)).toHaveLength(1);
    expect(await sentTo(list)).toHaveLength(0);
  }, 120_000);

  it('on a Sieve server, the reply becomes the vacation of the Plimail script', async () => {
    const saved = await apply({ mode: 'auto', startDate: '2026-01-01', endDate: '2099-12-31' });
    expect(saved).toMatchObject({ engine: 'sieve', engineReason: null });
    await withManageSieve(box.user, async (s) => {
      const scripts = await s.listScripts();
      expect(scripts.find((x) => x.active)?.name).toBe('plimail');
      const script = await s.getScript('plimail');
      expect(script).toContain(`vacation :days 3 :subject "Away ${run}"`);
      expect(script).toContain(`"${address}"`);
      expect(script).toContain('currentdate :value "le" "date" "2099-12-31"');
    });
    // Plimail no longer answers this account itself
    const carl = `carl-${run}@lab.test`;
    await arrive(mail(carl, address, `Third ${run}`), `Third ${run}`);
    expect(await responder.tick()).toMatchObject({ sent: 0 });

    // moved back to Plimail: the server's vacation is turned off first
    await apply({ mode: 'plimail' });
    await withManageSieve(box.user, async (s) => {
      expect(await s.getScript('plimail')).toMatch(/^if false \{$/m);
    });
  }, 120_000);
});
