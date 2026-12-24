// Where offline data lives: IndexedDB, one database for the app, three stores. `queries` holds API answers the
// app may need without a network (lists, messages, bodies, folders, accounts), `renders` the sanitized body
// documents of the render route (the service worker serves them when the network is gone), `queue` the flag
// changes waiting for the network. Behind a small key-value interface so tests use memory.
//
// Private mail lives here: everything is tagged with its user and wiped when another user or a dead session
// shows up (`wipeOffline`).

import { pruneInlineImages, wipeInlineImages } from './inlineImages.ts';

export const DB_NAME = 'plimail-offline';
export const DB_VERSION = 1;
export type StoreName = 'queries' | 'renders' | 'queue';
const STORES: StoreName[] = ['queries', 'renders', 'queue'];

/** What `inlineImages.ts` reads of a saved page. */
export type StoredRenderLike = { html?: string };

export type KV = {
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  getAll<T>(store: StoreName): Promise<T[]>;
  keys(store: StoreName): Promise<string[]>;
  put(store: StoreName, key: string, value: unknown): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
};

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Opens the database; the service worker opens the same one to read `renders`. */
export function openDb(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const name of STORES)
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('offline store blocked by another tab'));
  });
}

export function idbStore(factory?: IDBFactory): KV {
  let db: Promise<IDBDatabase> | null = null;
  const tx = async (store: StoreName, mode: IDBTransactionMode) => {
    db ??= openDb(factory);
    return (await db).transaction(store, mode).objectStore(store);
  };
  return {
    get: async (store, key) => request((await tx(store, 'readonly')).get(key)),
    getAll: async (store) => request((await tx(store, 'readonly')).getAll()),
    keys: async (store) => (await request((await tx(store, 'readonly')).getAllKeys())).map(String),
    put: async (store, key, value) => {
      await request((await tx(store, 'readwrite')).put(value, key));
    },
    delete: async (store, key) => {
      await request((await tx(store, 'readwrite')).delete(key));
    },
    clear: async (store) => {
      await request((await tx(store, 'readwrite')).clear());
    },
  };
}

export function memoryStore(): KV {
  const data = new Map<StoreName, Map<string, unknown>>(STORES.map((s) => [s, new Map()]));
  const of = (s: StoreName) => data.get(s) as Map<string, unknown>;
  return {
    get: async <T>(s: StoreName, k: string) => structuredClone(of(s).get(k)) as T | undefined,
    getAll: async <T>(s: StoreName) => [...of(s).values()].map((v) => structuredClone(v)) as T[],
    keys: async (s) => [...of(s).keys()],
    put: async (s, k, v) => {
      of(s).set(k, structuredClone(v));
    },
    delete: async (s, k) => {
      of(s).delete(k);
    },
    clear: async (s) => {
      of(s).clear();
    },
  };
}

/** The store of the app: IndexedDB in a browser that has it, memory otherwise (tests, private modes). */
let current: KV | null = null;

export function offlineStore(): KV {
  if (!current) current = typeof indexedDB === 'undefined' ? memoryStore() : idbStore();
  return current;
}

/** For tests. */
export function setOfflineStore(kv: KV | null) {
  current = kv;
}

/** Forgets every offline copy, but the one of `stays`: a session died, or another user signed in. */
export async function wipeOffline(kv: KV = offlineStore(), stays?: string) {
  if (!stays) {
    await Promise.all(STORES.map((s) => kv.clear(s).catch(() => undefined)));
    await wipeInlineImages();
    return;
  }
  const others = async (store: StoreName) => {
    for (const key of await kv.keys(store)) {
      const entry = await kv.get<{ userId?: string }>(store, key);
      if (entry?.userId !== stays) await kv.delete(store, key);
    }
  };
  await Promise.all(STORES.map((s) => others(s).catch(() => undefined)));
  // The pictures have no user of their own: those no page left here names go.
  await pruneInlineImages(kv);
}
