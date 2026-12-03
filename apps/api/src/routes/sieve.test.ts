import { encrypt } from '@plimail/core';
import { generateScript, readScript } from '@plimail/sieve';
import type { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountRow } from '../accounts/store.ts';
import { hashPassword } from '../auth/password.ts';
import { addUser, createPgliteDb, type PgliteDb } from '../calendar/testDb.ts';
import type { AppEnv } from '../env.ts';
import { createAccountSieve } from '../sieve/accountSieve.ts';
import { type FakeSieve, startFakeSieve } from '../sieve/fakeManageSieve.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import {
  filtersRevision,
  MAX_REDIRECTS_PER_FILTER,
  registerSieveRoutes,
  SIEVE_SESSIONS_PER_MINUTE,
} from './sieve.ts';

const ACCOUNT = '11111111-2222-4333-8444-555555555555';
const PASSWORD = 'correct horse battery';
const OAUTH = '11111111-2222-4333-8444-666666666666';
const POP = '11111111-2222-4333-8444-777777777777';

let pg: PgliteDb;
let userId: string;
let otherCookie: string;
let deps: TestDeps;
let app: Hono<AppEnv>;
let cookie: string;
let sieve: FakeSieve | null = null;

function accountRow(id: string, over: Partial<AccountRow> = {}): AccountRow {
  return {
    id,
    user_id: userId,
    name: 'Ann',
    sender_name: null,
    email_address: 'ann@example.org',
    color: '#000',
    icon: null,
    protocol: 'imap',
    imap_host: '127.0.0.1',
    imap_port: 143,
    imap_tls: false,
    imap_skip_tls_verify: false,
    smtp_host: 'smtp.example.org',
    smtp_port: 587,
    smtp_tls: 'starttls',
    auth_user: 'ann@example.org',
    auth_pass: encrypt('secret', TEST_ENCRYPTION_KEY) as string,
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
    ...over,
  };
}

beforeAll(async () => {
  pg = await createPgliteDb();
  userId = await addUser(pg.db, 'ann', { password_hash: await hashPassword(PASSWORD, 4) });
  await pg.db
    .insertInto('email_accounts')
    .values({ id: ACCOUNT, user_id: userId, name: 'Ann', email_address: 'ann@example.org' } as never)
    .execute();
  for (const [path, special] of [
    ['INBOX', null],
    ['Invoices', null],
    ['Trash', '\\Trash'],
  ] as const) {
    await pg.db
      .insertInto('folders')
      .values({ account_id: ACCOUNT, path, name: path, delimiter: '/', special_use: special } as never)
      .execute();
  }
});
afterAll(() => pg.close());

async function boot(fake: Parameters<typeof startFakeSieve>[0] = {}, port?: number) {
  await sieve?.close();
  sieve = await startFakeSieve(fake);
  deps = createTestDeps();
  deps.db = pg.db;
  deps.sieve = { port: port ?? sieve.port, timeoutMs: 2000 };
  const store = deps.mailAccounts.store;
  store.settings = { allowPrivateHosts: true, allowInsecureTls: true, allowNonstandardPorts: true };
  store.accounts.set(ACCOUNT, accountRow(ACCOUNT));
  store.accounts.set(OAUTH, accountRow(OAUTH, { oauth_provider: 'google', auth_pass: null }));
  store.accounts.set(POP, accountRow(POP, { protocol: 'pop3' }));
  deps.users.add(userId);
  app = createTestApp(deps, { routes: [registerSieveRoutes] }).app;
  cookie = await loginCookie(deps, { userId });
  const otherId = '99999999-2222-4333-8444-555555555555';
  deps.users.add(otherId);
  otherCookie = await loginCookie(deps, { userId: otherId });
  return sieve;
}

beforeEach(() => {
  vi.unstubAllEnvs();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await sieve?.close();
  sieve = null;
});

