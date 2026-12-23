// Address verification on its own against the lab Dovecot (specs/api/accounts.md#address-verification): the real
// engine, the real store, an account just added by the route. The system email is a stub that delivers into the
// mailbox, late if asked. Needs `pnpm lab:up`, runs with `pnpm --filter @plimail/api test:db`.
import { createMailEngine } from '@plimail/imap';
import { connect, deliver, lab, labUser, toxiproxy } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAccountsDeps } from '../src/accounts/deps.ts';
import { PgAccountStore } from '../src/accounts/pgStore.ts';
import type { SystemMail } from '../src/auth/mailer.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const url = testDatabaseUrl();
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);
/** Enough for the first sync to go on well after the code was found. */
const BIG = 5000;

type Line = { fields: Record<string, unknown>; text: string };
const infos: Line[] = [];
const log = {
  debug() {},
  info: (fields: Record<string, unknown>, text: string) => infos.push({ fields, text }),
  warn: (...a: unknown[]) => console.warn('[warn]', ...a),
  error: (...a: unknown[]) => console.error('[error]', ...a),
  fatal() {},
  trace() {},
  child: () => log,
} as never;

const mail = (id: string, subject: string, body: string) =>
  [
    'From: Someone <someone@lab.test>',
    'To: me@lab.test',
    `Subject: ${subject}`,
    `Message-ID: <${id}>`,
    `Date: ${new Date().toUTCString()}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    ...body.split('\n'),
    '',
  ].join('\r\n');

async function on<T>(user: string, fn: (c: Awaited<ReturnType<typeof connect>>) => Promise<T>): Promise<T> {
  const client = await connect({ user });
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
}

/** The Message-IDs a folder holds on the server, for a small folder; else its size. */
const idsIn = (user: string, folder: string) =>
  on(user, async (c) => {
    const lock = await c.getMailboxLock(folder);
    try {
      const out: string[] = [];
      for await (const m of c.fetch('1:*', { envelope: true })) out.push(m.envelope?.messageId ?? '');
      return out.sort();
    } finally {
      lock.release();
    }
  });
const sizeOf = (user: string, folder: string) =>
  on(user, async (c) => {
    const st = await c.status(folder, { messages: true });
    return st ? st.messages : undefined;
  });

describe.skipIf(!url)('address verification with the mail engine (lab)', () => {
  const { db, pool, close } = testDb;
  const engine = createMailEngine({
    db,
    config: { encryptionKey: TEST_ENCRYPTION_KEY },
    log,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
  });
  const deps = createTestDeps({}, db);
  const mailAccounts = createAccountsDeps({
    store: new PgAccountStore(db),
    encryptionKey: TEST_ENCRYPTION_KEY,
    allowAnyPort: true,
  });
  // The real pace, except that the second phase starts after 9 s and looks every 3 s.
  Object.assign(mailAccounts.autoVerify, {
    delaysMs: [1000, 2000, 2000, 2000, 2000],
    lateDelaysMs: Array.from({ length: 20 }, () => 3000),
  });
  Object.assign(deps, { engine, log, mailAccounts });
  let post: (m: SystemMail) => void = () => {};
  deps.auth.mailer.send = async (m) => post(m);
  const { app } = createTestApp(deps);
  let cookie = '';
  const big = labUser('averif-big');
  const small = labUser('averif-small');
  const junk = labUser('averif-junk');
  const late = labUser('averif-late');
  let proxy: toxiproxy.LabProxy;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO system_settings (key, value) VALUES ('allow_private_hosts', 'true'), ('allow_insecure_tls', 'true')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    );
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('averif-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const userId = u.rows[0].id as string;
    deps.users.add(userId);
    cookie = await loginCookie(deps, { userId });
    proxy = await toxiproxy.createProxy('averif');
    await Promise.all(
      Array.from({ length: 8 }, (_, w) =>
        on(big.user, async (c) => {
          for (let i = w; i < BIG; i += 8)
            await c.append('INBOX', mail(`big-${i}@lab.test`, `Mail ${i}`, 'x'.repeat(300)), []);
        }),
      ),
    );
  }, 600_000);

  afterAll(async () => {
    await engine.shutdown().catch(() => {});
    await proxy?.remove();
    for (const l of [big, small, junk, late]) await l.dispose();
    await close?.();
  }, 120_000);

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'plimail' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: test helper
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  async function add(user: string, port: number = lab.imap.port) {
    const at = Date.now();
    const made = await call('POST', '/api/accounts', {
      name: user,
      email_address: `${user}@lab.test`,
      imap_host: lab.host,
      imap_port: port,
      auth_user: user,
      auth_pass: lab.password,
    });
    expect(made.status).toBe(200);
    return { id: made.json.id as string, answeredMs: Date.now() - at };
  }
  const account = async (id: string) =>
    (await call('GET', '/api/accounts')).json.find((x: { id: string }) => x.id === id);
  async function until(what: string, ok: () => Promise<boolean>, ms: number): Promise<number> {
    const at = Date.now();
    while (!(await ok())) {
      if (Date.now() - at > ms) throw new Error(`${what}: not within ${ms} ms`);
      await new Promise((r) => setTimeout(r, 200));
    }
    return Date.now() - at;
  }
  const verified = (id: string) => async () => (await account(id)).verified === true;
  const rowOf = async (id: string) =>
    (
      await pool.query(
        `SELECT folder FROM messages WHERE account_id = $1 AND message_id LIKE '%plimail-verify-%'`,
        [id],
      )
    ).rows.length;
  const inbox = (user: string, afterMs: number) => (m: SystemMail) =>
    void setTimeout(
      () => void deliver(user, mail(m.messageId ?? '', m.subject, m.text)).catch(console.error),
      afterMs,
    );

  it('an account just added, its first sync still going, on a slow line', async () => {
    await proxy.latency(60);
    post = inbox(big.user, 1500);
    const { id, answeredMs } = await add(big.user, proxy.port);
    const took = await until('verified', verified(id), 60_000);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM messages WHERE account_id = $1', [id]);
    console.log(
      `added in ${answeredMs} ms, verified after ${took} ms with ${rows[0].n} of ${BIG} rows synced`,
    );
    expect(rows[0].n).toBeLessThan(BIG);
    // Only our mail is gone from the server, and its row does not stay behind.
    await until('mail deleted', async () => (await sizeOf(big.user, 'INBOX')) === BIG, 20_000);
    // Long before the first sync ends.
    const lingered = await until('row gone', async () => (await rowOf(id)) === 0, 10_000);
    console.log(`the row left ${lingered} ms after the mail`);
    const line = infos.find((l) => l.fields.accountId === id && /own mailbox/.test(l.text));
    expect(line?.fields).toMatchObject({
      folder: 'inbox',
      looks: expect.any(Number),
      ms: expect.any(Number),
    });
    expect(JSON.stringify(line)).not.toContain('@');
    await proxy.heal();
  }, 180_000);

  it('a mail filed as junk, next to other junk', async () => {
    await on(junk.user, (c) => c.append('Junk', mail('other-junk@lab.test', 'Buy', 'Code: 12345678'), []));
    post = (m) => void on(junk.user, (c) => c.append('Junk', mail(m.messageId ?? '', m.subject, m.text), []));
    const { id } = await add(junk.user);
    await until('verified', verified(id), 60_000);
    await until(
      'only the other junk left',
      async () => (await idsIn(junk.user, 'Junk')).join() === '<other-junk@lab.test>',
      20_000,
    );
  }, 120_000);

  it('a mail that comes after the code was offered', async () => {
    await on(late.user, (c) => c.append('INBOX', mail('keep@lab.test', 'Keep', 'Code: 12345678'), []));
    post = inbox(late.user, 16_000);
    const { id } = await add(late.user);
    await until('checking', async () => (await account(id)).verification === 'checking', 10_000);
    await until('code offered', async () => (await account(id)).verification === 'code', 30_000);
    await until('verified', verified(id), 60_000);
    await until(
      'only the other mail left',
      async () => (await idsIn(late.user, 'INBOX')).join() === '<keep@lab.test>',
      20_000,
    );
  }, 120_000);

  it('a second code sent while the first mail is on its way', async () => {
    const mails: SystemMail[] = [];
    post = (m) => void mails.push(m);
    const { id } = await add(small.user);
    await until('first code', async () => mails.length === 1, 20_000);
    await pool.query(`UPDATE address_verification_sends SET sent_at = sent_at - interval '61 seconds'`);
    expect((await call('POST', `/api/accounts/${id}/verification`)).status).toBe(200);
    expect(mails).toHaveLength(2);
    const [first, second] = mails as [SystemMail, SystemMail];
    await deliver(small.user, mail(first.messageId ?? '', first.subject, first.text));
    await until('verified', verified(id), 60_000);
    await deliver(small.user, mail(second.messageId ?? '', second.subject, second.text));
    await until('both deleted', async () => (await sizeOf(small.user, 'INBOX')) === 0, 60_000);
  }, 180_000);
});
