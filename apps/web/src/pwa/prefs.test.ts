import { describe, expect, it } from 'vitest';
import * as page from './prefs.ts';
import * as worker from './swCore.ts';

describe('the preferences shared with the worker', () => {
  it('use the same cache and key on both sides', () => {
    expect(page.PREFS_CACHE).toBe(worker.PREFS_CACHE);
    expect(page.PREFS_KEY).toBe(worker.PREFS_KEY);
    expect(page.defaultPrefs).toEqual(worker.defaultPrefs);
  });

  it('read back what the page writes', async () => {
    const store = new Map<string, Response>();
    globalThis.caches = {
      open: async () => ({
        put: async (k: string, r: Response) => void store.set(k, r),
        match: async (k: string) => store.get(k)?.clone(),
      }),
    } as unknown as CacheStorage;
    await page.writePrefs({ hideContent: true });
    expect(await page.readPrefs()).toEqual({ hideContent: true });
    const raw = await store.get(page.PREFS_KEY)?.text();
    expect(worker.parsePrefs(raw ?? null)).toEqual({ hideContent: true });
  });
});
