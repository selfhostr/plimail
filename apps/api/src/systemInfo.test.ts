import { describe, expect, it } from 'vitest';
import { createSystemInfo, isNewer, systemInfoFromEnv } from './systemInfo.ts';

const release = (tag: string) =>
  (async () =>
    new Response(JSON.stringify({ tag_name: tag, html_url: `https://example.test/${tag}` }))) as typeof fetch;

describe('isNewer', () => {
  it('compares major, minor and patch numerically and ignores a leading v', () => {
    expect(isNewer('v0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('0.1.0', '0.1.0')).toBe(false);
    expect(isNewer('0.1.0', '0.2.0')).toBe(false);
    expect(isNewer('garbage', '0.1.0')).toBe(false);
  });
});

describe('update status', () => {
  it('answers the disabled form without asking the feed', async () => {
    let asked = 0;
    const info = createSystemInfo({
      version: '0.1.0',
      disabled: true,
      fetch: (async () => {
        asked++;
        return new Response();
      }) as typeof fetch,
    });
    expect(await info.updateStatus()).toEqual({
      current: '0.1.0',
      latest: null,
      updateAvailable: false,
      disabled: true,
    });
    expect(asked).toBe(0);
  });

  it('reports a newer release and caches it for the window', async () => {
    let asked = 0;
    const inner = release('v0.2.0');
    let t = 0;
    const info = createSystemInfo({
      version: '0.1.0',
      now: () => t,
      fetch: ((...a: Parameters<typeof fetch>) => {
        asked++;
        return inner(...a);
      }) as typeof fetch,
    });
    const first = await info.updateStatus();
    expect(first).toEqual({
      current: '0.1.0',
      latest: '0.2.0',
      url: 'https://example.test/v0.2.0',
      updateAvailable: true,
      disabled: false,
    });
    await info.updateStatus();
    expect(asked).toBe(1);
    t = 7 * 60 * 60 * 1000;
    await info.updateStatus();
    expect(asked).toBe(2);
  });

  it('keeps the last good answer when a check fails and never throws', async () => {
    let fail = false;
    let t = 0;
    const ok = release('v0.2.0');
    const info = createSystemInfo({
      version: '0.1.0',
      now: () => t,
      fetch: ((...a: Parameters<typeof fetch>) =>
        fail ? Promise.reject(new Error('down')) : ok(...a)) as typeof fetch,
    });
    await info.updateStatus();
    fail = true;
    t = 7 * 60 * 60 * 1000;
    expect((await info.updateStatus()).latest).toBe('0.2.0');
  });

  it('answers latest null with the releases page before any check succeeded', async () => {
    const info = createSystemInfo({
      version: '0.1.0',
      fetch: (async () => new Response('', { status: 500 })) as typeof fetch,
    });
    const s = await info.updateStatus();
    expect(s).toMatchObject({
      latest: null,
      updateAvailable: false,
      disabled: false,
      url: 'https://github.com/selfhostr/plimail/releases',
    });
  });
});

describe('HEALTH_TOKEN', () => {
  it('refuses a token under 32 characters with a clear error', () => {
    expect(() => systemInfoFromEnv({ HEALTH_TOKEN: 'a'.repeat(31) })).toThrow(
      /HEALTH_TOKEN is too short.*32/,
    );
    expect(systemInfoFromEnv({ HEALTH_TOKEN: 'a'.repeat(32) }).healthToken).toBe('a'.repeat(32));
  });

  it('stays off when unset or blank', () => {
    expect(systemInfoFromEnv({}).healthToken).toBeUndefined();
    expect(systemInfoFromEnv({ HEALTH_TOKEN: '  ' }).healthToken).toBeUndefined();
  });
});
