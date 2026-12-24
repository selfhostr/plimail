import type { RouteContract } from '@plimail/contract';
import type { HttpClient } from '../http.ts';
import { type SeedKey, seedMessageId } from '../seed.ts';
import type { Ctx, FixtureCase } from './types.ts';

/** A message row as the old backend lists it; only the fields fixtures use. */
export type MessageRow = {
  id: string;
  uid?: string | number;
  folder?: string;
  message_id?: string | null;
  thread_id?: string | null;
};

/** Lists a folder of the lab account. */
export async function listFolder(ctx: Ctx, folder = 'INBOX'): Promise<MessageRow[]> {
  const response = await ctx.http.get('/api/mail/messages', {
    query: { accountId: ctx.account.id, folder, limit: 200 },
  });
  if (response.status !== 200) throw new Error(`listing ${folder} answered ${response.status}`);
  return (response.body as { messages: MessageRow[] }).messages;
}

/** One of the messages this run seeded into INBOX (see seed.ts), found by its Message-ID. */
export async function seeded(ctx: Ctx, key: SeedKey): Promise<MessageRow> {
  const cacheKey = `seeded:${key}`;
  const cached = ctx.store.get(cacheKey) as MessageRow | undefined;
  if (cached) return cached;
  const wanted = seedMessageId(ctx.runId, key);
  const row = (await listFolder(ctx)).find((m) => m.message_id === wanted);
  if (!row) throw new Error(`seeded message ${key} (${wanted}) is not in INBOX`);
  ctx.store.set(cacheKey, row);
  return row;
}

/** Reads a value an earlier case stored, or fails the case with a clear message. */
export function stored<T>(ctx: Ctx, key: string): T {
  if (!ctx.store.has(key)) throw new Error(`no "${key}" stored by an earlier case`);
  return ctx.store.get(key) as T;
}

/** A second session of the admin, made once and kept: for lock, unlock and other session changes. */
export async function secondSession(ctx: Ctx): Promise<HttpClient> {
  const existing = ctx.store.get('session2') as HttpClient | undefined;
  if (existing) return existing;
  const client = await ctx.signIn();
  ctx.store.set('session2', client);
  return client;
}

/** The token at the end of an invite URL (`.../register?invite=<token>` or `.../invite/<token>`). */
export function inviteToken(inviteUrl: string): string {
  const url = new URL(inviteUrl, 'http://x');
  const token =
    url.searchParams.get('invite') ?? url.searchParams.get('token') ?? url.pathname.split('/').pop();
  if (!token) throw new Error(`no token in ${inviteUrl}`);
  return token;
}

export type InvitedUser = { id: string | number; username: string; password: string; client: HttpClient };

export const INVITED_PASSWORD = 'invited-user-password';

/**
 * A second session of the admin, which has just confirmed who it is (`admin.backupReauth`): what the sensitive writes
 * ask for. The main one stays unconfirmed, for the refusals. The old backend asks for nothing there.
 */
export const confirmedAdmin = async (ctx: Ctx) => {
  const client = (ctx.store.get('confirmedAdmin') as Ctx['http'] | undefined) ?? (await ctx.signIn());
  ctx.store.set('confirmedAdmin', client);
  await client.post('/api/admin/backup/confirm', { password: ctx.admin.password });
  return client;
};

/**
 * A non-admin user, registered once per `key` through an invite, with its signed-in client. Fresh
 * users keep per-user limits of the backend (e.g. 5 two-factor attempts per 15 minutes) from
 * carrying over between runs.
 */
export async function invitedUser(ctx: Ctx, key = 'user2'): Promise<InvitedUser> {
  const storeKey = `invited:${key}`;
  const existing = ctx.store.get(storeKey) as InvitedUser | undefined;
  if (existing) return existing;
  const email = `${key}.${ctx.runId}@contract.plimail.test`;
  const invite = await ctx.http.post('/api/admin/invites', { email });
  if (invite.status !== 200) throw new Error(`invite for ${key} answered ${invite.status}`);
  const token = inviteToken((invite.body as { inviteUrl: string }).inviteUrl);
  const client = ctx.anonymous();
  const username = `${key}-${ctx.runId}`;
  const registered = await client.post('/api/auth/register', {
    username,
    password: INVITED_PASSWORD,
    inviteToken: token,
  });
  if (registered.status !== 200) throw new Error(`register of ${key} answered ${registered.status}`);
  const id = (registered.body as { user: { id: string | number } }).user.id;
  const user = { id, username, password: INVITED_PASSWORD, client };
  ctx.store.set(storeKey, user);
  return user;
}

/**
 * Spends a per-user minute budget of the new backend (#380, #381) with a fresh invited user `key`: `max`
 * calls of `method path`, each of which must be answered without a 429. The case that follows, sent by the
 * same user, is the first call beyond the budget. The old backend has no such limits and never answers 429.
 */
export async function spendBudget(
  ctx: Ctx,
  key: string,
  method: string,
  path: string,
  max: number,
): Promise<void> {
  const { client } = await invitedUser(ctx, key);
  for (let i = 1; i <= max; i++) {
    const response = await client.request(method, path);
    if (response.status === 429) throw new Error(`${method} ${path}: 429 at call ${i}, the budget is ${max}`);
  }
}

/** The signed-in client of the invited user `key` (see `invitedUser`). */
export const asInvited = (key: string) => async (ctx: Ctx) => (await invitedUser(ctx, key)).client;

/** An id no row has. */
export const NO_ID = '00000000-0000-4000-8000-000000000000';

/** A path value for a V1.1-empty route, by parameter name: something the frontend could send. */
function emptyParam(ctx: Ctx, name: string): string {
  switch (name) {
    case 'accountId':
      return ctx.account.id;
    case 'provider':
      return 'microsoft';
    case 'slug':
      return 'contract';
    case 'domain':
      return 'example.com';
    case 'token':
      return 'contract-token';
    case 'fingerprint':
      return 'AB'.repeat(20);
    case 'name':
      return 'plimail';
    default:
      return NO_ID;
  }
}

/**
 * The case of a route the new backend answers V1.1-empty: path values filled in by name, and the
 * status the contract documents for it. A route with a success or redirect answers below 400;
 * otherwise its refusal (404 when documented, else the lowest error other than 401), or 401 for a
 * route that has nothing else. Skipped against the old backend, which implements these routes.
 */
export function v11EmptyCase(route: RouteContract, reason: string): FixtureCase {
  const statuses = Object.keys(route.responses).map(Number);
  let expectStatus: number | undefined;
  if (!statuses.some((s) => s < 400)) {
    const errors = statuses.filter((s) => s !== 401);
    expectStatus = errors.includes(404) ? 404 : errors.length ? Math.min(...errors) : 401;
  }
  const names = [...route.path.matchAll(/:(\w+)/g)].map((m) => m[1] as string);
  return {
    legacySkip: reason,
    ...(names.length
      ? { params: (ctx: Ctx) => Object.fromEntries(names.map((n) => [n, emptyParam(ctx, n)])) }
      : {}),
    ...(expectStatus === undefined ? {} : { expectStatus }),
  };
}
