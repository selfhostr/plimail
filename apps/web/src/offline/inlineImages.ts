// The pictures of the pages saved for offline reading. A saved page (store `renders`) names its images as
// `/api/mail/inline/<hash>?s=<signature>`; the service worker answers those from Cache Storage when it has them
// (`inlineImageKey`), one entry per hash. This module is the only writer: the worker never stores a picture, so
// what is here is exactly what a saved page uses.
//
// Private data like the rest of the offline copy: bounded, dropped when no saved page uses it, and wiped with
// it (`wipeOffline`). A refusal (401, 404) or anything that is not a picture is never stored.
import type { KV, StoredRenderLike } from './store.ts';

/** Named in `pwa/swCore.ts` too (the worker cannot import page modules); a test checks the two agree. */
export const INLINE_CACHE = 'plimail-inline-v1';
/** All the pictures together: the oldest go first beyond it. */
export const MAX_INLINE_BYTES = 40 * 1024 * 1024;
/** One picture: a larger one stays online-only. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const ADDRESS = /\/api\/mail\/inline\/([\w-]+)(?:\?s=([\w.~%-]+))?/g;

export type CacheLike = {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
  delete(key: string): Promise<boolean>;
  keys(): Promise<readonly { url: string }[]>;
};
export type CachesLike = { open(name: string): Promise<CacheLike>; delete(name: string): Promise<boolean> };

function storage(): CachesLike | null {
  return typeof caches === 'undefined' ? null : (caches as unknown as CachesLike);
}

/** The pictures a page names, once each: hash and the address to fetch it from. */
export function inlineImagesOf(html: string): { hash: string; address: string }[] {
  const seen = new Map<string, string>();
  for (const m of html.matchAll(ADDRESS)) {
    const hash = m[1] as string;
    if (!seen.has(hash)) seen.set(hash, m[0]);
  }
  return [...seen].map(([hash, address]) => ({ hash, address }));
}

const keyOf = (hash: string) => `${location.origin}/api/mail/inline/${hash}`;
const hashOf = (url: string) => /\/api\/mail\/inline\/([\w-]+)$/.exec(url)?.[1];

/** Fetches and keeps the pictures of a saved page that are not kept yet. Never throws; a lost one stays online-only. */
export async function keepInlineImages(
  html: string,
  store: CachesLike | null = storage(),
  /** False once the user is gone: nothing is written after the wipe. */
  alive: () => boolean = () => true,
): Promise<void> {
  const wanted = inlineImagesOf(html);
  if (!store || wanted.length === 0 || !alive()) return;
  try {
    const cache = await store.open(INLINE_CACHE);
    for (const { hash, address } of wanted) {
      if (await cache.match(keyOf(hash))) continue;
      try {
        const res = await fetch(address, { credentials: 'same-origin' });
        const type = res.headers.get('Content-Type') ?? '';
        // A refusal, a partial answer or a page that is not a picture is not stored.
        if (res.status !== 200 || !res.ok || !/^image\//i.test(type)) continue;
        const blob = await res.blob();
        if (!alive()) return;
        if (blob.size === 0 || blob.size > MAX_IMAGE_BYTES) continue;
        await cache.put(
          keyOf(hash),
          new Response(blob, { headers: { 'Content-Type': type, 'Content-Length': String(blob.size) } }),
        );
      } catch {
        // the network went: the next save tries again
      }
    }
  } catch {
    // Cache Storage refused (quota, private mode): the page still reads online.
  }
}

/** The pictures each saved page names, by its key: a saved page does not change, and holds a whole mail to read. */
const named = new WeakMap<KV, Map<string, string[]>>();

async function usedImages(kv: KV): Promise<Set<string>> {
  const known = named.get(kv) ?? new Map<string, string[]>();
  const now = new Map<string, string[]>();
  for (const key of await kv.keys('renders')) {
    const hashes =
      known.get(key) ??
      inlineImagesOf((await kv.get<StoredRenderLike>('renders', key))?.html ?? '').map((i) => i.hash);
    now.set(key, hashes);
  }
  named.set(kv, now);
  return new Set([...now.values()].flat());
}

/** Drops the pictures no saved page uses, then the oldest beyond `MAX_INLINE_BYTES`. */
export async function pruneInlineImages(
  kv: KV,
  store: CachesLike | null = storage(),
  limit = MAX_INLINE_BYTES,
): Promise<void> {
  if (!store) return;
  try {
    const cache = await store.open(INLINE_CACHE);
    const used = await usedImages(kv);
    let total = 0;
    const kept: { url: string; size: number }[] = [];
    for (const { url } of await cache.keys()) {
      const hash = hashOf(url);
      if (!hash || !used.has(hash)) {
        await cache.delete(url);
        continue;
      }
      const size = Number((await cache.match(url))?.headers.get('Content-Length') ?? 0);
      kept.push({ url, size });
      total += size;
    }
    // `keys()` lists in the order the pictures were added: the oldest first.
    for (const e of kept) {
      if (total <= limit) break;
      await cache.delete(e.url);
      total -= e.size;
    }
  } catch {
    // nothing to do: the next prune looks again
  }
}

/** With the rest of the offline copy: a sign-out or another user leaves no picture behind. */
export async function wipeInlineImages(store: CachesLike | null = storage()): Promise<void> {
  try {
    await store?.delete(INLINE_CACHE);
  } catch {
    // already gone
  }
}
