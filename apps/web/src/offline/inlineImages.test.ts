import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type CacheLike,
  type CachesLike,
  INLINE_CACHE,
  inlineImagesOf,
  keepInlineImages,
  MAX_IMAGE_BYTES,
  pruneInlineImages,
  wipeInlineImages,
} from './inlineImages.ts';
import { memoryStore, wipeOffline } from './store.ts';

function fakeCaches() {
  const all = new Map<string, Map<string, Response>>();
  const make = (name: string): CacheLike => {
    const entries = all.get(name) ?? new Map<string, Response>();
    all.set(name, entries);
    return {
      match: async (k) => entries.get(k)?.clone(),
      put: async (k, r) => void entries.set(k, r),
      delete: async (k) => entries.delete(k),
      keys: async () => [...entries.keys()].map((url) => ({ url })),
    };
  };
  const store: CachesLike = { open: async (n) => make(n), delete: async (n) => all.delete(n) };
  return {
    store,
    all,
    entries: () => [...(all.get(INLINE_CACHE)?.keys() ?? [])].map((k) => k.split('/').pop()),
  };
}

const png = (size = 10, status = 200, type = 'image/png') =>
  new Response(new Uint8Array(size), { status, headers: { 'Content-Type': type } });
const page = (...hashes: string[]) =>
  hashes.map((h) => `<img src="/api/mail/inline/${h}?s=sig.${h}">`).join('');

afterEach(() => vi.unstubAllGlobals());

describe('the pictures of a page', () => {
  it('are named once each, with the address to fetch', () => {
    expect(inlineImagesOf(`${page('aa', 'bb')}${page('aa')}<img src="data:image/png;base64,AAAA">`)).toEqual([
      { hash: 'aa', address: '/api/mail/inline/aa?s=sig.aa' },
      { hash: 'bb', address: '/api/mail/inline/bb?s=sig.bb' },
    ]);
  });
});

describe('keeping them for offline reading', () => {
  it('keeps one entry per hash, and fetches only what is missing', async () => {
    const { store, entries } = fakeCaches();
    const fetchMock = vi.fn(async () => png());
    vi.stubGlobal('fetch', fetchMock);
    await keepInlineImages(page('aa', 'bb'), store);
    await keepInlineImages(page('bb', 'cc'), store);
    expect(entries()).toEqual(['aa', 'bb', 'cc']);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('never stores a refusal, a missing picture, a page that is not a picture or a partial answer', async () => {
    const { store, entries } = fakeCaches();
    const answers = [
      new Response('no', { status: 401, headers: { 'Content-Type': 'image/png' } }),
      new Response(null, { status: 404 }),
      new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      png(10, 206),
      png(0),
      png(MAX_IMAGE_BYTES + 1),
      png(10),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answers.shift() as Response),
    );
    await keepInlineImages(page('a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'ok'), store);
    expect(entries()).toEqual(['ok']);
  });

  it('survives a network that fails, and a browser without Cache Storage', async () => {
    const { store, entries } = fakeCaches();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline');
      }),
    );
    await expect(keepInlineImages(page('aa'), store)).resolves.toBeUndefined();
    expect(entries()).toEqual([]);
    await expect(keepInlineImages(page('aa'), null)).resolves.toBeUndefined();
  });

  it('does nothing for a page saved before this change, whose pictures are inside it', async () => {
    const { store, all } = fakeCaches();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await keepInlineImages('<img src="data:image/png;base64,AAAA">', store);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(all.size).toBe(0);
  });
});

describe('pruning them', () => {
  const saved = async (...htmls: string[]) => {
    const kv = memoryStore();
    for (const [i, html] of htmls.entries()) await kv.put('renders', `m${i}:dark`, { html });
    return kv;
  };

  it('drops the pictures no saved page uses any more', async () => {
    const { store, entries } = fakeCaches();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => png()),
    );
    await keepInlineImages(page('aa', 'bb', 'cc'), store);
    await pruneInlineImages(await saved(page('aa'), page('cc')), store);
    expect(entries()).toEqual(['aa', 'cc']);
  });

  it('drops the oldest beyond the size bound, and keeps a picture two pages share', async () => {
    const { store, entries } = fakeCaches();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => png(100)),
    );
    await keepInlineImages(page('aa', 'bb', 'cc'), store);
    await pruneInlineImages(await saved(page('aa', 'bb', 'cc'), page('cc')), store, 250);
    expect(entries()).toEqual(['bb', 'cc']);
  });
});

describe('wiping them', () => {
  it('empties them with the rest of the offline copy, at sign-out and when another user signs in', async () => {
    const { store, all } = fakeCaches();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => png()),
    );
    vi.stubGlobal('caches', store);
    await keepInlineImages(page('aa'), store);
    expect(all.has(INLINE_CACHE)).toBe(true);
    await wipeOffline(memoryStore());
    expect(all.has(INLINE_CACHE)).toBe(false);
    await expect(wipeInlineImages(null)).resolves.toBeUndefined();
  });
});