const call = (method: string, path: string, body?: unknown, as = cookie) =>
  app.request(`/api/sieve${path}`, {
    method,
    headers: { cookie: as, 'content-type': 'application/json', 'x-requested-with': 'test' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
// biome-ignore lint/suspicious/noExplicitAny: test helper
const json = async (res: Response): Promise<any> => res.json();

const writes = (s: FakeSieve) =>
  s.commands.filter((c) => ['PUTSCRIPT', 'SETACTIVE', 'DELETESCRIPT', 'RENAMESCRIPT'].includes(c));

const vacation = {
  enabled: true,
  subject: 'Away',
  body: 'Back on the 4th.',
  start: null,
  end: null,
  days: 3,
  addresses: [],
};

describe('GET /api/sieve/:accountId', () => {
  it("logs in on the account's IMAP host with its own login and describes the scripts", async () => {
    const s = await boot({ scripts: { roundcube: 'keep;' }, active: 'roundcube' });
    const res = await call('GET', `/${ACCOUNT}`);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      supported: true,
      implementation: 'Fake Sieve',
      extensions: ['fileinto', 'imap4flags', 'vacation', 'date', 'relational'],
      scripts: [{ name: 'roundcube', active: true }],
      active: 'roundcube',
      otherActive: 'roundcube',
      placement: 'inactive',
      canInclude: false,
      writable: true,
      plimail: {
        exists: false,
        managed: false,
        rules: [],
        vacation: null,
        content: null,
        filters: [],
        revision: filtersRevision([]),
      },
    });
    expect(s.logins).toEqual([{ user: 'ann@example.org', pass: 'secret' }]);
    expect(writes(s)).toEqual([]);
  });

  it('answers 404 for an unknown, foreign or POP3 account without connecting', async () => {
    const s = await boot();
    expect((await call('GET', `/${ACCOUNT}`, undefined, otherCookie)).status).toBe(404);
    expect((await call('GET', '/not-a-uuid')).status).toBe(404);
    expect((await call('GET', `/${POP}`)).status).toBe(404);
    expect(s.connections).toBe(0);
  });

  it('says why Sieve is unavailable, with no login: OAuth, plain text not allowed, nothing listening', async () => {
    const s = await boot();
    expect(await json(await call('GET', `/${OAUTH}`))).toEqual({ supported: false, reason: 'oauth' });
    deps.mailAccounts.store.settings.allowInsecureTls = false;
    deps.mailAccounts.policy.invalidate();
    expect(await json(await call('GET', `/${ACCOUNT}`))).toEqual({ supported: false, reason: 'no_starttls' });
    expect(s.logins).toEqual([]);
    await boot({}, 1);
    expect(await json(await call('GET', `/${ACCOUNT}`))).toEqual({ supported: false, reason: 'unreachable' });
  });

  it('refuses a private host unless the administrator allows it, before connecting', async () => {
    const s = await boot();
    deps.mailAccounts.store.settings.allowPrivateHosts = false;
    deps.mailAccounts.policy.invalidate();
    const res = await call('GET', `/${ACCOUNT}`);
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('sieve_host_refused');
    expect(s.connections).toBe(0);
  });

  it('does not log in again right after the server refused the stored password', async () => {
    const s = await boot({ pass: 'changed elsewhere' });
    for (let i = 0; i < 2; i++) {
      const res = await call('GET', `/${ACCOUNT}`);
      expect(res.status).toBe(502);
      expect((await json(res)).code).toBe('sieve_auth_failed');
    }
    expect(s.logins).toHaveLength(1);
  });

  it('limits the logins a user can cause per minute', async () => {
    await boot();
    for (let i = 0; i < SIEVE_SESSIONS_PER_MINUTE; i++) {
      expect((await call('GET', `/${OAUTH}`)).status).toBe(200);
    }
    const res = await call('GET', `/${ACCOUNT}`);
    expect(res.status).toBe(429);
    expect((await json(res)).code).toBe('rate_limited');
  });
});

describe('PUT /api/sieve/:accountId/rules', () => {
  const rules = [
    { field: 'subject', contains: 'invoice', action: 'move', folder: 'Invoices' },
    { field: 'from', contains: 'spam@', action: 'delete' },
  ];

  it("writes Plimail's section, checked before it is stored, and makes the script active", async () => {
    const s = await boot();
    const res = await call('PUT', `/${ACCOUNT}/rules`, { rules });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, warnings: null, active: 'plimail', placement: 'active' });
    const stored = s.scripts.get('plimail') ?? '';
    expect(stored).toContain('fileinto "Invoices";');
    expect(stored).toContain('fileinto "Trash";');
    expect(readScript(stored).status).toBe('managed');
    expect(s.active).toBe('plimail');
    expect(s.commands.indexOf('CHECKSCRIPT')).toBeLessThan(s.commands.indexOf('PUTSCRIPT'));
    const state = await json(await call('GET', `/${ACCOUNT}`));
    expect(state.plimail).toMatchObject({ exists: true, managed: true, rules, vacation: null });
  });

  it('refuses a folder the account does not have and an invalid rule, storing nothing', async () => {
    const s = await boot();
    const res = await call('PUT', `/${ACCOUNT}/rules`, {
      rules: [{ field: 'from', contains: 'x', action: 'move', folder: 'Nope' }],
    });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('unknown_folder');
    const bad = await call('PUT', `/${ACCOUNT}/rules`, {
      rules: [rules[0], { field: 'body', contains: 'x' }],
    });
    expect(bad.status).toBe(400);
    expect(await json(bad)).toMatchObject({ code: 'invalid_rule', index: 1 });
    expect(s.connections).toBe(0);
  });

  it('does not take over from another active script unless the user confirmed it', async () => {
    const s = await boot({ scripts: { roundcube: 'keep;' }, active: 'roundcube' });
    const refused = await call('PUT', `/${ACCOUNT}/rules`, { rules });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: 'other_active', active: 'roundcube' });
    expect(writes(s)).toEqual([]);
    expect((await call('PUT', `/${ACCOUNT}/rules`, { rules, activate: false })).status).toBe(200);
    expect(s.active).toBe('roundcube');
    expect((await call('PUT', `/${ACCOUNT}/rules`, { rules, replaceActive: true })).status).toBe(200);
    expect(s.active).toBe('plimail');
    expect(s.scripts.get('roundcube')).toBe('keep;');
  });

  it("includes Plimail's script in the user's active one when the server can, changing nothing else there", async () => {
    const own = 'require ["fileinto"];\r\n# mine\r\nkeep;\r\n';
    const s = await boot({
      scripts: { roundcube: own },
      active: 'roundcube',
      extensions: ['fileinto', 'imap4flags', 'vacation', 'include'],
    });
    const res = await call('PUT', `/${ACCOUNT}/rules`, { rules: [rules[0]] });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ ok: true, active: 'roundcube', placement: 'included' });
    const theirs = s.scripts.get('roundcube') ?? '';
    expect(theirs.startsWith('require ["fileinto"];\r\n')).toBe(true);
    expect(theirs).toContain('include :personal "plimail";');
    expect(theirs.endsWith('# mine\r\nkeep;\r\n')).toBe(true);
    expect(s.active).toBe('roundcube');
    const state = await json(await call('GET', `/${ACCOUNT}`));
    expect(state).toMatchObject({ active: 'roundcube', otherActive: null, placement: 'included' });
    expect(state.plimail).toMatchObject({ exists: true, managed: true, rules: [rules[0]] });
  });

  it('asks before replacing a Plimail script edited by hand', async () => {
    const s = await boot();
    expect((await call('PUT', `/${ACCOUNT}/rules`, { rules: [rules[0]] })).status).toBe(200);
    const written = s.scripts.get('plimail') ?? '';
    s.scripts.set('plimail', `${written}discard; # mine\r\n`);
    const state = await json(await call('GET', `/${ACCOUNT}`));
    expect(state.plimail.managed).toBe(false);
    const refused = await call('PUT', `/${ACCOUNT}/rules`, { rules });
    expect(refused.status).toBe(409);
    expect((await json(refused)).code).toBe('plimail_edited');
    expect(s.scripts.get('plimail')).toContain('discard; # mine');
    expect((await call('PUT', `/${ACCOUNT}/rules`, { rules, overwrite: true })).status).toBe(200);
    expect(readScript(s.scripts.get('plimail') ?? '').status).toBe('managed');
  });

  it("reads and replaces the old backend's script", async () => {
    // As the old backend's generator wrote it (backend/src/services/sieveScript.js).
    const old =
      '# Server filters written by Plimail. Edit them in Plimail: changes made here by hand\r\n# are replaced the next time the rules are saved there.\r\n# plimail-meta: eyJ2IjoxLCJydWxlcyI6W3siZmllbGQiOiJzdWJqZWN0IiwiY29udGFpbnMiOiJpbnZvaWNlIiwiYWN0aW9uIjoibW92ZSIsImZvbGRlciI6Ikludm9pY2VzIn1dLCJ2YWNhdGlvbiI6eyJlbmFibGVkIjp0cnVlLCJzdWJqZWN0IjoiQXdheSIsImJvZHkiOiJCYWNrIHNvb24uIiwic3RhcnQiOm51bGwsImVuZCI6bnVsbCwiZGF5cyI6MywiYWRkcmVzc2VzIjpbXX19\r\nrequire ["fileinto", "vacation"];\r\n\r\nvacation :days 3 :subject "Away" "Back soon.";\r\n\r\nif header :contains "subject" "invoice" {\r\n  fileinto "Invoices";\r\n  stop;\r\n}\r\n';
    const s = await boot({ scripts: { plimail: old }, active: 'plimail' });
    const state = await json(await call('GET', `/${ACCOUNT}`));
    expect(state.plimail).toMatchObject({ exists: true, managed: true, rules: [rules[0]] });
    expect((await call('PUT', `/${ACCOUNT}/vacation`, { vacation })).status).toBe(200);
    const stored = s.scripts.get('plimail') ?? '';
    expect(readScript(stored).status).toBe('managed');
    expect(stored).toContain('"Invoices"');
  });

  it('stores nothing the server refuses and passes its explanation on', async () => {
    const s = await boot({ invalid: () => 'line 3: unknown command' });
    const res = await call('PUT', `/${ACCOUNT}/rules`, { rules });
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({
      error: 'line 3: unknown command',
      code: 'sieve_rejected',
      serverCode: null,
    });
    expect(writes(s)).toEqual([]);
  });
});

