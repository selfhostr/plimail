import { connect, deliver } from '@plimail/lab';
import type { ContractEnv } from './env.ts';
import type { Ctx } from './fixtures/types.ts';
import { HttpClient, type HttpResponse } from './http.ts';
import { SEED_KEYS, type SeedKey, seedDate, seedMessageId, seedMessages } from './seed.ts';
import { describeBody } from './validate.ts';

function fail(step: string, response: HttpResponse): never {
  throw new Error(`bootstrap: ${step} answered ${response.status}: ${describeBody(response.body)}`);
}

type UserBody = { user?: { id?: string | number; isAdmin?: boolean } };

/** Signs in as the admin, or registers it: the first user of a fresh backend becomes its admin. */
async function signIn(http: HttpClient, env: ContractEnv): Promise<string | number> {
  const credentials = { username: env.adminUser, password: env.adminPassword };
  let response = await http.post('/api/auth/login', credentials);
  if (response.status === 401) {
    response = await http.post('/api/auth/register', {
      ...credentials,
      // The backend is started with SETUP_CODE (e2e/README.md); the old one ignores it.
      setupCode: process.env.SETUP_CODE ?? 'lab-setup-code',
    });
    if (response.status !== 200) fail('register of the first user (is this backend fresh?)', response);
  } else if (response.status !== 200) {
    fail('login', response);
  }
  const { user } = response.body as UserBody;
  if (user?.id === undefined) fail('sign-in (a second factor is required?)', response);
  if (!user.isAdmin) throw new Error(`bootstrap: ${env.adminUser} is not an admin of ${env.baseUrl}`);
  return user.id;
}

type AccountRow = { id: string; email_address: string };

/** Adds the lab account, once: a second run against the same backend reuses it. */
async function ensureAccount(http: HttpClient, env: ContractEnv): Promise<string> {
  // The lab is on private addresses and non-standard ports, without TLS. The run makes a few wrong
  // sign-in and password attempts on purpose: the widest budget the backend allows (100 a minute)
  // keeps back-to-back runs from hitting its per-address limit.
  // These ask for a fresh confirmation (specs/api/admin.md#adminbackupreauth): in a session of its own, since the
  // main one stays unconfirmed for the refusals. The old backend asks for nothing.
  const confirmed = new HttpClient(env.baseUrl);
  await signIn(confirmed, env);
  await confirmed.post('/api/admin/backup/confirm', { password: env.adminPassword });
  const settings = await confirmed.patch('/api/admin/settings', {
    allow_private_hosts: true,
    allow_insecure_tls: true,
    allow_nonstandard_ports: true,
    auth_max_attempts: 100,
    auth_window_minutes: 1,
  });
  if (settings.status !== 200) fail('admin settings', settings);

  const list = await http.get('/api/accounts');
  if (list.status !== 200 || !Array.isArray(list.body)) fail('account list', list);
  const existing = (list.body as AccountRow[]).find((a) => a.email_address === env.mail.address);
  if (existing) return existing.id;

  const created = await http.post('/api/accounts', {
    name: 'Lab',
    sender_name: 'Contract Tests',
    email_address: env.mail.address,
    imap_host: env.mail.host,
    imap_port: env.mail.imapPort,
    smtp_host: env.mail.host,
    smtp_port: env.mail.smtpPort,
    smtp_tls: 'none',
    auth_user: env.mail.user,
    auth_pass: env.mail.password,
  });
  if (created.status !== 200) fail('account creation', created);
  return (created.body as AccountRow).id;
}

type ListBody = { messages?: { message_id?: string | null }[] };

/** Waits until the API lists every seeded message of this run. */
async function waitForSeed(
  http: HttpClient,
  env: ContractEnv,
  accountId: string,
  runId: string,
): Promise<void> {
  const wanted = SEED_KEYS.map((key) => seedMessageId(runId, key));
  const deadline = Date.now() + env.syncTimeoutMs;
  let missing = wanted;
  let lastSync = 0;
  while (Date.now() < deadline) {
    if (Date.now() - lastSync > 5_000) {
      await http.post('/api/mail/sync', { accountId });
      lastSync = Date.now();
    }
    const list = await http.get('/api/mail/messages', { query: { accountId, folder: 'INBOX', limit: 200 } });
    if (list.status === 200) {
      const seen = new Set(((list.body as ListBody).messages ?? []).map((m) => m.message_id));
      missing = wanted.filter((id) => !seen.has(id));
      if (missing.length === 0) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`bootstrap: after ${env.syncTimeoutMs} ms the API still misses ${missing.join(', ')}`);
}

export type BootstrapHooks = {
  /**
   * Runs once the admin is signed in and the lab account exists, before this run's messages are appended:
   * the place to open the WebSocket, so that the announcement of the seeded messages is received whatever
   * the pace of the backend's sync.
   */
  beforeSeed?: (http: HttpClient) => Promise<void>;
  /**
   * Return before the messages are appended: the caller seeds later with `seedRun`. The G2 differential
   * adds both backends' accounts first, so neither connects to a mailbox the other side already filled.
   */
  deferSeed?: boolean;
};

/** Appends this run's messages to the lab mailbox and waits until the backend lists them all. */
export async function seedRun(ctx: Pick<Ctx, 'env' | 'http' | 'account' | 'runId'>): Promise<void> {
  if (!ctx.env.seed) return;
  const now = new Date();
  const raws = seedMessages(ctx.runId, ctx.env.mail.address, now);
  if (ctx.env.seedVia === 'lmtp') {
    for (const [i, raw] of raws.entries()) {
      await deliver(ctx.env.mail.user, raw, { port: ctx.env.lmtpPort, from: 'sender@contract.plimail.test' });
      // Delivery time is the INTERNALDATE (whole seconds): the thread opener must be older than its reply.
      if (i === 0) await new Promise((resolve) => setTimeout(resolve, 1_100));
    }
  } else {
    const imap = await connect({ user: ctx.env.mail.user });
    try {
      for (const [i, raw] of raws.entries())
        await imap.append('INBOX', raw, [], seedDate(SEED_KEYS[i] as SeedKey, now));
    } finally {
      await imap.logout();
    }
  }
  await waitForSeed(ctx.http, ctx.env, ctx.account.id, ctx.runId);
}

export async function bootstrap(env: ContractEnv, hooks: BootstrapHooks = {}): Promise<Ctx> {
  const http = new HttpClient(env.baseUrl);
  const health = await http.get('/api/health').catch((error: unknown) => {
    throw new Error(`bootstrap: ${env.baseUrl} is not reachable (${String(error)}). See e2e/README.md.`);
  });
  if (health.status !== 200) fail('health', health);

  const adminId = await signIn(http, env);
  const accountId = await ensureAccount(http, env);
  const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await hooks.beforeSeed?.(http);
  if (!hooks.deferSeed)
    await seedRun({ env, http, account: { id: accountId, email: env.mail.address }, runId });
  return {
    env,
    http,
    anonymous: () => new HttpClient(env.baseUrl),
    signIn: async () => {
      const client = new HttpClient(env.baseUrl);
      const response = await client.post('/api/auth/login', {
        username: env.adminUser,
        password: env.adminPassword,
      });
      if (response.status !== 200) fail('second sign-in', response);
      return client;
    },
    admin: { id: adminId, username: env.adminUser, password: env.adminPassword },
    account: { id: accountId, email: env.mail.address },
    runId,
    store: new Map(),
  };
}
