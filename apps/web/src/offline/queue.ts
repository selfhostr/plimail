// Flag changes made without a network: read, unread, star, unstar. They are idempotent, so they may wait and
// be sent later (FRONTEND-PLAN §3, PWA). Archive, move and delete never wait: a stale intent must not reach the
// server, so offline they are refused instead (`online.ts`).
//
// One entry per message and flag: a later change replaces an earlier one (read then unread sends only
// unread). Sent in order when the network is back. A refusal by the server is kept and shown until dismissed,
// never dropped silently; a network failure leaves the entry pending for the next try.
import { ApiError, NetworkError } from '@plimail/client';
import type { KV } from './store.ts';

export type FlagName = 'read' | 'starred';

export type QueuedFlag = {
  /** `${messageId}:${flag}` */
  key: string;
  userId: string;
  messageId: string;
  flag: FlagName;
  value: boolean;
  createdAt: number;
  state: 'pending' | 'failed';
  attempts: number;
  /** Why the server refused it, in the user's words. */
  error: string | null;
};

/** Sends one change; throws the API client's errors. */
export type SendFlag = (item: QueuedFlag) => Promise<void>;

/** After this many server errors (5xx), an entry stops retrying and waits for the user. */
export const MAX_ATTEMPTS = 5;

export type FlagQueue = {
  load(userId: string): Promise<void>;
  list(): readonly QueuedFlag[];
  add(change: { messageId: string; flag: FlagName; value: boolean }): Promise<void>;
  /** Sends the pending entries; stops at the first network failure. Resolves with the ids it sent. */
  flush(send: SendFlag, explain: (item: QueuedFlag, err: unknown) => string): Promise<string[]>;
  dismiss(key: string): Promise<void>;
  clear(): Promise<void>;
  subscribe(listener: () => void): () => void;
};

export function createFlagQueue(kv: KV, now: () => number = Date.now): FlagQueue {
  let items: QueuedFlag[] = [];
  let userId = '';
  let flushing: Promise<string[]> | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const l of listeners) l();
  };

  const save = async (item: QueuedFlag) => {
    await kv.put('queue', item.key, item);
  };

  const replace = (item: QueuedFlag) => {
    items = [...items.filter((i) => i.key !== item.key), item];
    emit();
  };

  const queue: FlagQueue = {
    async load(user) {
      userId = user;
      const stored = await kv.getAll<QueuedFlag>('queue');
      // Another user's changes are never sent with this session.
      for (const i of stored) if (i.userId !== user) await kv.delete('queue', i.key);
      items = stored.filter((i) => i.userId === user).sort((a, b) => a.createdAt - b.createdAt);
      emit();
    },
    list: () => items,
    async add({ messageId, flag, value }) {
      const item: QueuedFlag = {
        key: `${messageId}:${flag}`,
        userId,
        messageId,
        flag,
        value,
        createdAt: now(),
        state: 'pending',
        attempts: 0,
        error: null,
      };
      replace(item);
      await save(item);
    },
    flush(send, explain) {
      flushing ??= (async () => {
        const sent: string[] = [];
        try {
          for (const item of items.filter((i) => i.state === 'pending')) {
            // A newer change for the same message and flag may have replaced it meanwhile.
            if (!items.includes(item)) continue;
            try {
              await send(item);
              if (items.includes(item)) {
                items = items.filter((i) => i !== item);
                emit();
                await kv.delete('queue', item.key);
              }
              sent.push(item.messageId);
            } catch (err) {
              if (err instanceof NetworkError) break;
              const attempts = item.attempts + 1;
              const refused = err instanceof ApiError && err.status < 500;
              const next: QueuedFlag =
                refused || attempts >= MAX_ATTEMPTS
                  ? { ...item, attempts, state: 'failed', error: explain(item, err) }
                  : { ...item, attempts };
              if (items.includes(item)) {
                replace(next);
                await save(next);
              }
              if (!refused && next.state === 'pending') break;
            }
          }
        } finally {
          flushing = null;
        }
        return sent;
      })();
      return flushing;
    },
    async dismiss(key) {
      items = items.filter((i) => i.key !== key);
      emit();
      await kv.delete('queue', key);
    },
    async clear() {
      items = [];
      emit();
      await kv.clear('queue');
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return queue;
}