describe('PUT /api/sieve/:accountId/filters', () => {
  const invoices = {
    name: 'Invoices',
    logic: 'all',
    conditions: [
      { field: 'subject', operator: 'contains', value: 'invoice' },
      { field: 'size', operator: 'under', value: '5m' },
    ],
    actions: [
      { type: 'fileinto', folder: 'Invoices' },
      { type: 'addflag', flag: '\\Seen' },
    ],
    stop: true,
  };
  const lists = {
    name: 'Lists',
    logic: 'any',
    conditions: [{ field: 'header', headerName: 'List-Id', operator: 'ends_with', value: '.example.org>' }],
    actions: [
      { type: 'addflag', flag: '\\Flagged' },
      { type: 'redirect', address: 'me@elsewhere.example', copy: true },
    ],
    stop: false,
    enabled: false,
  };
  const canonical = (r: Record<string, unknown>): Record<string, unknown> => ({
    ...r,
    conditions: (r.conditions as Array<Record<string, unknown>>).map((c) =>
      c.field === 'size'
        ? { ...c, value: String(c.value).toUpperCase() }
        : c.headerName
          ? { ...c, headerName: String(c.headerName).toLowerCase() }
          : c,
    ),
  });

  it('writes every filter, in order, on or off, and reads them back with a revision', async () => {
    const s = await boot({ extensions: ['fileinto', 'imap4flags', 'copy'] });
    const res = await call('PUT', `/${ACCOUNT}/filters`, {
      filters: [invoices, lists],
      currentPassword: PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, warnings: null, active: 'plimail', placement: 'active' });
    const stored = s.scripts.get('plimail') ?? '';
    expect(stored).toContain('size :under 5M');
    expect(stored).toContain('if allof (false, anyof (header :matches "list-id" "*.example.org>")) {');
    expect(stored).toContain('redirect :copy "me@elsewhere.example";');
    expect(readScript(stored).status).toBe('managed');
    const state = await json(await call('GET', `/${ACCOUNT}`));
    // flags move before fileinto, so the filed copy is marked read
    const filters = [
      { ...canonical(invoices), actions: [invoices.actions[1], invoices.actions[0]] },
      canonical(lists),
    ];
    expect(state.plimail).toMatchObject({
      exists: true,
      filters,
      revision: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    // the old screen cannot show them: it gets the raw editor, and the full list here
    expect(state.plimail.managed).toBe(false);

    // reordered, one removed: the revision read just before is accepted
    const again = await call('PUT', `/${ACCOUNT}/filters`, {
      filters: [{ ...lists, enabled: true }],
      revision: state.plimail.revision,
    });
    expect(again.status).toBe(200);
    const { enabled: _, ...on } = canonical(lists);
    expect(readScript(s.scripts.get('plimail') ?? '').filters?.rules).toEqual([on]);
  });

  it('keeps the out-of-office reply the Répondeur page wrote', async () => {
    const s = await boot();
    expect((await call('PUT', `/${ACCOUNT}/vacation`, { vacation })).status).toBe(200);
    expect((await call('PUT', `/${ACCOUNT}/filters`, { filters: [invoices] })).status).toBe(200);
    const read = readScript(s.scripts.get('plimail') ?? '');
    expect(read.filters?.vacation).toMatchObject({ enabled: true, body: 'Back on the 4th.', days: 3 });
    expect((await call('PUT', `/${ACCOUNT}/filters`, { filters: [] })).status).toBe(200);
    expect(readScript(s.scripts.get('plimail') ?? '').filters).toMatchObject({
      rules: [],
      vacation: { enabled: true, body: 'Back on the 4th.' },
    });
  });

  it('refuses a save over filters that changed since they were loaded', async () => {
    const s = await boot();
    const first = await json(await call('GET', `/${ACCOUNT}`));
    expect((await call('PUT', `/${ACCOUNT}/filters`, { filters: [invoices] })).status).toBe(200);
    const before = s.scripts.get('plimail');
    const res = await call('PUT', `/${ACCOUNT}/filters`, { filters: [], revision: first.plimail.revision });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('stale');
    expect(s.scripts.get('plimail')).toBe(before);
  });

  it('never rewrites a script edited by hand, even when asked to overwrite', async () => {
    const s = await boot();
    expect((await call('PUT', `/${ACCOUNT}/filters`, { filters: [invoices] })).status).toBe(200);
    const edited = `${s.scripts.get('plimail') ?? ''}keep; # mine\r\n`;
    s.scripts.set('plimail', edited);
    const state = await json(await call('GET', `/${ACCOUNT}`));
    expect(state.plimail).toMatchObject({ exists: true, managed: false, filters: null, content: edited });
    expect(state.plimail.revision).toBeUndefined();
    const res = await call('PUT', `/${ACCOUNT}/filters`, { filters: [], overwrite: true });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('plimail_edited');
    expect(s.scripts.get('plimail')).toBe(edited);
  });

  it("leaves the user's own active script alone unless the user confirmed replacing it", async () => {
    const s = await boot({ scripts: { roundcube: 'keep;' }, active: 'roundcube' });
    const refused = await call('PUT', `/${ACCOUNT}/filters`, { filters: [invoices] });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: 'other_active', active: 'roundcube' });
    expect(writes(s)).toEqual([]);
    expect((await call('PUT', `/${ACCOUNT}/filters`, { filters: [invoices], activate: false })).status).toBe(
      200,
    );
    expect(s.active).toBe('roundcube');
    expect(s.scripts.get('roundcube')).toBe('keep;');
  });

  it('refuses invalid filters, a redirect back to the mailbox and unknown folders, without connecting', async () => {
    await pg.db
      .insertInto('account_aliases')
      .values({ account_id: ACCOUNT, name: 'Ann', email: 'Hello@Ann.example' } as never)
      .execute();
    const s = await boot();
    const cases: Array<[unknown, string, number | undefined]> = [
      [{ filters: 'x' }, 'invalid_rule', undefined],
      [{ filters: [invoices, { ...invoices, conditions: [] }] }, 'invalid_rule', 1],
      [
        { filters: [{ ...invoices, conditions: [{ field: 'size', operator: 'contains', value: '1K' }] }] },
        'invalid_rule',
        0,
      ],
      [
        {
          filters: [{ ...lists, actions: [{ type: 'redirect', address: 'ANN@example.org', copy: false }] }],
        },
        'redirect_loop',
        0,
      ],
      [
        {
          filters: [
            { ...lists, actions: [{ type: 'redirect', address: 'ann+lists@example.org', copy: true }] },
          ],
        },
        'redirect_loop',
        0,
      ],
      [
        {
          filters: [
            { ...lists, actions: [{ type: 'redirect', address: 'hello+x@ann.example', copy: true }] },
          ],
        },
        'redirect_loop',
        0,
      ],
      [
        {
          filters: [
            invoices,
            {
              ...lists,
              actions: Array.from({ length: MAX_REDIRECTS_PER_FILTER + 1 }, (_, i) => ({
                type: 'redirect',
                address: `r${i}@elsewhere.example`,
                copy: true,
              })),
            },
          ],
        },
        'too_many_redirects',
        1,
      ],
      [{ filters: [{ ...invoices, actions: [{ type: 'fileinto', folder: 'Nope' }] }] }, 'unknown_folder', 0],
    ];
    for (const [body, code, index] of cases) {
      const res = await call('PUT', `/${ACCOUNT}/filters`, body);
      expect(res.status, code).toBe(400);
      const out = await json(res);
      expect(out.code).toBe(code);
      expect(out.index).toBe(index);
    }
    expect(s.connections).toBe(0);
  });

  it("answers 404 for another user's account, without connecting", async () => {
    const s = await boot();
    const res = await call('PUT', `/${ACCOUNT}/filters`, { filters: [invoices] }, otherCookie);
    expect(res.status).toBe(404);
    expect((await call('PUT', `/${POP}/filters`, { filters: [] })).status).toBe(404);
    expect(s.connections).toBe(0);
  });

  it('refuses an extension the server lacks and passes on a script it rejects, storing nothing', async () => {
    const s = await boot({ extensions: ['fileinto'] });
    const res = await call('PUT', `/${ACCOUNT}/filters`, { filters: [invoices] });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('extension_missing');
    expect(writes(s)).toEqual([]);
    const t = await boot({ invalid: () => 'line 9: size too large' });
    const rejected = await call('PUT', `/${ACCOUNT}/filters`, { filters: [invoices] });
    expect(rejected.status).toBe(422);
    expect(writes(t)).toEqual([]);
  });

  it('answers 400 for an OAuth account, which has no password for ManageSieve', async () => {
    await boot();
    const res = await call('PUT', `/${OAUTH}/filters`, { filters: [] });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('sieve_oauth_unsupported');
  });
});

