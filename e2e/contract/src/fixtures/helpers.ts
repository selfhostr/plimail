import { type SeedKey, seedMessageId } from '../seed.ts';
import type { Ctx } from './types.ts';

/** A message row as the old backend lists it; only the fields fixtures use. */
export type MessageRow = {
  id: string;
  uid?: number;
  folder?: string;
  message_id?: string | null;
  thread_id?: string;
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
