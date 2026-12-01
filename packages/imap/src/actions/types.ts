import type { FetchMessageObject, ImapFlow } from 'imapflow';

/**
 * Hands out an imapflow client for one account and takes it back when `fn` settles. The connection manager
 * (pool, persistent connection, budgets) implements it; the actions never open connections themselves.
 */
export type WithClient = <T>(accountId: string, fn: (client: ImapFlow) => Promise<T>) => Promise<T>;

export type ActionLogger = { warn(message: string, fields?: Record<string, unknown>): void };

export const silentLogger: ActionLogger = { warn() {} };

export class ActionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ActionError';
    this.code = code;
  }
}

export type FetchedIdentity = Pick<FetchMessageObject, 'uid' | 'envelope' | 'internalDate' | 'size'>;

/** `UID a,b,c` as imapflow wants it. */
export function uidSet(uids: readonly number[]): string {
  return uids.join(',');
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs tasks with the same key one after the other (flag writes are serialised per account). */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(fn, fn);
    const tail = result.catch(() => {});
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }
}

export function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k);
    if (list) list.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

/** Fetches envelope + size + INTERNALDATE for the given UIDs of the open mailbox. Absent UIDs are simply missing. */
export async function fetchIdentities(
  client: ImapFlow,
  uids: readonly number[],
): Promise<Map<number, FetchedIdentity>> {
  const found = new Map<number, FetchedIdentity>();
  if (uids.length === 0) return found;
  for await (const msg of client.fetch(
    uidSet(uids),
    { uid: true, envelope: true, internalDate: true, size: true },
    { uid: true },
  )) {
    found.set(msg.uid, msg);
  }
  return found;
}

export function hasCapability(client: ImapFlow, name: string): boolean {
  return Boolean(client.capabilities.get(name));
}