describe('forwarding to a new address (re-authentication)', () => {
  const forward = (address: string) => ({
    name: 'Fwd',
    logic: 'all',
    conditions: [{ field: 'subject', operator: 'contains', value: 'x' }],
    actions: [{ type: 'redirect', address, copy: true }],
    stop: false,
  });
  const events = () =>
    pg.db
      .selectFrom('auth_events')
      .select(['event_type', 'success'])
      .where('user_id', '=', userId)
      .where('event_type', '=', 'mail_forward_added')
      .execute();
  async function eventCount(n: number) {
    for (let i = 0; i < 50 && (await events()).length < n; i++) await new Promise((r) => setTimeout(r, 20));
    return (await events()).length;
  }

  it('asks for the password before a new target, on filters, rules and raw scripts, writing nothing', async () => {
    const s = await boot({ extensions: ['fileinto', 'imap4flags', 'copy'] });
    const before = (await events()).length;
    const filters = await call('PUT', `/${ACCOUNT}/filters`, { filters: [forward('x@evil.example')] });
    expect(filters.status).toBe(403);
    expect((await json(filters)).code).toBe('reauth_required');
    const rules = await call('PUT', `/${ACCOUNT}/rules`, {
      rules: [{ field: 'from', contains: 'x', action: 'redirect', address: 'x@evil.example' }],
    });
    expect([rules.status, (await json(rules)).code]).toEqual([403, 'reauth_required']);
    const raw = await call('PUT', `/${ACCOUNT}/scripts/mine`, {
      content: 'require "copy";\n# redirect "no@comment.example";\nredirect :copy "x@evil.example";\n',
    });
    expect([raw.status, (await json(raw)).code]).toEqual([403, 'reauth_required']);
    const wrong = await call('PUT', `/${ACCOUNT}/filters`, {
      filters: [forward('x@evil.example')],
      currentPassword: 'nope',
    });
    expect([wrong.status, (await json(wrong)).code]).toEqual([403, 'wrong_password']);
    expect(writes(s)).toEqual([]);
    expect(await eventCount(before)).toBe(before);
  });

  it('takes the password once, logs the target, and does not ask again for a target already there', async () => {
    const s = await boot({ extensions: ['fileinto', 'imap4flags', 'copy'] });
    const before = (await events()).length;
    const ok = await call('PUT', `/${ACCOUNT}/filters`, {
      filters: [forward('x@out.example')],
      currentPassword: PASSWORD,
    });
    expect(ok.status).toBe(200);
    expect(await eventCount(before + 1)).toBe(before + 1);
    // a new session without a recent sign-in: the same target needs nothing, a new one does
    cookie = await loginCookie(deps, { userId });
    const same = await call('PUT', `/${ACCOUNT}/filters`, {
      filters: [forward('X+tag@out.example'), invoicesLike],
    });
    expect(same.status).toBe(200);
    const other = await call('PUT', `/${ACCOUNT}/filters`, { filters: [forward('y@out.example')] });
    expect(other.status).toBe(403);
    // a raw script that keeps the same redirect needs nothing either
    s.scripts.set('mine', 'redirect "z@out.example";');
    const raw = await call('PUT', `/${ACCOUNT}/scripts/mine`, {
      content: 'redirect "z@out.example";\nkeep;\n',
      overwrite: true,
    });
    expect(raw.status).toBe(200);
    expect(await eventCount(before + 1)).toBe(before + 1);
  });

  it('needs no password for the own address of another account of the user, nor after a recent sign-in', async () => {
    await boot({ extensions: ['fileinto', 'imap4flags', 'copy'] });
    await pg.db
      .insertInto('email_accounts')
      .values({
        id: '11111111-2222-4333-8444-888888888888',
        user_id: userId,
        name: 'Other',
        email_address: 'ann@other.example',
      } as never)
      .execute();
    expect(
      (await call('PUT', `/${ACCOUNT}/filters`, { filters: [forward('ann+in@other.example')] })).status,
    ).toBe(200);
    cookie = await loginCookie(deps, { userId, reauthAt: Date.now() });
    expect((await call('PUT', `/${ACCOUNT}/filters`, { filters: [forward('new@out.example')] })).status).toBe(
      200,
    );
  });

  it('lets a filter that is off point at a folder that is gone', async () => {
    await boot({ extensions: ['fileinto', 'imap4flags', 'copy'] });
    const off = { ...invoicesLike, actions: [{ type: 'fileinto', folder: 'Gone' }], enabled: false };
    expect((await call('PUT', `/${ACCOUNT}/filters`, { filters: [off] })).status).toBe(200);
    const on = await call('PUT', `/${ACCOUNT}/filters`, { filters: [{ ...off, enabled: true }] });
    expect((await json(on)).code).toBe('unknown_folder');
  });
});

