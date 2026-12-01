// The offline outbox: drafts and sends written while offline, persisted, sent when back online.
//
// Only `draft` and `send` exist, by design. A move or delete must never queue: the backend checks the UID
// and Message-ID when it acts, and a stale intent replayed later could act on the wrong message.
//
// Sends have no idempotency key, so a send whose outcome is unknown (network error or timeout after the
// request left, or a crash while sending) is never retried on its own: it becomes `uncertain` and waits
// for the user, who can check Sent and retry or discard. A duplicate message is not a fix for a lost one.
import type { mailSendRoutes } from '@plimail/contract';
import type { z } from 'zod';
import type { ApiClient } from './call.ts';
import { ApiError, HttpError } from './errors.ts';
import { routes } from './routes.ts';

type RouteBody<Id extends string> =
  Extract<(typeof mailSendRoutes)[number], { id: Id }> extends {
    body: infer S extends z.ZodType;
  }
    ? z.input<S>
    : never;

export type DraftPayload = RouteBody<'mailSend.saveDraft'>;
export type SendPayload = RouteBody<'mailSend.send'>;

export const OUTBOX_KINDS = ['draft', 'send'] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

export type OutboxState = 'pending' | 'sending' | 'failed' | 'uncertain';

type Base = {
  id: string;
  /** The compose session the item comes from: a newer draft replaces an older one, a send drops them. */
  composeId: string;
  createdAt: number;
  state: OutboxState;
  attempts: number;
  lastError: string | null;
};
export type OutboxItem =
  | (Base & { kind: 'draft'; payload: DraftPayload })
  | (Base & { kind: 'send'; payload: SendPayload });

export type NewOutboxItem =
  | { kind: 'draft'; composeId: string; payload: DraftPayload }
  | { kind: 'send'; composeId: string; payload: SendPayload };

/** localStorage, AsyncStorage and an IndexedDB key-value wrapper all fit. */
export type OutboxStorage = {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
};

/**
 * What `perform` reports. `retry`: nothing reached the server for sure (offline before sending), try
 * again later. `rejected`: the server refused it (4xx), keep it visible as failed. `unknown`: it may or
 * may not have been applied.
 */
export type PerformResult =
  | { ok: true }
  | { ok: false; outcome: 'retry' | 'rejected' | 'unknown'; error: string };

export type OutboxOptions = {
  storage: OutboxStorage;
  /** One key per user, so a user change never sends someone else's mail. */
  key: string;
  /** Sends one item through the API (`mailSend.saveDraft` / `mailSend.send`). */
  perform: (item: OutboxItem) => Promise<PerformResult>;
  now?: () => number;
  newId?: () => string;
};

export type Outbox = {
  /** Loads the stored items. An item found `sending` was cut off mid-send: it becomes `uncertain`. */
  load(): Promise<OutboxItem[]>;
  list(): readonly OutboxItem[];
  add(item: NewOutboxItem): Promise<OutboxItem>;
  remove(id: string): Promise<void>;
  /** A failed or uncertain item goes back to pending, by an explicit user action only. */
  retry(id: string): Promise<void>;
  /** Sends the pending items in order; stops at the first one that must wait for the network. */
  flush(): Promise<void>;
  /** Logout or user change. */
  clear(): Promise<void>;
  subscribe(listener: (items: readonly OutboxItem[]) => void): () => void;
};

function isItem(value: unknown): value is OutboxItem {
  const v = value as Partial<OutboxItem> | null;
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof v.id === 'string' &&
    typeof v.composeId === 'string' &&
    (OUTBOX_KINDS as readonly unknown[]).includes(v.kind) &&
    typeof v.payload === 'object' &&
    v.payload !== null
  );
}

