import { describe, expect, it } from 'vitest';
import type { ConnectionSettings } from './accounts/store.ts';
import { ConnectionPolicy } from './accounts/support.ts';
import { envFlag } from './config.ts';
import { engineHostPolicy } from './engineWiring.ts';

const settings = (s: Partial<ConnectionSettings> = {}): ConnectionSettings => ({
  allowPrivateHosts: false,
  allowInsecureTls: false,
  allowNonstandardPorts: false,
  ...s,
});

describe('engineHostPolicy', () => {
  it('follows the admin settings, never more lenient by default', async () => {
    const policy = engineHostPolicy({ get: async () => settings() }, {});
    expect(await policy()).toEqual({ allowInsecureTls: false, allowPrivateHosts: false });
    const lax = engineHostPolicy(
      { get: async () => settings({ allowInsecureTls: true, allowPrivateHosts: true }) },
      {},
    );
    expect(await lax()).toEqual({ allowInsecureTls: true, allowPrivateHosts: true });
  });

  it('lets ALLOW_PRIVATE_IMAP_HOSTS (1 or true) allow private hosts, and nothing else', async () => {
    const get = async () => settings();
    for (const v of ['1', 'true']) {
      expect(await engineHostPolicy({ get }, { ALLOW_PRIVATE_IMAP_HOSTS: v })()).toEqual({
        allowInsecureTls: false,
        allowPrivateHosts: true,
      });
      expect(envFlag(v)).toBe(true);
    }
    for (const v of ['yes', 'TRUE', '0', '']) {
      expect((await engineHostPolicy({ get }, { ALLOW_PRIVATE_IMAP_HOSTS: v })()).allowPrivateHosts).toBe(
        false,
      );
      expect(envFlag(v)).toBe(false);
    }
  });

  it('reads through the routes cache, so an admin change reaches the next connect', async () => {
    let stored = settings();
    let loads = 0;
    const cache = new ConnectionPolicy(async () => {
      loads++;
      return stored;
    });
    const policy = engineHostPolicy(cache, {});
    await policy();
    await policy();
    expect(loads).toBe(1);
    stored = settings({ allowInsecureTls: true });
    cache.invalidate();
    expect((await policy()).allowInsecureTls).toBe(true);
  });
});