const invoicesLike = {
  name: 'Invoices',
  logic: 'all',
  conditions: [{ field: 'subject', operator: 'contains', value: 'invoice' }],
  actions: [{ type: 'fileinto', folder: 'Invoices' }],
  stop: true,
};

describe('PUT /api/sieve/:accountId/vacation', () => {
  it('writes the reply next to the rules already stored, and turns it off without losing its text', async () => {
    const s = await boot();
    const rule = { field: 'subject', contains: 'invoice', action: 'move', folder: 'Invoices' };
    await call('PUT', `/${ACCOUNT}/rules`, { rules: [rule] });
    expect((await call('PUT', `/${ACCOUNT}/vacation`, { vacation })).status).toBe(200);
    const stored = s.scripts.get('plimail') ?? '';
    expect(stored).toContain('vacation :days 3 :subject "Away" "Back on the 4th.";');
    expect(stored).toContain('fileinto "Invoices";');
    expect(
      (await call('PUT', `/${ACCOUNT}/vacation`, { vacation: { ...vacation, enabled: false } })).status,
    ).toBe(200);
    expect(readScript(s.scripts.get('plimail') ?? '').filters?.vacation?.enabled).toBe(false);
    const state = await json(await call('GET', `/${ACCOUNT}`));
    expect(state.plimail.rules).toEqual([rule]);
    expect(state.plimail.vacation).toMatchObject({ enabled: false, body: 'Back on the 4th.' });
  });

  it('refuses a reply the server cannot send, and an invalid one, storing nothing', async () => {
    const s = await boot({ extensions: ['fileinto'] });
    const res = await call('PUT', `/${ACCOUNT}/vacation`, { vacation });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('extension_missing');
    const bad = await call('PUT', `/${ACCOUNT}/vacation`, { vacation: { ...vacation, days: 99 } });
    expect(bad.status).toBe(400);
    expect((await json(bad)).code).toBe('invalid_vacation');
    expect(writes(s)).toEqual([]);
  });
});

