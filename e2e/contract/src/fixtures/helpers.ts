import type { HttpClient } from '../http.ts';
import { type SeedKey, seedMessageId } from '../seed.ts';
import type { Ctx } from './types.ts';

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
