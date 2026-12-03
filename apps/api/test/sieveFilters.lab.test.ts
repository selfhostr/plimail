// Server filters end to end on the lab (specs/api/sieve.md#sievesavefilters): the API route writes Plimail's
// script on the lab Dovecot's ManageSieve, next to the user's own active script, and mail delivered over LMTP is
// filed by it. Needs `pnpm lab:up` (Dovecot Pigeonhole: ManageSieve 4190, LMTP 2424, IMAP 1143). The database is
// a PGlite, so no lab Postgres is needed. Each run has its own lab mailbox (labUser).
import { encrypt } from '@plimail/core';
import { connect, deliver, lab, labUser, messageCount } from '@plimail/lab';
import { withManageSieve } from '@plimail/sieve';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AccountRow } from '../src/accounts/store.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../src/calendar/testDb.ts';
import type { AppEnv } from '../src/env.ts';
import { registerSieveRoutes } from '../src/routes/sieve.ts';
import { createTestApp, createTestDeps, loginCookie, TEST_ENCRYPTION_KEY } from '../src/testing.ts';

const ACCOUNT = '21111111-2222-4333-8444-555555555555';
const box = labUser('sievefilters');
const run = box.user.split('-').at(-1) ?? 'x';
const FILED = 'Filtered';
const BIG = 'Big';
const MINE = 'Mine';
const COPIES = 'Copies';
const MINE_SCRIPT = [
  'require ["fileinto"];',
  '# hand written',
  'if header :contains "subject" "[mine]" {',
  `  fileinto "${MINE}";`,
  '  stop;',
  '}',
  '',
].join('\r\n');

const sieveOpts = {
  host: lab.host,
  port: lab.managesieve.port,
  user: box.user,
  pass: lab.password,
  policy: { allowPrivateHosts: true, allowInsecureTls: true },
  timeoutMs: 5000,
};

let pg: PgliteDb;
let app: Hono<AppEnv>;
let cookie: string;
let imap: Awaited<ReturnType<typeof connect>>;

function accountRow(userId: string): AccountRow {
  return {
    id: ACCOUNT,
    user_id: userId,
    name: 'Lab',
    sender_name: null,
    email_address: `${box.user}@lab.test`,
    color: '#000',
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
    oauth_provider: null,
    oauth_tenant_id: null,
    oauth_public_client: false,
    enabled: true,
    include_in_unified_inbox: true,
    notifications_muted: false,
    notification_folders: ['INBOX'],
    last_sync: null,
    sync_error: null,
    sync_error_code: null,
    sort_order: 0,
    folder_mappings: {},
    signature: null,
    signature_id: null,
    signature_enabled: false,
    created_at: new Date(),
    categorization_enabled: false,
    auto_cc_addresses: [],
    auto_bcc_addresses: [],
  };
}