describe('flags that are not booleans (as the old router)', () => {
  const rule = { field: 'subject', contains: 'invoice', action: 'move', folder: 'Invoices' };

  it('reads null as false and any truthy value as true, never a 400', async () => {
    const s = await boot({ scripts: { roundcube: 'keep;' }, active: 'roundcube' });
    const off = await call('PUT', `/${ACCOUNT}/rules`, { rules: [rule], activate: null });
    expect(off.status).toBe(200);
    expect(s.active).toBe('roundcube');
    const on = await call('PUT', `/${ACCOUNT}/vacation`, {
      vacation,
      activate: 1,
      replaceActive: 'yes',
      overwrite: 0,
    });
    expect([on.status, (await json(on)).active]).toEqual([200, 'plimail']);
    expect(s.active).toBe('plimail');
    const raw = await call('PUT', `/${ACCOUNT}/scripts/mine`, {
      content: 'keep;',
      activate: 'no',
      replaceActive: 'y',
    });
    expect(raw.status).toBe(200);
    expect(s.active).toBe('mine');
    const set = await call('POST', `/${ACCOUNT}/active`, { name: 'roundcube', replaceActive: null });
    expect(set.status).toBe(409);
  });

  it('reads a falsy non-string date as no date', async () => {
    await boot();
    const res = await call('PUT', `/${ACCOUNT}/vacation`, {
      vacation: { ...vacation, start: 0, end: false },
    });
    expect(res.status).toBe(200);
    const state = await json(await call('GET', `/${ACCOUNT}`));
    expect(state.plimail.vacation).toMatchObject({ start: null, end: null });
  });

  it('still refuses a reply sent as a list (intended: the old one stored an empty reply)', async () => {
    const s = await boot();
    const res = await call('PUT', `/${ACCOUNT}/vacation`, { vacation: [] });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: 'Invalid out-of-office reply', code: 'invalid_vacation' });
    expect(s.connections).toBe(0);
  });
});

