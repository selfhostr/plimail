import type { ApiConfig } from './env.ts';

/**
 * `TRUST_PROXY_HOPS`: the reverse proxies in front of the API. Unset or empty means 1 (the usual TLS
 * proxy), `0` none. Anything but a whole number is refused: guessing would either trust a header the
 * client wrote or drop the `Secure` cookie flag.
 */
export function parseTrustProxyHops(raw: string | undefined): number {
  const value = (raw ?? '').trim();
  if (value === '') return 1;
  if (!/^\d+$/.test(value)) {
    // The value is not echoed: the check-config output may end up in a shared log.
    throw new Error('TRUST_PROXY_HOPS must be a whole number (0 for no proxy)');
  }
  return Number(value);
}

/**
 * An on/off switch the way the mail engine reads `ALLOW_PRIVATE_IMAP_HOSTS` (packages/imap): exactly `1`
 * or `true`. The old backend took only `true`, so `1` is an addition, never a change for a working setup.
 */
export function envFlag(raw: string | undefined): boolean {
  return raw === '1' || raw === 'true';
}

/** Reads the web settings the old backend took from the environment (APP_URL, FRONTEND_URL, ...). */
export function apiConfigFromEnv(
  env: Record<string, string | undefined>,
  sessionSecret: string,
  encryptionKey = '',
): ApiConfig {
  const appUrl = env.APP_URL || null;
  const trustProxyHops = parseTrustProxyHops(env.TRUST_PROXY_HOPS);
  // Trimmed like packages/push `loadVapid`, so a blank value does not count as a key.
  const vapidPublic = env.VAPID_PUBLIC_KEY?.trim();
  const vapidPrivate = env.VAPID_PRIVATE_KEY?.trim();
  return {
    sessionSecret,
    appUrl,
    corsOrigin: env.FRONTEND_URL || appUrl || 'http://localhost:5173',
    trustProxy: trustProxyHops > 0,
    trustProxyHops,
    production: env.NODE_ENV === 'production',
    frontendUrl: env.FRONTEND_URL || null,
    encryptionKey,
    vapidPublicKey: vapidPublic && vapidPrivate ? vapidPublic : null,
  };
}