const call = (method: string, path: string, body?: unknown) =>
  app.request(`/api/sieve/${ACCOUNT}${path}`, {
    method,
    headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'test' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

// biome-ignore lint/suspicious/noExplicitAny: test helper
const json = async (res: Response): Promise<any> => res.json();

const mail = (subject: string, padding = '') =>
  `From: someone@ext.test\r\nTo: ${box.user}@lab.test\r\nSubject: ${subject}\r\nMessage-ID: <${Math.random().toString(36).slice(2)}@ext.test>\r\n\r\nHello.\r\n${padding}`;

async function seenInLast(path: string): Promise<boolean> {
  const lock = await imap.getMailboxLock(path);
  try {
    const msg = await imap.fetchOne('*', { flags: true });
    return !!msg && (msg.flags ?? new Set()).has('\\Seen');
  } finally {
    lock.release();
    await imap.mailboxClose();
  }
}

beforeAll(async () => {
  pg = await createPgliteDb();
  const userId = await addUser(pg.db, 'lab');
  await pg.db
    .insertInto('email_accounts')
    .values({ id: ACCOUNT, user_id: userId, name: 'Lab', email_address: `${box.user}@lab.test` } as never)
    .execute();
  for (const path of ['INBOX', FILED, BIG, MINE, COPIES]) {
    await pg.db
      .insertInto('folders')
      .values({ account_id: ACCOUNT, path, name: path, delimiter: '/', special_use: null } as never)
      .execute();
  }
  const deps = createTestDeps();
  deps.db = pg.db;
  deps.sieve = { port: lab.managesieve.port, timeoutMs: 5000 };
  deps.mailAccounts.store.settings = {
    allowPrivateHosts: true,
    allowInsecureTls: true,
    allowNonstandardPorts: true,
  };
  deps.mailAccounts.store.accounts.set(ACCOUNT, accountRow(userId));
  deps.users.add(userId);
  app = createTestApp(deps, { routes: [registerSieveRoutes] }).app;
  cookie = await loginCookie(deps, { userId });

  imap = await connect({ user: box.user });
  for (const path of [FILED, BIG, MINE, COPIES]) await imap.mailboxCreate(path);
  // the user's own script, active before Plimail writes anything
  await withManageSieve(sieveOpts, async (s) => {
    await s.putScript('mine', MINE_SCRIPT);
    await s.setActive('mine');
  });
}, 60_000);

afterAll(async () => {
  await withManageSieve(sieveOpts, async (s) => {
    await s.setActive(null);
    for (const { name } of await s.listScripts()) await s.deleteScript(name);
  }).catch(() => {});
  await imap?.logout().catch(() => {});
  await box.dispose();
  await pg?.close();
});

describe('server filters through the API (lab)', () => {
  it('writes the filters, includes them in the user script, and Dovecot files delivered mail by them', async () => {
    const status = await json(await call('GET', ''));
    expect(status).toMatchObject({ supported: true, active: 'mine', writable: true, canInclude: true });
    expect(status.plimail).toMatchObject({ exists: false, filters: [] });

    const filters = [
      {
        name: 'Lab',
        logic: 'all',
        conditions: [{ field: 'subject', operator: 'contains', value: `[lab-${run}]` }],
        actions: [
          { type: 'fileinto', folder: FILED },
          { type: 'addflag', flag: '\\Seen' },
        ],
        stop: true,
      },
      {
        name: 'Off',
        logic: 'all',
        conditions: [{ field: 'subject', operator: 'contains', value: `[off-${run}]` }],
        actions: [{ type: 'discard' }],
        stop: true,
        enabled: false,
      },
      {
        name: 'Big',
        logic: 'any',
        conditions: [{ field: 'size', operator: 'over', value: '50K' }],
        actions: [{ type: 'fileinto', folder: BIG }],
        stop: true,
      },
    ];
    const res = await call('PUT', '/filters', { filters, revision: status.plimail.revision });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ ok: true, active: 'mine', placement: 'included' });

    const after = await json(await call('GET', ''));
    // the flag goes before fileinto, so the filed copy is marked read
    const [first, ...rest] = filters;
    expect(after.plimail.filters).toEqual([
      {
        ...first,
        actions: [
          { type: 'addflag', flag: '\\Seen' },
          { type: 'fileinto', folder: FILED },
        ],
      },
      ...rest,
    ]);
    expect(after).toMatchObject({ active: 'mine', placement: 'included', otherActive: null });
    // the user's script got one include line and nothing else
    await withManageSieve(sieveOpts, async (s) => {
      const mine = await s.getScript('mine');
      expect(mine).toContain('include :personal "plimail";');
      expect(mine.endsWith(MINE_SCRIPT.slice(MINE_SCRIPT.indexOf('# hand written')))).toBe(true);
    });

    const inbox = await messageCount(imap, 'INBOX');
    expect(await deliver(box.user, mail(`[lab-${run}] hello`))).toMatch(/^250 /);
    expect(await messageCount(imap, FILED)).toBe(1);
    expect(await seenInLast(FILED)).toBe(true);
    // the filter that is off does not discard
    await deliver(box.user, mail(`[off-${run}] kept`));
    expect(await messageCount(imap, 'INBOX')).toBe(inbox + 1);
    // the size condition
    await deliver(box.user, mail('large', `${'x'.repeat(76)}\r\n`.repeat(1000)));
    expect(await messageCount(imap, BIG)).toBe(1);
    // the user's own rule still runs
    await deliver(box.user, mail('[mine] own'));
    expect(await messageCount(imap, MINE)).toBe(1);
    expect(await messageCount(imap, 'INBOX')).toBe(inbox + 1);
  });

  it('turns a filter off, keeps a reply written by the Répondeur page, and refuses a stale save', async () => {
    const reply = {
      enabled: true,
      subject: 'Away',
      body: 'Back soon.',
      start: '2030-01-01',
      end: '2030-01-02',
      days: 3,
      addresses: [],
    };
    expect((await call('PUT', '/vacation', { vacation: reply })).status).toBe(200);
    const status = await json(await call('GET', ''));
    const [lab0, off, big] = status.plimail.filters;
    const res = await call('PUT', '/filters', {
      filters: [big, { ...lab0, enabled: false }, off],
      revision: status.plimail.revision,
    });
    expect(res.status).toBe(200);
    const after = await json(await call('GET', ''));
    expect(after.plimail.filters.map((f: { name: string }) => f.name)).toEqual(['Big', 'Lab', 'Off']);
    expect(after.plimail.vacation).toMatchObject({ enabled: true, body: 'Back soon.', start: '2030-01-01' });
    const inbox = await messageCount(imap, 'INBOX');
    await deliver(box.user, mail(`[lab-${run}] now off`));
    expect(await messageCount(imap, FILED)).toBe(1);
    expect(await messageCount(imap, 'INBOX')).toBe(inbox + 1);

    const stale = await call('PUT', '/filters', { filters: [], revision: status.plimail.revision });
    expect(stale.status).toBe(409);
    expect((await json(stale)).code).toBe('stale');
  });

  it('flags only the copy a filter files: a later filter files an unread copy', async () => {
    const status = await json(await call('GET', ''));
    const tag = `[leak-${run}]`;
    const filters = [
      {
        name: 'Read copy',
        logic: 'all',
        conditions: [{ field: 'subject', operator: 'contains', value: tag }],
        actions: [
          { type: 'fileinto', folder: FILED },
          { type: 'addflag', flag: '\\Seen' },
        ],
        stop: false,
      },
      {
        name: 'Plain copy',
        logic: 'all',
        conditions: [{ field: 'subject', operator: 'contains', value: tag }],
        actions: [{ type: 'fileinto', folder: COPIES }],
        stop: true,
      },
    ];
    const res = await call('PUT', '/filters', { filters, revision: status.plimail.revision });
    expect(res.status).toBe(200);
    await withManageSieve(sieveOpts, async (s) => {
      expect(await s.getScript('plimail')).toContain(`fileinto :flags ["\\\\Seen"] "${FILED}";`);
    });
    const filed = await messageCount(imap, FILED);
    await deliver(box.user, mail(`${tag} twice`));
    expect(await messageCount(imap, FILED)).toBe(filed + 1);
    expect(await seenInLast(FILED)).toBe(true);
    expect(await messageCount(imap, COPIES)).toBe(1);
    expect(await seenInLast(COPIES)).toBe(false);
  });

  it('shows a Plimail script edited by hand read only and never rewrites it', async () => {
    let edited = '';
    await withManageSieve(sieveOpts, async (s) => {
      edited = `${await s.getScript('plimail')}# my note\r\n`;
      await s.putScript('plimail', edited);
    });
    const status = await json(await call('GET', ''));
    expect(status.plimail).toMatchObject({ exists: true, filters: null, content: edited });
    const res = await call('PUT', '/filters', { filters: [] });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('plimail_edited');
    await withManageSieve(sieveOpts, async (s) => {
      expect(await s.getScript('plimail')).toBe(edited);
    });
  });
});