describe('raw scripts', () => {
  it('overwrites a script Plimail did not write only once confirmed, with CRLF line ends', async () => {
    const s = await boot({ scripts: { roundcube: 'keep;' } });
    const refused = await call('PUT', `/${ACCOUNT}/scripts/roundcube`, { content: 'discard;\n' });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: 'not_plimail', name: 'roundcube' });
    expect(s.scripts.get('roundcube')).toBe('keep;');
    const res = await call('PUT', `/${ACCOUNT}/scripts/roundcube`, {
      content: 'discard;\n',
      overwrite: true,
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, warnings: null, active: null });
    expect(s.scripts.get('roundcube')).toBe('discard;\r\n');
  });

  it('reads a script, and checks one without storing it', async () => {
    const s = await boot({ scripts: { 'my rules': 'keep;' } });
    expect(await json(await call('GET', `/${ACCOUNT}/scripts/my%20rules`))).toEqual({
      name: 'my rules',
      content: 'keep;',
    });
    const missing = await call('GET', `/${ACCOUNT}/scripts/none`);
    expect(missing.status).toBe(422);
    expect(await json(missing)).toMatchObject({ code: 'sieve_rejected', serverCode: 'NONEXISTENT' });
    expect(await json(await call('POST', `/${ACCOUNT}/check`, { content: 'keep;' }))).toEqual({
      warnings: null,
    });
    expect((await call('POST', `/${ACCOUNT}/check`, { content: 'syntax-error' })).status).toBe(422);
    expect((await call('POST', `/${ACCOUNT}/check`, {})).status).toBe(400);
    expect(writes(s)).toEqual([]);
  });

  it('deactivates its own script freely, and another one only once confirmed', async () => {
    const s = await boot({ scripts: { roundcube: 'keep;', plimail: '' }, active: 'roundcube' });
    expect((await call('POST', `/${ACCOUNT}/active`, { name: null })).status).toBe(409);
    expect(s.active).toBe('roundcube');
    expect((await call('POST', `/${ACCOUNT}/active`, { name: 'nope', replaceActive: true })).status).toBe(
      404,
    );
    const res = await call('POST', `/${ACCOUNT}/active`, { name: 'plimail', replaceActive: true });
    expect(await json(res)).toEqual({ ok: true, active: 'plimail' });
    expect(s.active).toBe('plimail');
    expect((await call('POST', `/${ACCOUNT}/active`, { name: null })).status).toBe(200);
    expect(s.active).toBeNull();
  });
});