export function createOutbox(options: OutboxOptions): Outbox {
  const { storage, key, perform } = options;
  const now = options.now ?? Date.now;
  const newId = options.newId ?? (() => `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  let items: OutboxItem[] = [];
  let loaded = false;
  let flushing: Promise<void> | null = null;
  let writes: Promise<void> = Promise.resolve();
  const listeners = new Set<(items: readonly OutboxItem[]) => void>();

  /** Saves the current list; writes run one after the other so an older list never lands last. */
  function persist(): Promise<void> {
    const snapshot = JSON.stringify(items);
    for (const fn of listeners) fn(items);
    writes = writes.then(() => storage.setItem(key, snapshot));
    return writes;
  }

  function update(id: string, patch: Partial<Base>): void {
    items = items.map((i) => (i.id === id ? ({ ...i, ...patch } as OutboxItem) : i));
  }

  async function ensureLoaded(): Promise<void> {
    if (!loaded) await outbox.load();
  }

  const outbox: Outbox = {
    async load() {
      const raw = await storage.getItem(key);
      let parsed: unknown = [];
      try {
        parsed = raw ? JSON.parse(raw) : [];
      } catch {
        parsed = [];
      }
      const stored = Array.isArray(parsed) ? parsed.filter(isItem) : [];
      items = stored.map((i) =>
        i.state === 'sending'
          ? { ...i, state: 'uncertain', lastError: 'interrupted while sending' }
          : { ...i, state: i.state ?? 'pending' },
      );
      loaded = true;
      if (stored.some((i) => i.state === 'sending')) await persist();
      return items;
    },
    list: () => items,
    async add(input) {
      if (!(OUTBOX_KINDS as readonly string[]).includes(input.kind)) {
        throw new Error(`outbox: "${String(input.kind)}" cannot be queued, only drafts and sends`);
      }
      await ensureLoaded();
      const item = {
        ...input,
        id: newId(),
        createdAt: now(),
        state: 'pending',
        attempts: 0,
        lastError: null,
      } as OutboxItem;
      // A newer draft of the same compose replaces the older pending one; a send supersedes them all.
      items = items.filter(
        (i) => !(i.composeId === input.composeId && i.kind === 'draft' && i.state === 'pending'),
      );
      items = [...items, item];
      await persist();
      return item;
    },
    async remove(id) {
      await ensureLoaded();
      const item = items.find((i) => i.id === id);
      if (item?.state === 'sending') throw new Error('outbox: an item being sent cannot be removed');
      items = items.filter((i) => i.id !== id);
      await persist();
    },
    async retry(id) {
      await ensureLoaded();
      update(id, { state: 'pending', lastError: null });
      await persist();
    },
    flush() {
      flushing ??= (async () => {
        try {
          await ensureLoaded();
          for (;;) {
            const item = items.find((i) => i.state === 'pending');
            if (!item) return;
            update(item.id, { state: 'sending', attempts: item.attempts + 1 });
            await persist();
            let result: PerformResult;
            try {
              result = await perform(item);
            } catch (err) {
              result = { ok: false, outcome: 'unknown', error: (err as Error)?.message ?? String(err) };
            }
            if (result.ok) {
              items = items.filter((i) => i.id !== item.id);
            } else if (result.outcome === 'retry') {
              update(item.id, { state: 'pending', lastError: result.error });
            } else if (result.outcome === 'rejected') {
              update(item.id, { state: 'failed', lastError: result.error });
            } else if (item.kind === 'draft') {
              // Saving a draft again is harmless: it waits for the next flush.
              update(item.id, { state: 'pending', lastError: result.error });
            } else {
              update(item.id, { state: 'uncertain', lastError: result.error });
            }
            await persist();
            if (!result.ok && result.outcome !== 'rejected') return;
          }
        } finally {
          flushing = null;
        }
      })();
      return flushing;
    },
    async clear() {
      items = [];
      loaded = true;
      for (const fn of listeners) fn(items);
      writes = writes.then(() => storage.removeItem(key));
      await writes;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return outbox;
}

/**
 * `perform` on top of `call()`. Refusals before anything is sent (401, 423, 408, 429) are retried later;
 * other 4xx are failures shown to the user; a 5xx, a timeout or a lost connection leave a send uncertain.
 */
export function outboxPerformer(api: ApiClient): OutboxOptions['perform'] {
  return async (item) => {
    try {
      if (item.kind === 'draft') await api.call(routes.mailSend.saveDraft, { body: item.payload });
      else await api.call(routes.mailSend.send, { body: item.payload });
      return { ok: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      if (err instanceof HttpError) {
        if ([401, 408, 423, 429].includes(err.status)) return { ok: false, outcome: 'retry', error };
        if (err.status < 500) return { ok: false, outcome: 'rejected', error };
        return { ok: false, outcome: 'unknown', error };
      }
      // A 2xx whose body drifted from the contract: the server did act, so the item is done.
      if (err instanceof ApiError && err.kind === 'contract') return { ok: true };
      return { ok: false, outcome: 'unknown', error };
    }
  };
}
