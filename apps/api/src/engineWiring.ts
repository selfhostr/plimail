// What main.ts hands the real mail engine, kept out of main.ts so it is tested.
import type { HostPolicy } from '@plimail/imap';
import type { ConnectionSettings } from './accounts/store.ts';
import { envFlag } from './config.ts';

/**
 * The engine's connection policy, read before every IMAP connect from the admin settings
 * `allow_insecure_tls` and `allow_private_hosts`, through the routes' 30 s cache (an admin change
 * invalidates it). `ALLOW_PRIVATE_IMAP_HOSTS` (`1` or `true`, read with envFlag like the account
 * routes) allows private hosts whatever the setting says.
 */
export function engineHostPolicy(
  settings: { get(): Promise<ConnectionSettings> },
  env: Record<string, string | undefined>,
): () => Promise<HostPolicy> {
  const envPrivate = envFlag(env.ALLOW_PRIVATE_IMAP_HOSTS);
  return async () => {
    const s = await settings.get();
    return { allowInsecureTls: s.allowInsecureTls, allowPrivateHosts: s.allowPrivateHosts || envPrivate };
  };
}