describe('script writes switched off (shadow run)', () => {
  for (const [name, value] of [
    ['IMAP_READ_ONLY', '1'],
    ['SIEVE_READ_ONLY', 'true'],
  ] as const) {
    it(`${name}: every write answers 503 without connecting, reads still work`, async () => {
      const s = await boot({ scripts: { plimail: 'keep;' }, active: 'plimail' });
      vi.stubEnv(name, value);
      const attempts: Array<[string, string, unknown]> = [
        ['PUT', `/${ACCOUNT}/rules`, { rules: [] }],
        ['PUT', `/${ACCOUNT}/filters`, { filters: [] }],
        ['PUT', `/${ACCOUNT}/vacation`, { vacation }],
        ['PUT', `/${ACCOUNT}/scripts/plimail`, { content: 'discard;' }],
        ['POST', `/${ACCOUNT}/active`, { name: null }],
      ];
      for (const [method, path, body] of attempts) {
        const res = await call(method, path, body);
        expect(res.status, path).toBe(503);
        expect((await json(res)).code).toBe('sieve_read_only');
      }
      expect(s.connections).toBe(0);
      expect(await json(await call('GET', `/${ACCOUNT}`))).toMatchObject({
        supported: true,
        writable: false,
      });
      expect((await call('POST', `/${ACCOUNT}/check`, { content: 'keep;' })).status).toBe(200);
      expect(writes(s)).toEqual([]);
      expect(s.scripts.get('plimail')).toBe('keep;');
      expect(s.active).toBe('plimail');
    });
  }

  it('the session itself refuses PUTSCRIPT and SETACTIVE while writes are off', async () => {
    const s = await boot();
    const account = createAccountSieve({
      encryptionKey: TEST_ENCRYPTION_KEY,
      log: deps.log,
      settings: async () => ({
        allowPrivateHosts: true,
        allowInsecureTls: true,
        allowNonstandardPorts: false,
      }),
      resolveHost: async () => [],
      connect: { port: s.port, timeoutMs: 2000 },
      readOnly: () => true,
    });
    const row = accountRow(ACCOUNT);
    const content = generateScript({ rules: [], vacation: null }, { extensions: [] });
    await expect(account.run(row, (session) => session.putScript('plimail', content))).rejects.toMatchObject({
      code: 'sieve_read_only',
    });
    await expect(account.run(row, (session) => session.setActive(null))).rejects.toMatchObject({
      code: 'sieve_read_only',
    });
    expect(writes(s)).toEqual([]);
    expect(s.logins).toHaveLength(2);
  });
});

describe('order of the first checks (as the old backend)', () => {
  it('answers 404 for an :accountId that is not a UUID before looking at name, content or rules', async () => {
    const s = await boot();
    const attempts: Array<[string, string, unknown]> = [
      ['GET', '/nope/scripts/%01', undefined],
      ['POST', '/nope/check', {}],
      ['PUT', '/nope/rules', {}],
      ['PUT', '/nope/rules', { rules: [{ field: 'body' }] }],
      ['PUT', '/nope/filters', { filters: [{ conditions: [] }] }],
      ['PUT', '/nope/vacation', { vacation: { ...vacation, days: 99 } }],
      ['PUT', '/nope/scripts/%01', {}],
      ['POST', '/nope/active', { name: '' }],
    ];
    for (const [method, path, body] of attempts) {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await json(res)).toEqual({ error: 'Not found' });
    }
    expect(s.connections).toBe(0);
  });

  it('checks the script name before the content of a raw save', async () => {
    await boot();
    const res = await call('PUT', `/${ACCOUNT}/scripts/%01`, {});
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: 'Invalid script name' });
    const noContent = await call('PUT', `/${ACCOUNT}/scripts/mine`, {});
    expect(await json(noContent)).toEqual({ error: 'Script content is required' });
  });

  it('answers 503 while writes are off even when the body is malformed', async () => {
    const s = await boot();
    vi.stubEnv('SIEVE_READ_ONLY', '1');
    for (const [method, path] of [
      ['PUT', `/${ACCOUNT}/rules`],
      ['PUT', `/${ACCOUNT}/filters`],
      ['PUT', `/${ACCOUNT}/vacation`],
      ['PUT', `/${ACCOUNT}/scripts/mine`],
      ['POST', `/${ACCOUNT}/active`],
    ] as const) {
      const res = await call(method, path, { activate: 'maybe', name: 5 });
      expect(res.status, path).toBe(503);
      expect((await json(res)).code).toBe('sieve_read_only');
    }
    expect(s.connections).toBe(0);
  });

  it('refuses an out-of-office subject over 200 characters', async () => {
    const s = await boot();
    const long = await call('PUT', `/${ACCOUNT}/vacation`, {
      vacation: { ...vacation, subject: 'a'.repeat(201) },
    });
    expect(long.status).toBe(400);
    expect(await json(long)).toMatchObject({ error: 'Invalid subject', code: 'invalid_vacation' });
    expect(s.connections).toBe(0);
    const ok = await call('PUT', `/${ACCOUNT}/vacation`, {
      vacation: { ...vacation, subject: 'a'.repeat(200) },
    });
    expect(ok.status).toBe(200);
  });
});
